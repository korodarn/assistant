import asyncio
import gc
import threading
from typing import Any

from app.audio import (
    decode_audio_to_pcm_s16le,
    pcm_s16le_to_float_list,
    resample_pcm_float32,
    split_quiet_windows,
)
from app.providers.base import ProviderUnavailableError, STTProvider, STTResult

PARAKEET_ONNX_MODEL = "nemo-parakeet-tdt-0.6b-v3"
PARAKEET_ONNX_REPO = "istupakov/parakeet-tdt-0.6b-v3-onnx"
PARAKEET_ONNX_QUANTIZATION = "int8"
PARAKEET_SAMPLE_RATE = 16000
PARAKEET_WINDOW_SECONDS = 60.0
PARAKEET_SEARCH_SECONDS = 8.0


class ParakeetONNXSTTProvider(STTProvider):
    """NVIDIA Parakeet TDT 0.6B v3 STT via onnx-asr int8 ONNX Runtime on CPU."""

    def __init__(
        self,
        model: str = PARAKEET_ONNX_MODEL,
        device: str = "cpu",
        default_language: str | None = None,
    ) -> None:
        self.name = "parakeet"
        self.model = model or PARAKEET_ONNX_MODEL
        self.device = "cpu" if device != "cpu" else device
        self.default_language = default_language
        self._asr_model: Any = None
        self._np: Any = None
        self._lock = threading.Lock()

    @property
    def is_loaded(self) -> bool:
        return self._asr_model is not None

    def unload(self) -> None:
        with self._lock:
            had_model = self._asr_model is not None
            self._asr_model = None
            self._np = None
        if had_model:
            gc.collect()

    def _ensure_model(self) -> tuple[Any, Any]:
        if self._asr_model is not None and self._np is not None:
            return self._asr_model, self._np

        with self._lock:
            if self._asr_model is not None and self._np is not None:
                return self._asr_model, self._np

            try:
                import numpy as np
                import onnx_asr
            except ImportError as exc:
                raise ProviderUnavailableError(
                    "Parakeet ONNX STT requires 'onnx-asr' and 'numpy'. "
                    "Install with: uv sync --extra ml"
                ) from exc

            asr_model = onnx_asr.load_model(
                PARAKEET_ONNX_MODEL,
                repo_id=PARAKEET_ONNX_REPO,
                quantization=PARAKEET_ONNX_QUANTIZATION,
                providers=["CPUExecutionProvider"],
            )
            self._np = np
            self._asr_model = asr_model
            return self._asr_model, self._np

    def _transcribe_sync(
        self,
        audio_bytes: bytes,
        sample_rate: int,
        language: str | None,
    ) -> STTResult:
        pcm, sr = decode_audio_to_pcm_s16le(audio_bytes, default_sample_rate=sample_rate)
        duration = len(pcm) / (2 * sr) if sr > 0 else 0.0
        if not pcm:
            return STTResult(
                text="",
                language=language or self.default_language or "auto",
                duration_seconds=0.0,
            )

        asr_model, np = self._ensure_model()
        float_samples = pcm_s16le_to_float_list(pcm)
        if sr != PARAKEET_SAMPLE_RATE:
            audio = resample_pcm_float32(float_samples, sr, PARAKEET_SAMPLE_RATE)
        else:
            audio = np.asarray(float_samples, dtype=np.float32)

        windows = split_quiet_windows(
            audio,
            PARAKEET_SAMPLE_RATE,
            window_s=PARAKEET_WINDOW_SECONDS,
            search_s=PARAKEET_SEARCH_SECONDS,
        )

        min_samples = PARAKEET_SAMPLE_RATE // 100  # 10 ms feature frame
        parts: list[str] = []
        with self._lock:
            for lo, hi in windows:
                if hi - lo < min_samples:
                    continue
                window_audio = audio[lo:hi]
                result = asr_model.recognize(window_audio, sample_rate=PARAKEET_SAMPLE_RATE)
                text = result.text if hasattr(result, "text") else str(result)
                cleaned = text.strip()
                if cleaned:
                    parts.append(cleaned)

        return STTResult(
            text=" ".join(parts),
            language=language or self.default_language or "auto",
            duration_seconds=round(duration, 4),
        )

    async def transcribe(
        self,
        audio_bytes: bytes,
        sample_rate: int = 16000,
        language: str | None = None,
    ) -> STTResult:
        return await asyncio.to_thread(
            self._transcribe_sync,
            audio_bytes,
            sample_rate,
            language,
        )
