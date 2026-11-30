from collections.abc import Callable
from dataclasses import dataclass

from app.config import InferenceSettings
from app.providers.base import STTProvider, TTSProvider, VADProvider
from app.providers.faster_whisper_stt import FasterWhisperSTTProvider
from app.providers.omnivoice_tts import OmniVoiceTTSProvider
from app.providers.silero_vad import SileroVADProvider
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
    "silero": lambda s: SileroVADProvider(
        device=s.vad_device,
        threshold=s.vad_threshold,
    ),
}

_STT_REGISTRY: dict[str, STTFactory] = {
    "stub": lambda s: StubSTTProvider(name="stub", device=s.stt_device, model=s.stt_model),
    "faster-whisper": lambda s: FasterWhisperSTTProvider(
        model=s.stt_model,
        device=s.stt_device,
        compute_type=s.stt_compute_type,
        default_language=s.stt_language,
    ),
}

_TTS_REGISTRY: dict[str, TTSFactory] = {
    "stub": lambda s: StubTTSProvider(
        name="stub",
        device=s.tts_device,
        sample_rate=s.tts_sample_rate,
    ),
    "omnivoice": lambda s: OmniVoiceTTSProvider(
        model_id=s.tts_model,
        device=s.tts_device,
        sample_rate=s.tts_sample_rate,
        default_voice=s.tts_default_voice,
    ),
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
