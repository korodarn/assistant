import asyncio
from collections.abc import AsyncIterator
import gc
import os
import threading
from typing import Any

from app.audio import float_samples_to_pcm_s16le, split_sentences
from app.providers.base import ProviderUnavailableError, TTSChunk, TTSProvider


class OmniVoiceTTSProvider(TTSProvider):
    """OmniVoice TTS adapter with sentence-level streaming synthesis."""

    def __init__(
        self,
        model_id: str = "k2-fsa/OmniVoice",
        device: str = "cpu",
        sample_rate: int = 24000,
        default_voice: str = "default",
    ) -> None:
        self.name = "omnivoice"
        self.model_id = model_id
        self.device = device
        self.sample_rate = sample_rate
        self.default_voice = default_voice
        self._model: Any = None
        self._lock = threading.Lock()

    @property
    def is_loaded(self) -> bool:
        return self._model is not None

    def unload(self) -> None:
        with self._lock:
            had_model = self._model is not None
            self._model = None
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
                import torch
                from omnivoice import OmniVoice
            except ImportError as exc:
                raise ProviderUnavailableError(
                    "OmniVoice TTS requires 'omnivoice' and 'torch'. "
                    "Install with: uv sync --extra ml"
                ) from exc

            dtype = torch.float16 if self.device == "cuda" else torch.float32
            model = OmniVoice.from_pretrained(
                self.model_id,
                device_map=self.device,
                dtype=dtype,
            )
            model_sr = getattr(model, "sampling_rate", None)
            if isinstance(model_sr, int) and model_sr > 0:
                self.sample_rate = model_sr
            self._model = model
            return self._model

    def _synthesize_sentence_sync(self, sentence: str, voice_id: str | None) -> bytes:
        model = self._ensure_model()
        kwargs: dict[str, Any] = {"text": sentence}

        resolved_voice = voice_id or self.default_voice
        if resolved_voice and resolved_voice != "default":
            if os.path.isfile(resolved_voice):
                kwargs["ref_audio"] = resolved_voice
            else:
                kwargs["instruct"] = resolved_voice

        with self._lock:
            audio = model.generate(**kwargs)

        # OmniVoice.generate() returns list[np.ndarray] (one 1-D waveform per batch item).
        if isinstance(audio, (list, tuple)):
            if not audio:
                return b""
            if not isinstance(audio[0], (int, float)):
                audio = audio[0]

        if hasattr(audio, "detach"):
            audio = audio.detach().cpu()
        if hasattr(audio, "reshape"):
            audio = audio.reshape(-1)
        if hasattr(audio, "tolist"):
            samples = audio.tolist()
        else:
            samples = list(audio)

        return float_samples_to_pcm_s16le(samples)

    async def synthesize_stream(
        self,
        text: str,
        voice_id: str | None = None,
    ) -> AsyncIterator[TTSChunk]:
        sentences = split_sentences(text)
        for seq, sentence in enumerate(sentences):
            pcm_bytes = await asyncio.to_thread(
                self._synthesize_sentence_sync,
                sentence,
                voice_id,
            )
            yield TTSChunk(
                audio_bytes=pcm_bytes,
                sample_rate=self.sample_rate,
                sentence=sentence,
                seq=seq,
            )
