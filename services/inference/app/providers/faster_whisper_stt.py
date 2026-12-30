import asyncio
import gc
import io
import threading
from typing import Any

from app.audio import decode_audio_to_pcm_s16le, pcm_s16le_to_float_list, pcm_s16le_to_wav
from app.providers.base import ProviderUnavailableError, STTProvider, STTResult


class FasterWhisperSTTProvider(STTProvider):
    """Faster-Whisper STT adapter with lazy model loading and CPU/CUDA support."""

    def __init__(
        self,
        model: str = "base.en",
        device: str = "cpu",
        compute_type: str = "auto",
        default_language: str | None = None,
    ) -> None:
        self.name = "faster-whisper"
        self.model = model
        self.device = device
        self.compute_type = (
            ("float16" if device == "cuda" else "int8")
            if compute_type == "auto"
            else compute_type
        )
        self.default_language = default_language
        self._whisper_model: Any = None
        self._np: Any = None
        self._lock = threading.Lock()

    @property
    def is_loaded(self) -> bool:
        return self._whisper_model is not None

    def unload(self) -> None:
        with self._lock:
            had_model = self._whisper_model is not None
            self._whisper_model = None
            self._np = None
        if had_model:
            gc.collect()
            if self.device != "cpu":
                try:
                    import torch

                    if torch.cuda.is_available():
                        torch.cuda.empty_cache()
                except ImportError:
                    pass

    def _ensure_model(self) -> tuple[Any, Any]:
        if self._whisper_model is not None and self._np is not None:
            return self._whisper_model, self._np

        with self._lock:
            if self._whisper_model is not None and self._np is not None:
                return self._whisper_model, self._np

            try:
                import numpy as np
                from faster_whisper import WhisperModel
            except ImportError as exc:
                raise ProviderUnavailableError(
                    "Faster-Whisper STT requires 'faster-whisper' and 'numpy'. "
                    "Install with: uv sync --extra ml"
                ) from exc

            self._np = np
            self._whisper_model = WhisperModel(
                self.model,
                device=self.device,
                compute_type=self.compute_type,
            )
            return self._whisper_model, self._np

    def _transcribe_sync(
        self,
        audio_bytes: bytes,
        sample_rate: int,
        language: str | None,
    ) -> STTResult:
        pcm, sr = decode_audio_to_pcm_s16le(audio_bytes, default_sample_rate=sample_rate)
        duration = len(pcm) / (2 * sr) if sr > 0 else 0.0
        if not pcm:
            return STTResult(text="", language=language or self.default_language, duration_seconds=0.0)

        whisper_model, np = self._ensure_model()
        if sr == 16000:
            audio_input: Any = np.asarray(pcm_s16le_to_float_list(pcm), dtype=np.float32)
        else:
            # faster-whisper assumes np.ndarray inputs are 16kHz; pass WAV BytesIO so PyAV resamples.
            audio_input = io.BytesIO(pcm_s16le_to_wav(pcm, sample_rate=sr))

        segments, info = whisper_model.transcribe(
            audio_input,
            language=language or self.default_language,
            beam_size=5,
            vad_filter=True,
        )
        text = " ".join(seg.text.strip() for seg in segments if seg.text and seg.text.strip()).strip()
        detected_lang = getattr(info, "language", None) or language or self.default_language

        return STTResult(
            text=text,
            language=detected_lang,
            duration_seconds=round(duration, 4),
        )

    async def transcribe(
        self,
        audio_bytes: bytes,
        sample_rate: int = 16000,
        language: str | None = None,
    ) -> STTResult:
        return await asyncio.to_thread(self._transcribe_sync, audio_bytes, sample_rate, language)
