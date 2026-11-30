from collections.abc import AsyncIterator

from app.audio import decode_audio_to_pcm_s16le, split_sentences
from app.providers.base import (
    STTProvider,
    STTResult,
    TTSChunk,
    TTSProvider,
    VADProvider,
    VADResult,
)


class StubVADProvider(VADProvider):
    def __init__(self, name: str = "stub", device: str = "cpu") -> None:
        self.name = name
        self.device = device

    async def detect_speech(self, audio_bytes: bytes, sample_rate: int = 16000) -> VADResult:
        pcm, sr = decode_audio_to_pcm_s16le(audio_bytes, default_sample_rate=sample_rate)
        has_audio = len(pcm) > 0
        return VADResult(
            is_speech=has_audio,
            probability=1.0 if has_audio else 0.0,
            sample_rate=sr,
        )


class StubSTTProvider(STTProvider):
    def __init__(
        self,
        name: str = "stub",
        device: str = "cpu",
        model: str = "base.en",
    ) -> None:
        self.name = name
        self.device = device
        self.model = model

    async def transcribe(
        self,
        audio_bytes: bytes,
        sample_rate: int = 16000,
        language: str | None = None,
    ) -> STTResult:
        pcm, sr = decode_audio_to_pcm_s16le(audio_bytes, default_sample_rate=sample_rate)
        duration = len(pcm) / (2 * sr) if sr > 0 else 0.0
        return STTResult(
            text="",
            language=language or "en",
            duration_seconds=round(duration, 4),
        )


class StubTTSProvider(TTSProvider):
    def __init__(
        self,
        name: str = "stub",
        device: str = "cpu",
        sample_rate: int = 24000,
    ) -> None:
        self.name = name
        self.device = device
        self.sample_rate = sample_rate

    async def synthesize_stream(
        self,
        text: str,
        voice_id: str | None = None,
    ) -> AsyncIterator[TTSChunk]:
        sentences = split_sentences(text)
        # 10ms of silence per sentence (s16le mono) so callers receive valid PCM frames.
        silence = b"\x00\x00" * (self.sample_rate // 100)
        for seq, sentence in enumerate(sentences):
            yield TTSChunk(
                audio_bytes=silence,
                sample_rate=self.sample_rate,
                sentence=sentence,
                seq=seq,
            )
