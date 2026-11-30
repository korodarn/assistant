from app.providers.base import STTProvider, TTSProvider, VADProvider


class StubVADProvider(VADProvider):
    def __init__(self, name: str = "stub", device: str = "cpu") -> None:
        self.name = name
        self.device = device

    async def detect_speech(self, audio_bytes: bytes, sample_rate: int = 16000) -> bool:
        return len(audio_bytes) > 0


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

    async def transcribe(self, audio_bytes: bytes, sample_rate: int = 16000) -> str:
        return ""


class StubTTSProvider(TTSProvider):
    def __init__(self, name: str = "stub", device: str = "cpu") -> None:
        self.name = name
        self.device = device

    async def synthesize(self, text: str, voice_id: str | None = None) -> bytes:
        return b""
