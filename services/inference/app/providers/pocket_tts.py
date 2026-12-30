import asyncio
from collections.abc import AsyncIterator
import gc
import hashlib
import json
import logging
from pathlib import Path
import threading
from typing import Any

from app.audio import float_samples_to_pcm_s16le, split_sentences
from app.providers.base import ProviderUnavailableError, TTSChunk, TTSProvider

logger = logging.getLogger(__name__)

POCKET_HF_REPO = "kyutai/pocket-tts-without-voice-cloning"
POCKET_CLONE_HF_REPO = "kyutai/pocket-tts"
POCKET_SAMPLE_RATE = 24000
POCKET_DEFAULT_VOICE = "alba"

POCKET_BUILTIN_VOICES: tuple[tuple[str, str], ...] = (
    ("alba", "Alba (Built-in)"),
    ("marius", "Marius (Built-in)"),
    ("javert", "Javert (Built-in)"),
    ("cosette", "Cosette (Built-in)"),
    ("jean", "Jean (Built-in)"),
    ("fantine", "Fantine (Built-in)"),
)

POCKET_DECODE_PRESETS: dict[int, dict[str, Any]] = {
    1: {"temp": 0.3, "sampler_decode_steps": 1, "noise_clamp": None},
    4: {"temp": 0.2, "sampler_decode_steps": 4, "noise_clamp": 3.0},
    8: {"temp": 0.15, "sampler_decode_steps": 8, "noise_clamp": 2.5},
}

_STREAM_DONE = object()
_STREAM_ERROR = object()


def _to_float_samples(chunk: Any) -> list[float]:
    if hasattr(chunk, "detach"):
        chunk = chunk.detach().cpu()
    if hasattr(chunk, "float"):
        chunk = chunk.float()
    if hasattr(chunk, "numpy"):
        chunk = chunk.numpy()
    if hasattr(chunk, "reshape"):
        chunk = chunk.reshape(-1)
    if hasattr(chunk, "tolist"):
        vals = chunk.tolist()
        if isinstance(vals, list):
            return vals
        return [float(vals)]
    return [float(v) for v in chunk]


