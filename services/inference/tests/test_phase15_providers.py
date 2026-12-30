import asyncio
import json
from pathlib import Path
import struct
import tempfile
import threading
import time
import types
import unittest

from app.audio import pcm_s16le_to_wav
from app.config import InferenceSettings
from app.main import create_app
from app.providers.base import STTProvider, STTResult, TTSChunk, TTSProvider, VADProvider, VADResult
from app.providers.kokoro_tts import KokoroTTSProvider, list_custom_kokoro_voices
from app.providers.parakeet_stt import ParakeetONNXSTTProvider
from app.providers.pocket_tts import PocketTTSProvider
from app.providers.registry import ProviderBundle, build_providers, list_available_providers
from app.providers.silero_vad import SileroVADProvider
from tests.test_endpoints import call_asgi


class TrackingVAD(VADProvider):
    def __init__(self, name: str = "track-vad", device: str = "cpu") -> None:
        self.name = name
        self.device = device
        self.unloaded = 0
        self.loaded_flag = True

    @property
    def is_loaded(self) -> bool:
        return self.loaded_flag

    def unload(self) -> None:
        self.unloaded += 1
        self.loaded_flag = False

    async def detect_speech(self, audio_bytes: bytes, sample_rate: int = 16000) -> VADResult:
        return VADResult(is_speech=True, probability=0.9, sample_rate=sample_rate)


class TrackingSTT(STTProvider):
    def __init__(self, name: str = "track-stt", device: str = "cpu", model: str = "m1") -> None:
        self.name = name
        self.device = device
        self.model = model
        self.unloaded = 0
        self.loaded_flag = True

    @property
    def is_loaded(self) -> bool:
        return self.loaded_flag

    def unload(self) -> None:
        self.unloaded += 1
        self.loaded_flag = False

    async def transcribe(
        self,
        audio_bytes: bytes,
        sample_rate: int = 16000,
        language: str | None = None,
    ) -> STTResult:
        return STTResult(text="ok", language=language or "en", duration_seconds=0.1)


class TrackingTTS(TTSProvider):
    def __init__(self, name: str = "track-tts", device: str = "cpu", sample_rate: int = 24000) -> None:
        self.name = name
        self.device = device
        self.sample_rate = sample_rate
        self.default_voice = "alba"
        self.unloaded = 0
        self.loaded_flag = True

    @property
    def is_loaded(self) -> bool:
        return self.loaded_flag

    def unload(self) -> None:
        self.unloaded += 1
        self.loaded_flag = False

    def descriptor_extra(self) -> dict[str, object]:
        return {"default_voice": self.default_voice}

    async def synthesize_stream(self, text: str, voice_id: str | None = None):
        yield TTSChunk(audio_bytes=b"\x00\x00", sample_rate=self.sample_rate, sentence=text, seq=0)


