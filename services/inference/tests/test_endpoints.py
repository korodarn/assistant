import asyncio
from collections.abc import AsyncIterator
import json
import struct
import unittest

from app.audio import is_wav_bytes, pcm_s16le_to_wav
from app.config import InferenceSettings
from app.main import create_app
from app.providers.base import (
    ProviderUnavailableError,
    STTProvider,
    STTResult,
    TTSChunk,
    TTSProvider,
    VADProvider,
    VADResult,
)
from app.providers.registry import ProviderBundle, build_providers
from app.providers.stubs import StubSTTProvider, StubTTSProvider, StubVADProvider


async def call_asgi(
    app: object,
    method: str,
    path: str,
    body: bytes = b"",
    query_string: bytes = b"",
    headers: list[tuple[bytes, bytes]] | None = None,
) -> tuple[int, dict[str, str], list[bytes]]:
    request_sent = False
    status_code = 500
    response_headers: dict[str, str] = {}
    chunks: list[bytes] = []

    async def receive() -> dict[str, object]:
        nonlocal request_sent
        if not request_sent:
            request_sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        return {"type": "http.disconnect"}

    async def send(message: dict[str, object]) -> None:
        nonlocal status_code, response_headers
        if message["type"] == "http.response.start":
            status_code = int(message["status"])  # type: ignore[arg-type]
            raw_headers = message.get("headers", [])
            response_headers = {
                k.decode("latin1").lower(): v.decode("latin1")
                for k, v in raw_headers  # type: ignore[misc]
            }
        elif message["type"] == "http.response.body":
            chunk = message.get("body", b"")
            if chunk:
                chunks.append(chunk)  # type: ignore[arg-type]

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": query_string,
        "headers": headers or [],
        "scheme": "http",
        "server": ("127.0.0.1", 8001),
    }
    await app(scope, receive, send)  # type: ignore[misc]
    return status_code, response_headers, chunks


class MockSTTProvider(STTProvider):
    def __init__(self) -> None:
        self.name = "mock-stt"
        self.device = "cpu"
        self.model = "tiny.en"

    async def transcribe(
        self,
        audio_bytes: bytes,
        sample_rate: int = 16000,
        language: str | None = None,
    ) -> STTResult:
        return STTResult(text="hello world", language=language or "en", duration_seconds=0.5)


class UnavailableVADProvider(VADProvider):
    name = "silero"
    device = "cpu"

    async def detect_speech(self, audio_bytes: bytes, sample_rate: int = 16000) -> VADResult:
        raise ProviderUnavailableError("Missing torch/silero-vad")


class MultiChunkTTSProvider(TTSProvider):
    name = "mock-tts"
    device = "cpu"
    sample_rate = 24000

    async def synthesize_stream(
        self,
        text: str,
        voice_id: str | None = None,
    ) -> AsyncIterator[TTSChunk]:
        yield TTSChunk(audio_bytes=b"\x01\x00\x02\x00", sample_rate=24000, sentence="One.", seq=0)
        yield TTSChunk(audio_bytes=b"\x03\x00\x04\x00", sample_rate=24000, sentence="Two.", seq=1)