class PocketTTSProvider(TTSProvider):
    """Kyutai Pocket TTS (~100M) CPU-realtime streaming provider."""

    def __init__(
        self,
        decode_steps: int = 4,
        sample_rate: int = POCKET_SAMPLE_RATE,
        default_voice: str = POCKET_DEFAULT_VOICE,
        voices_dir: str = "../../data/voices",
        voice_cache_dir: str = "../../data/cache/pocket_tts_voices",
        device: str = "cpu",
    ) -> None:
        if decode_steps not in POCKET_DECODE_PRESETS:
            raise ValueError(
                f"Unsupported decode_steps {decode_steps!r}; choose one of {sorted(POCKET_DECODE_PRESETS)}"
            )
        self.name = "pocket-tts"
        self.device = device or "cpu"
        self.model_id = POCKET_CLONE_HF_REPO
        self.decode_steps = decode_steps
        self.sample_rate = sample_rate
        self.default_voice = default_voice or POCKET_DEFAULT_VOICE
        self.voices_dir = voices_dir
        self.voice_cache_dir = voice_cache_dir
        self._model: Any = None
        self._export_model_state: Any = None
        self._has_voice_cloning: bool = False
        self._voice_state_cache: dict[str, Any] = {}
        self._lock = threading.Lock()

    @property
    def model(self) -> str:
        return self.model_id

    @property
    def is_loaded(self) -> bool:
        return self._model is not None

    def descriptor_extra(self) -> dict[str, object]:
        return {
            "decode_steps": self.decode_steps,
            "has_voice_cloning": self._has_voice_cloning,
        }

    def unload(self) -> None:
        with self._lock:
            had_model = self._model is not None
            self._model = None
            self._export_model_state = None
            self._voice_state_cache.clear()
            self._has_voice_cloning = False
        if had_model:
            gc.collect()
            if self.device != "cpu":
                try:
                    import torch

                    if torch.cuda.is_available():
                        torch.cuda.empty_cache()
                except ImportError:
                    pass

    def _ensure_model(self) -> Any:
        if self._model is not None:
            return self._model

        with self._lock:
            if self._model is not None:
                return self._model

            try:
                from pocket_tts import TTSModel, export_model_state
            except ImportError as exc:
                raise ProviderUnavailableError(
                    "Pocket TTS requires 'pocket-tts'. Install with: uv sync --extra ml"
                ) from exc

            preset = POCKET_DECODE_PRESETS[self.decode_steps]
            model = TTSModel.load_model(
                temp=preset["temp"],
                sampler_decode_steps=preset["sampler_decode_steps"],
                noise_clamp=preset["noise_clamp"],
            )
            self._has_voice_cloning = bool(getattr(model, "has_voice_cloning", False))
            model_sr = getattr(model, "sample_rate", None)
            if isinstance(model_sr, int) and model_sr > 0:
                self.sample_rate = model_sr
            self._model = model
            self._export_model_state = export_model_state
            return self._model

    def resolve_voice_reference(self, voice_id: str | None) -> tuple[Path | None, str]:
        """Resolve *voice_id* to ``(resolved_file_path, builtin_name)``."""
        raw = (voice_id if voice_id is not None else self.default_voice).strip()
        if not raw or raw == "default":
            return None, POCKET_DEFAULT_VOICE

        # 1. Exact existing file path.
        exact = Path(raw).expanduser()
        if exact.is_file():
            return exact.resolve(), ""

        voices_root = Path(self.voices_dir)

        # 2. Relative path under voices_dir (e.g. "zhuang_fangyi/honorary_medal.wav").
        rel = voices_root / raw
        if rel.is_file():
            return rel.resolve(), ""

        # 3. Folder name under voices_dir (e.g. "zhuang_fangyi").
        if rel.is_dir():
            manifest = rel / "voices.json"
            if manifest.is_file():
                try:
                    entries = json.loads(manifest.read_text(encoding="utf-8"))
                    if isinstance(entries, list):
                        for entry in entries:
                            if isinstance(entry, dict):
                                file_name = entry.get("file")
                                if isinstance(file_name, str):
                                    candidate = rel / file_name
                                    if candidate.is_file():
                                        return candidate.resolve(), ""
                except (OSError, json.JSONDecodeError) as exc:
                    logger.debug("Ignoring unreadable voice manifest %s: %s", manifest, exc)

            preferred = rel / "honorary_medal.wav"
            if preferred.is_file():
                return preferred.resolve(), ""

            wavs = sorted(rel.glob("*.wav"))
            if wavs:
                return wavs[0].resolve(), ""

        # 4. Built-in voice name.
        return None, raw

    def _voice_cache_path(self, resolved: Path) -> Path:
        stat = resolved.stat()
        cache_key = hashlib.sha256(
            f"{resolved}:{stat.st_mtime_ns}:{stat.st_size}".encode("utf-8")
        ).hexdigest()[:16]
        return Path(self.voice_cache_dir) / f"{cache_key}.safetensors"

    def _get_voice_state(self, model: Any, voice_id: str | None) -> Any:
        resolved_path, builtin_name = self.resolve_voice_reference(voice_id)

        if resolved_path is not None and self._has_voice_cloning:
            if resolved_path.suffix.lower() == ".safetensors":
                cache_key = f"st:{resolved_path}"
                if cache_key not in self._voice_state_cache:
                    self._voice_state_cache[cache_key] = model.get_state_for_audio_prompt(
                        str(resolved_path)
                    )
                return self._voice_state_cache[cache_key]

            cached_st = self._voice_cache_path(resolved_path)
            cache_key = cached_st.stem
            if cache_key in self._voice_state_cache:
                return self._voice_state_cache[cache_key]

            if cached_st.is_file():
                state = model.get_state_for_audio_prompt(str(cached_st))
            else:
                state = model.get_state_for_audio_prompt(str(resolved_path), truncate=True)
                if self._export_model_state is not None:
                    try:
                        cached_st.parent.mkdir(parents=True, exist_ok=True)
                        self._export_model_state(state, str(cached_st))
                    except Exception as exc:
                        logger.debug("Could not cache Pocket TTS voice state: %s", exc)
            self._voice_state_cache[cache_key] = state
            return state

        fallback_voice = builtin_name or POCKET_DEFAULT_VOICE
        if resolved_path is not None and not self._has_voice_cloning:
            logger.info(
                "Pocket TTS lacks voice-cloning weights; falling back from %s to built-in '%s'.",
                resolved_path,
                POCKET_DEFAULT_VOICE,
            )
            fallback_voice = POCKET_DEFAULT_VOICE

        key = f"builtin:{fallback_voice}"
        if key not in self._voice_state_cache:
            self._voice_state_cache[key] = model.get_state_for_audio_prompt(fallback_voice)
        return self._voice_state_cache[key]

    def _chunk_batch_size(self) -> int:
        # Target ~200ms per streamed PCM chunk (4800 samples at 24kHz).
        return max(1, int(round(self.sample_rate * 0.2)))

    async def synthesize_stream(
        self,
        text: str,
        voice_id: str | None = None,
    ) -> AsyncIterator[TTSChunk]:
        sentences = split_sentences(text)
        if not sentences:
            return

        model = await asyncio.to_thread(self._ensure_model)
        loop = asyncio.get_running_loop()
        target_samples = self._chunk_batch_size()

        for seq, sentence in enumerate(sentences):
            queue: asyncio.Queue[object] = asyncio.Queue()
            stop_event = threading.Event()

            def _produce(sent: str = sentence, q: asyncio.Queue[object] = queue, stop: threading.Event = stop_event) -> None:
                def _emit(item: object) -> None:
                    try:
                        loop.call_soon_threadsafe(q.put_nowait, item)
                    except RuntimeError:
                        # Event loop already closed during cancellation.
                        pass

                try:
                    with self._lock:
                        if stop.is_set():
                            return
                        voice_state = self._get_voice_state(model, voice_id)
                        stream = model.generate_audio_stream(
                            voice_state,
                            sent,
                            copy_state=True,
                            stop=stop,
                        )
                        buffer: list[float] = []
                        for raw_chunk in stream:
                            if stop.is_set():
                                break
                            if raw_chunk is None:
                                continue
                            buffer.extend(_to_float_samples(raw_chunk))
                            while len(buffer) >= target_samples:
                                batch = buffer[:target_samples]
                                del buffer[:target_samples]
                                _emit(float_samples_to_pcm_s16le(batch))
                        if not stop.is_set() and buffer:
                            _emit(float_samples_to_pcm_s16le(buffer))
                except Exception as exc:
                    _emit((_STREAM_ERROR, exc))
                finally:
                    _emit(_STREAM_DONE)

            worker = threading.Thread(target=_produce, daemon=True)
            worker.start()

            try:
                while True:
                    item = await queue.get()
                    if item is _STREAM_DONE:
                        break
                    if isinstance(item, tuple) and len(item) == 2 and item[0] is _STREAM_ERROR:
                        raise item[1]  # type: ignore[misc]
                    if isinstance(item, (bytes, bytearray)) and item:
                        yield TTSChunk(
                            audio_bytes=bytes(item),
                            sample_rate=self.sample_rate,
                            sentence=sentence,
                            seq=seq,
                        )
            finally:
                stop_event.set()
