import asyncio
import gc
import threading
from typing import Any

from app.audio import decode_audio_to_pcm_s16le, pcm_s16le_to_float_list
from app.providers.base import ProviderUnavailableError, VADProvider, VADResult


class SileroVADProvider(VADProvider):
    """Silero VAD adapter supporting 16kHz and 8kHz mono s16le PCM or WAV audio."""

    def __init__(
        self,
        device: str = "cpu",
        threshold: float = 0.5,
    ) -> None:
        self.name = "silero"
        self.device = device
        self.threshold = threshold
        self._model: Any = None
        self._torch: Any = None
        self._lock = threading.Lock()

    @property
    def is_loaded(self) -> bool:
        return self._model is not None

    def unload(self) -> None:
        with self._lock:
            torch_mod = self._torch
            had_model = self._model is not None
            self._model = None
            self._torch = None
        if had_model:
            gc.collect()
            if (
                self.device != "cpu"
                and torch_mod is not None
                and hasattr(torch_mod, "cuda")
                and torch_mod.cuda.is_available()
            ):
                torch_mod.cuda.empty_cache()

    def _ensure_model(self) -> tuple[Any, Any]:
        if self._model is not None and self._torch is not None:
            return self._model, self._torch

        with self._lock:
            if self._model is not None and self._torch is not None:
                return self._model, self._torch

            try:
                import torch
                from silero_vad import load_silero_vad
            except ImportError as exc:
                raise ProviderUnavailableError(
                    "Silero VAD requires 'torch' and 'silero-vad'. "
                    "Install with: uv sync --extra ml"
                ) from exc

            if self.device == "cpu":
                # Prefer ONNX Runtime on CPU so VAD runs in an isolated single-threaded
                # session without mutating global PyTorch/OpenMP thread counts while TTS runs.
                try:
                    model = load_silero_vad(onnx=True)
                except Exception:
                    model = load_silero_vad()
            else:
                model = load_silero_vad().to(self.device)

            self._torch = torch
            self._model = model
            return self._model, self._torch

    def _infer_sync(self, audio_bytes: bytes, sample_rate: int) -> VADResult:
        pcm, sr = decode_audio_to_pcm_s16le(audio_bytes, default_sample_rate=sample_rate)
        if sr not in (8000, 16000):
            raise ValueError(
                f"Silero VAD supports 8000Hz or 16000Hz audio, received {sr}Hz."
            )

        model, torch = self._ensure_model()
        samples = pcm_s16le_to_float_list(pcm)
        window_size = 512 if sr == 16000 else 256

        if not samples:
            return VADResult(is_speech=False, probability=0.0, sample_rate=sr)

        # Pad final short chunk so single-frame probes still run cleanly.
        remainder = len(samples) % window_size
        if remainder != 0:
            samples.extend([0.0] * (window_size - remainder))

        wav_tensor = torch.tensor(samples, dtype=torch.float32, device=self.device)
        max_prob = 0.0

        with self._lock:
            if hasattr(model, "reset_states"):
                model.reset_states()
            with torch.no_grad():
                for offset in range(0, len(samples), window_size):
                    chunk = wav_tensor[offset : offset + window_size]
                    prob = float(model(chunk, sr).item())
                    if prob > max_prob:
                        max_prob = prob

        return VADResult(
            is_speech=max_prob >= self.threshold,
            probability=round(max_prob, 4),
            sample_rate=sr,
        )

    async def detect_speech(self, audio_bytes: bytes, sample_rate: int = 16000) -> VADResult:
        return await asyncio.to_thread(self._infer_sync, audio_bytes, sample_rate)