class InferenceEndpointsTests(unittest.TestCase):
    def _stub_bundle(self) -> ProviderBundle:
        return ProviderBundle(
            vad=StubVADProvider(name="stub", device="cpu"),
            stt=MockSTTProvider(),
            tts=MultiChunkTTSProvider(),
        )

    def test_registry_builds_real_and_stub_providers(self) -> None:
        real = build_providers(InferenceSettings(_env_file=None))
        self.assertEqual(real.vad.name, "silero")
        self.assertEqual(real.stt.name, "faster-whisper")
        self.assertEqual(real.tts.name, "omnivoice")

        stub = build_providers(
            InferenceSettings(
                vad_provider="stub",
                stt_provider="stub",
                tts_provider="stub",
            )
        )
        self.assertIsInstance(stub.vad, StubVADProvider)
        self.assertIsInstance(stub.stt, StubSTTProvider)
        self.assertIsInstance(stub.tts, StubTTSProvider)

        with self.assertRaises(ValueError):
            build_providers(InferenceSettings(vad_provider="unknown"))

    def test_health_endpoint(self) -> None:
        app = create_app(self._stub_bundle())
        status, _, chunks = asyncio.run(call_asgi(app, "GET", "/health"))
        self.assertEqual(status, 200)
        payload = json.loads(b"".join(chunks))
        self.assertEqual(payload["status"], "ok")
        self.assertEqual(payload["providers"]["stt"]["provider"], "mock-stt")

    def test_vad_endpoint_pcm_and_wav_and_errors(self) -> None:
        app = create_app(self._stub_bundle())
        pcm = struct.pack("<4h", 100, -100, 200, -200)

        status, _, chunks = asyncio.run(call_asgi(app, "POST", "/vad", body=pcm))
        self.assertEqual(status, 200)
        self.assertEqual(
            json.loads(b"".join(chunks)),
            {"is_speech": True, "probability": 1.0, "sample_rate": 16000},
        )

        wav = pcm_s16le_to_wav(pcm, sample_rate=16000)
        status, _, chunks = asyncio.run(call_asgi(app, "POST", "/vad", body=wav))
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(b"".join(chunks))["is_speech"])

        status, _, chunks = asyncio.run(call_asgi(app, "POST", "/vad", body=b""))
        self.assertEqual(status, 400)
        self.assertEqual(json.loads(b"".join(chunks))["error"]["code"], "invalid_input")

    def test_unavailable_provider_returns_503(self) -> None:
        bundle = ProviderBundle(
            vad=UnavailableVADProvider(),
            stt=MockSTTProvider(),
            tts=MultiChunkTTSProvider(),
        )
        app = create_app(bundle)
        status, _, chunks = asyncio.run(call_asgi(app, "POST", "/vad", body=b"\x00\x00"))
        self.assertEqual(status, 503)
        self.assertEqual(json.loads(b"".join(chunks))["error"]["code"], "provider_unavailable")

    def test_stt_endpoint(self) -> None:
        app = create_app(self._stub_bundle())
        pcm = struct.pack("<4h", 10, 20, 30, 40)
        status, _, chunks = asyncio.run(
            call_asgi(app, "POST", "/stt", body=pcm, query_string=b"language=en")
        )
        self.assertEqual(status, 200)
        self.assertEqual(
            json.loads(b"".join(chunks)),
            {"text": "hello world", "language": "en", "duration_seconds": 0.5},
        )

    def test_tts_wav_and_streaming_pcm(self) -> None:
        app = create_app(self._stub_bundle())
        headers = [(b"content-type", b"application/json")]

        # Buffered WAV
        body_wav = json.dumps({"text": "One. Two.", "format": "wav"}).encode("utf-8")
        status, resp_headers, chunks = asyncio.run(
            call_asgi(app, "POST", "/tts", body=body_wav, headers=headers)
        )
        self.assertEqual(status, 200)
        self.assertEqual(resp_headers["content-type"], "audio/wav")
        self.assertEqual(resp_headers["x-sample-rate"], "24000")
        self.assertTrue(is_wav_bytes(b"".join(chunks)))

        # Streaming sentence-level PCM
        body_pcm = json.dumps({"text": "One. Two.", "format": "pcm"}).encode("utf-8")
        status, resp_headers, chunks = asyncio.run(
            call_asgi(app, "POST", "/tts", body=body_pcm, headers=headers)
        )
        self.assertEqual(status, 200)
        self.assertEqual(resp_headers["content-type"], "audio/pcm")
        self.assertEqual(resp_headers["x-sample-rate"], "24000")
        self.assertEqual(resp_headers["x-sample-format"], "s16le")
        self.assertEqual(len(chunks), 2)
        self.assertEqual(b"".join(chunks), b"\x01\x00\x02\x00\x03\x00\x04\x00")

    def test_omnivoice_unwraps_list_of_ndarrays(self) -> None:
        from app.providers.omnivoice_tts import OmniVoiceTTSProvider

        class FakeArray:
            def reshape(self, _shape: int) -> "FakeArray":
                return self

            def tolist(self) -> list[float]:
                return [0.0, 0.5, -0.5]

        class FakeOmniVoice:
            def generate(self, **_kwargs: object) -> list[FakeArray]:
                return [FakeArray()]

        provider = OmniVoiceTTSProvider()
        provider._model = FakeOmniVoice()
        pcm = provider._synthesize_sentence_sync("Hello.", None)
        self.assertEqual(len(pcm), 6)

    def test_faster_whisper_uses_wav_bytesio_for_non_16khz(self) -> None:
        import io
        from types import SimpleNamespace
        from app.providers.faster_whisper_stt import FasterWhisperSTTProvider

        captured: list[object] = []

        class FakeWhisper:
            def transcribe(self, audio: object, **_kwargs: object) -> tuple[list[object], object]:
                captured.append(audio)
                return [SimpleNamespace(text="resampled")], SimpleNamespace(language="en")

        class FakeNp:
            float32 = "float32"

            @staticmethod
            def asarray(vals: list[float], dtype: object = None) -> list[float]:
                return vals

        provider = FasterWhisperSTTProvider()
        provider._whisper_model = FakeWhisper()
        provider._np = FakeNp()

        pcm = struct.pack("<4h", 100, 200, 300, 400)
        res_48k = provider._transcribe_sync(pcm, sample_rate=48000, language=None)
        self.assertEqual(res_48k.text, "resampled")
        self.assertIsInstance(captured[0], io.BytesIO)
        self.assertTrue(is_wav_bytes(captured[0].getvalue()))  # type: ignore[union-attr]

        res_16k = provider._transcribe_sync(pcm, sample_rate=16000, language=None)
        self.assertEqual(res_16k.text, "resampled")
        self.assertIsInstance(captured[1], list)


if __name__ == "__main__":
    unittest.main()
