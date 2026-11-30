from collections.abc import Callable
from dataclasses import dataclass

from app.config import InferenceSettings
from app.providers.base import STTProvider, TTSProvider, VADProvider
from app.providers.stubs import StubSTTProvider, StubTTSProvider, StubVADProvider


@dataclass(frozen=True)
class ProviderBundle:
    vad: VADProvider
    stt: STTProvider
    tts: TTSProvider


VADFactory = Callable[[InferenceSettings], VADProvider]
STTFactory = Callable[[InferenceSettings], STTProvider]
TTSFactory = Callable[[InferenceSettings], TTSProvider]

_VAD_REGISTRY: dict[str, VADFactory] = {
    "stub": lambda s: StubVADProvider(name="stub", device=s.vad_device),
    # Scaffolding placeholder until Milestone 4 wires Silero VAD.
    "silero": lambda s: StubVADProvider(name="silero", device=s.vad_device),
}

_STT_REGISTRY: dict[str, STTFactory] = {
    "stub": lambda s: StubSTTProvider(name="stub", device=s.stt_device, model=s.stt_model),
    # Scaffolding placeholder until Milestone 4 wires Faster-Whisper.
    "faster-whisper": lambda s: StubSTTProvider(
        name="faster-whisper", device=s.stt_device, model=s.stt_model
    ),
}

_TTS_REGISTRY: dict[str, TTSFactory] = {
    "stub": lambda s: StubTTSProvider(name="stub", device=s.tts_device),
    # Scaffolding placeholder until Milestone 4 wires OmniVoice.
    "omnivoice": lambda s: StubTTSProvider(name="omnivoice", device=s.tts_device),
}


def build_providers(settings: InferenceSettings) -> ProviderBundle:
    vad_factory = _VAD_REGISTRY.get(settings.vad_provider)
    if vad_factory is None:
        raise ValueError(f"Unknown VAD provider: {settings.vad_provider}")

    stt_factory = _STT_REGISTRY.get(settings.stt_provider)
    if stt_factory is None:
        raise ValueError(f"Unknown STT provider: {settings.stt_provider}")

    tts_factory = _TTS_REGISTRY.get(settings.tts_provider)
    if tts_factory is None:
        raise ValueError(f"Unknown TTS provider: {settings.tts_provider}")

    return ProviderBundle(
        vad=vad_factory(settings),
        stt=stt_factory(settings),
        tts=tts_factory(settings),
    )
