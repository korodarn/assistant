from abc import ABC, abstractmethod
from collections.abc import AsyncIterator
from dataclasses import dataclass


class ProviderUnavailableError(RuntimeError):
    """Raised when a configured ML provider dependency or model cannot be loaded."""


@dataclass(frozen=True)
class VADResult:
    is_speech: bool
    probability: float
    sample_rate: int


@dataclass(frozen=True)
class STTResult:
    text: str
    language: str | None = None
    duration_seconds: float = 0.0


@dataclass(frozen=True)
class TTSChunk:
    audio_bytes: bytes
    sample_rate: int
    sentence: str
    seq: int


class VADProvider(ABC):
    name: str
    device: str

    @property
    def is_loaded(self) -> bool:
        return False

    def unload(self) -> None:
        pass

    def descriptor_extra(self) -> dict[str, object]:
        return {}

    @abstractmethod
    async def detect_speech(self, audio_bytes: bytes, sample_rate: int = 16000) -> VADResult:
        """Analyze PCM/WAV audio bytes and return speech detection result."""


class STTProvider(ABC):
    name: str
    device: str
    model: str

    @property
    def is_loaded(self) -> bool:
        return False

    def unload(self) -> None:
        pass

    def descriptor_extra(self) -> dict[str, object]:
        return {}

    @abstractmethod
    async def transcribe(
        self,
        audio_bytes: bytes,
        sample_rate: int = 16000,
        language: str | None = None,
    ) -> STTResult:
        """Transcribe spoken PCM/WAV audio bytes into text."""


class TTSProvider(ABC):
    name: str
    device: str
    sample_rate: int

    @property
    def is_loaded(self) -> bool:
        return False

    def unload(self) -> None:
        pass

    def descriptor_extra(self) -> dict[str, object]:
        return {}

    @abstractmethod
    async def synthesize_stream(
        self,
        text: str,
        voice_id: str | None = None,
    ) -> AsyncIterator[TTSChunk]:
        """Yield synthesized s16le PCM chunks sentence-by-sentence."""
        yield  # pragma: no cover

    async def synthesize(self, text: str, voice_id: str | None = None) -> bytes:
        """Synthesize full text into concatenated s16le PCM bytes."""
        chunks: list[bytes] = []
        async for chunk in self.synthesize_stream(text, voice_id=voice_id):
            chunks.append(chunk.audio_bytes)
        return b"".join(chunks)