class PocketTTSProviderTests(unittest.TestCase):
    def test_voice_resolution_order(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            voices_dir = root / "voices"
            zf = voices_dir / "zhuang_fangyi"
            zf.mkdir(parents=True)
            clip1 = zf / "custom_first.wav"
            clip2 = zf / "second.wav"
            clip1.write_bytes(b"RIFF")
            clip2.write_bytes(b"RIFF")
            (zf / "voices.json").write_text(
                json.dumps([{"id": "zhuang_fangyi/custom_first.wav", "file": "custom_first.wav"}]),
                encoding="utf-8",
            )
            exact = root / "exact.wav"
            exact.write_bytes(b"RIFF")

            provider = PocketTTSProvider(voices_dir=str(voices_dir))

            # 1. Exact path
            p, b = provider.resolve_voice_reference(str(exact))
            self.assertEqual(p, exact.resolve())
            self.assertEqual(b, "")

            # 2. Relative path under voices_dir
            p, b = provider.resolve_voice_reference("zhuang_fangyi/second.wav")
            self.assertEqual(p, clip2.resolve())
            self.assertEqual(b, "")

            # 3. Folder name -> first manifest entry
            p, b = provider.resolve_voice_reference("zhuang_fangyi")
            self.assertEqual(p, clip1.resolve())
            self.assertEqual(b, "")

            # 4. Built-in fallback
            p, b = provider.resolve_voice_reference("marius")
            self.assertIsNone(p)
            self.assertEqual(b, "marius")

            p, b = provider.resolve_voice_reference("default")
            self.assertIsNone(p)
            self.assertEqual(b, "alba")

    def test_safetensors_cache_streaming_and_cancel(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            voices_dir = root / "voices"
            cache_dir = root / "cache"
            voices_dir.mkdir()
            wav = voices_dir / "ref.wav"
            wav.write_bytes(pcm_s16le_to_wav(b"\x00\x00" * 100, sample_rate=24000))

            prompt_calls: list[str] = []
            exported: list[str] = []
            stop_seen = threading.Event()

            class FakeModel:
                sample_rate = 24000
                has_voice_cloning = True

                def get_state_for_audio_prompt(self, path: str, truncate: bool = False) -> dict[str, str]:
                    prompt_calls.append(f"{path}:{truncate}")
                    return {"state": path}

                def generate_audio_stream(self, _state, _text, copy_state=True, stop=None):
                    for _ in range(10):
                        if stop is not None and stop.is_set():
                            stop_seen.set()
                            return
                        # 2400 samples = 100ms at 24kHz -> two chunks batched into 4800 samples (200ms)
                        yield [0.1] * 2400
                        time.sleep(0.01)

            def fake_export(_state, dst: str) -> None:
                Path(dst).write_bytes(b"fake-st")
                exported.append(dst)

            provider = PocketTTSProvider(
                decode_steps=4,
                voices_dir=str(voices_dir),
                voice_cache_dir=str(cache_dir),
            )
            provider._model = FakeModel()
            provider._export_model_state = fake_export
            provider._has_voice_cloning = True

            self.assertTrue(provider.is_loaded)
            self.assertEqual(provider.descriptor_extra()["decode_steps"], 4)

            async def _run() -> list[TTSChunk]:
                out: list[TTSChunk] = []
                async for chunk in provider.synthesize_stream("Hello world.", voice_id="ref.wav"):
                    out.append(chunk)
                return out

            chunks = asyncio.run(_run())
            self.assertEqual(len(chunks), 5)  # 10 * 2400 / 4800 = 5 batched chunks
            self.assertEqual(len(chunks[0].audio_bytes), 4800 * 2)
            self.assertEqual(len(exported), 1)
            self.assertTrue(Path(exported[0]).is_file())
            self.assertTrue(prompt_calls[0].endswith(":True"))

            # New provider instance should load directly from cached .safetensors
            provider2 = PocketTTSProvider(
                decode_steps=4,
                voices_dir=str(voices_dir),
                voice_cache_dir=str(cache_dir),
            )
            provider2._model = FakeModel()
            provider2._export_model_state = fake_export
            provider2._has_voice_cloning = True
            state = provider2._get_voice_state(provider2._model, "ref.wav")
            self.assertTrue(state["state"].endswith(".safetensors"))

            # Early cancellation sets stop_event
            async def _cancel_early() -> None:
                gen = provider.synthesize_stream("Hello world.", voice_id="ref.wav")
                first = await anext(gen)
                self.assertGreater(len(first.audio_bytes), 0)
                await gen.aclose()
                await asyncio.sleep(0.05)

            asyncio.run(_cancel_early())
            self.assertTrue(stop_seen.is_set())

            provider.unload()
            self.assertFalse(provider.is_loaded)


class KokoroTTSProviderTests(unittest.TestCase):
    def test_custom_discovery_blending_and_edge_trimming(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            kdir = Path(tmp)
            (kdir / "af_my_voice.pt").write_bytes(b"pt-bytes")
            (kdir / "af_heart.pt").write_bytes(b"ignored-builtin")

            custom = list_custom_kokoro_voices(kdir)
            self.assertEqual(len(custom), 1)
            self.assertEqual(custom[0][0], "af_my_voice")
            self.assertEqual(custom[0][2], "female")
            self.assertIn("(Custom)", custom[0][1])

            seen_voices: list[object] = []
            thread_history: list[int] = []

            class FakeCtx:
                def __enter__(self):
                    return None

                def __exit__(self, *_args):
                    return False

            class FakeTorch:
                def __init__(self) -> None:
                    self._threads = 2

                def get_num_threads(self) -> int:
                    return self._threads

                def set_num_threads(self, n: int) -> None:
                    thread_history.append(n)
                    self._threads = n

                def inference_mode(self):
                    return FakeCtx()

                def load(self, path: str, map_location: str = "cpu", weights_only: bool = True):
                    return {"loaded_pt": path, "map_location": map_location, "weights_only": weights_only}

            class FakePipeline:
                def __call__(self, _text: str, voice: object, speed: float = 1.0):
                    seen_voices.append(voice)
                    # Lead silence (500ms @ 24kHz) + tone (100ms) + tail silence (500ms)
                    audio = [0.0] * 12000 + [0.4] * 2400 + [0.0] * 12000
                    yield types.SimpleNamespace(audio=audio)

            provider = KokoroTTSProvider(device="cpu", kokoro_voices_dir=str(kdir))
            provider._model = object()
            provider._torch = FakeTorch()
            provider._pipelines["a"] = FakePipeline()

            # Comma-blended voice passed straight through & edges trimmed
            pcm_blend = provider._synthesize_sentence_sync("Hi.", "af_bella,af_jessica")
            self.assertEqual(seen_voices[0], "af_bella,af_jessica")
            # Trimmed: ~60ms lead + 100ms tone + 60ms tail = 220ms = 5280 samples (much less than 26400)
            self.assertEqual(len(pcm_blend) // 2, 5280)
            # Thread count was boosted and then restored back to 2
            self.assertGreaterEqual(thread_history[0], 4)
            self.assertEqual(provider._torch.get_num_threads(), 2)

            # Custom .pt voice loaded via torch.load(weights_only=True)
            provider._synthesize_sentence_sync("Hi.", "af_my_voice")
            self.assertIsInstance(seen_voices[1], dict)
            self.assertTrue(seen_voices[1]["weights_only"])

            provider.unload()
            self.assertFalse(provider.is_loaded)


class ParakeetSTTProviderTests(unittest.TestCase):
    def test_windowing_and_recognition(self) -> None:
        calls: list[int] = []

        class FakeASR:
            def recognize(self, audio, sample_rate: int = 16000):
                calls.append(len(audio))
                return types.SimpleNamespace(text=f"seg{len(calls)}")

        provider = ParakeetONNXSTTProvider()
        provider._asr_model = FakeASR()
        import numpy as np

        provider._np = np

        # 65 seconds at 16kHz -> split into 2 windows
        sr = 16000
        loud = np.full(65 * sr, 0.2, dtype=np.float32)
        loud[58 * sr : 59 * sr] = 0.0
        pcm = struct.pack(f"<{len(loud)}h", *np.clip(loud * 32767, -32767, 32767).astype(np.int16).tolist())

        result = provider._transcribe_sync(pcm, sample_rate=sr, language=None)
        self.assertEqual(len(calls), 2)
        self.assertEqual(result.text, "seg1 seg2")
        self.assertEqual(result.language, "auto")
        self.assertAlmostEqual(result.duration_seconds, 65.0, places=2)

        provider.unload()
        self.assertFalse(provider.is_loaded)


class SileroThreadRestoreTests(unittest.TestCase):
    def test_silero_restores_threads_and_unloads(self) -> None:
        class FakeCtx:
            def __enter__(self):
                return None

            def __exit__(self, *_args):
                return False

        class FakeVal:
            def item(self) -> float:
                return 0.75

        class FakeModel:
            def reset_states(self) -> None:
                pass

            def __call__(self, _chunk, _sr: int) -> FakeVal:
                return FakeVal()

        class FakeTorch:
            float32 = "float32"

            def __init__(self) -> None:
                self.threads = 6
                self.set_threads_calls = 0

            def get_num_threads(self) -> int:
                return self.threads

            def set_num_threads(self, n: int) -> None:
                self.set_threads_calls += 1
                self.threads = n

            def tensor(self, data, dtype=None, device=None):
                return data

            def no_grad(self):
                return FakeCtx()

        provider = SileroVADProvider(device="cpu", threshold=0.5)
        fake_torch = FakeTorch()
        provider._torch = fake_torch
        provider._model = FakeModel()

        res = provider._infer_sync(b"\x00\x00" * 512, sample_rate=16000)
        self.assertTrue(res.is_speech)
        self.assertEqual(fake_torch.threads, 6)
        self.assertEqual(fake_torch.set_threads_calls, 0)

        provider.unload()
        self.assertFalse(provider.is_loaded)


class Phase15EndpointsTests(unittest.TestCase):
    def test_registry_includes_new_providers(self) -> None:
        avail = list_available_providers()
        self.assertIn("parakeet", avail["stt"])
        self.assertIn("pocket-tts", avail["tts"])
        self.assertIn("kokoro", avail["tts"])

        bundle = build_providers(
            InferenceSettings(stt_provider="parakeet", tts_provider="pocket-tts")
        )
        self.assertEqual(bundle.stt.name, "parakeet")
        self.assertEqual(bundle.tts.name, "pocket-tts")

        bundle_k = build_providers(InferenceSettings(tts_provider="kokoro"))
        self.assertEqual(bundle_k.tts.name, "kokoro")

    def test_voices_catalog_endpoint(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            vdir = root / "voices"
            zf = vdir / "zhuang_fangyi"
            zf.mkdir(parents=True)
            wav = zf / "honorary_medal.wav"
            wav.write_bytes(pcm_s16le_to_wav(b"\x00\x00" * 4800, sample_rate=48000))
            (zf / "voices.json").write_text(
                json.dumps(
                    [
                        {
                            "id": "zhuang_fangyi/honorary_medal.wav",
                            "file": "honorary_medal.wav",
                            "label": "Honorary Medal",
                            "mood": "neutral",
                            "duration_seconds": 0.1,
                        }
                    ]
                ),
                encoding="utf-8",
            )
            kdir = root / "kokoro"
            kdir.mkdir()
            (kdir / "af_custom.pt").write_bytes(b"pt")

            settings = InferenceSettings(
                vad_provider="stub",
                stt_provider="stub",
                tts_provider="stub",
                voices_dir=str(vdir),
                kokoro_voices_dir=str(kdir),
            )
            app = create_app(settings=settings)
            status, _, chunks = asyncio.run(call_asgi(app, "GET", "/voices"))
            self.assertEqual(status, 200)
            payload = json.loads(b"".join(chunks))

            pocket_ids = [v["id"] for v in payload["pocketVoices"]]
            self.assertIn("zhuang_fangyi/honorary_medal.wav", pocket_ids)
            self.assertIn("alba", pocket_ids)
            self.assertIn("fantine", pocket_ids)

            kokoro_ids = [v["id"] for v in payload["kokoroVoices"]]
            self.assertIn("af_heart", kokoro_ids)
            self.assertIn("af_custom", kokoro_ids)

    def test_configure_and_unload_endpoints(self) -> None:
        old_vad = TrackingVAD()
        old_stt = TrackingSTT()
        old_tts = TrackingTTS()
        settings = InferenceSettings(
            vad_provider="stub",
            stt_provider="stub",
            tts_provider="stub",
        )
        app = create_app(
            providers=ProviderBundle(vad=old_vad, stt=old_stt, tts=old_tts),
            settings=settings,
        )
        headers = [(b"content-type", b"application/json")]

        # Extended /health payload
        status, _, chunks = asyncio.run(call_asgi(app, "GET", "/health"))
        self.assertEqual(status, 200)
        health = json.loads(b"".join(chunks))
        self.assertTrue(health["providers"]["tts"]["loaded"])
        self.assertIn("availableProviders", health)

        # Updating only default voice keeps old TTS warm
        body = json.dumps({"ttsDefaultVoice": "marius"}).encode("utf-8")
        status, _, _ = asyncio.run(
            call_asgi(app, "POST", "/providers/configure", body=body, headers=headers)
        )
        self.assertEqual(status, 200)
        self.assertEqual(old_tts.unloaded, 0)
        self.assertEqual(old_tts.default_voice, "marius")

        # Switching TTS provider unloads old TTS only; VAD & STT remain warm
        body = json.dumps({"ttsProvider": "pocket-tts", "pocketDecodeSteps": 8}).encode("utf-8")
        status, _, chunks = asyncio.run(
            call_asgi(app, "POST", "/providers/configure", body=body, headers=headers)
        )
        self.assertEqual(status, 200)
        payload = json.loads(b"".join(chunks))
        self.assertEqual(payload["providers"]["tts"]["provider"], "pocket-tts")
        self.assertEqual(payload["providers"]["tts"]["extra"]["decode_steps"], 8)
        self.assertEqual(old_tts.unloaded, 1)
        self.assertEqual(old_vad.unloaded, 0)
        self.assertEqual(old_stt.unloaded, 0)

        # Invalid provider returns 400 and does NOT unload warm providers
        bad_body = json.dumps({"sttProvider": "nope"}).encode("utf-8")
        status, _, _ = asyncio.run(
            call_asgi(app, "POST", "/providers/configure", body=bad_body, headers=headers)
        )
        self.assertEqual(status, 400)
        self.assertEqual(old_stt.unloaded, 0)

        # Targeted unload
        unload_body = json.dumps({"targets": ["stt"]}).encode("utf-8")
        status, _, chunks = asyncio.run(
            call_asgi(app, "POST", "/providers/unload", body=unload_body, headers=headers)
        )
        self.assertEqual(status, 200)
        self.assertEqual(old_stt.unloaded, 1)
        self.assertEqual(old_vad.unloaded, 0)
        self.assertFalse(json.loads(b"".join(chunks))["providers"]["stt"]["loaded"])

        # Empty body unloads all
        status, _, _ = asyncio.run(call_asgi(app, "POST", "/providers/unload"))
        self.assertEqual(status, 200)
        self.assertEqual(old_vad.unloaded, 1)


if __name__ == "__main__":
    unittest.main()
