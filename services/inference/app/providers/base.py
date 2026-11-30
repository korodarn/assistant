from abc import ABC, abstractmethod


class VADProvider(ABC):
    name: str
    device: str

    @abstractmethod
    async def detect_speech(self, audio_bytes: bytes, sample_rate: int = 16000) -> bool:
        """Return True if speech is detected in the given PCM audio chunk."""


class STTProvider(ABC):
    name: str
    device: str
    model: str

    @abstractmethod
    async def transcribe(self, audio_bytes: bytes, sample_rate: int = 16000) -> str:
        """Transcribe spoken audio bytes into plain text."""


class TTSProvider(ABC):
    name: str
    device: str

    @abstractmethod
    async def synthesize(self, text: str, voice_id: str | None = None) -> bytes:
        """Synthesize text into audio bytes (WAV/PCM)."""
