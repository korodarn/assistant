from collections.abc import Callable
from dataclasses import dataclass
import threading

from app.config import InferenceSettings
from app.providers.base import STTProvider, TTSProvider, VADProvider
from app.providers.faster_whisper_stt import FasterWhisperSTTProvider
from app.providers.kokoro_tts import KokoroTTSProvider
from app.providers.omnivoice_tts import OmniVoiceTTSProvider
from app.providers.parakeet_stt import ParakeetONNXSTTProvider
from app.providers.pocket_tts import POCKET_DECODE_PRESETS, PocketTTSProvider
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
    "parakeet": lambda s: ParakeetONNXSTTProvider(
        model=s.stt_model if "parakeet" in s.stt_model.lower() else "nemo-parakeet-tdt-0.6b-v3",
        device=s.stt_device,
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
    "pocket-tts": lambda s: PocketTTSProvider(
        decode_steps=s.tts_pocket_decode_steps,
        sample_rate=s.tts_sample_rate,
        default_voice=s.tts_default_voice,
        voices_dir=s.voices_dir,
        voice_cache_dir=s.voice_cache_dir,
        device="cpu",
    ),
    "kokoro": lambda s: KokoroTTSProvider(
        model_id=s.tts_model if "kokoro" in s.tts_model.lower() else "hexgrad/Kokoro-82M",
        device=s.tts_device,
        sample_rate=s.tts_sample_rate,
        default_voice=s.tts_default_voice,
        kokoro_voices_dir=s.kokoro_voices_dir,
    ),
}

_VALID_TARGETS = ("vad", "stt", "tts")


def list_available_providers() -> dict[str, list[str]]:
    return {
        "vad": list(_VAD_REGISTRY.keys()),
        "stt": list(_STT_REGISTRY.keys()),
        "tts": list(_TTS_REGISTRY.keys()),
    }


def _validate_settings(settings: InferenceSettings) -> None:
    if settings.vad_provider not in _VAD_REGISTRY:
        raise ValueError(f"Unknown VAD provider: {settings.vad_provider}")
    if settings.stt_provider not in _STT_REGISTRY:
        raise ValueError(f"Unknown STT provider: {settings.stt_provider}")
    if settings.tts_provider not in _TTS_REGISTRY:
        raise ValueError(f"Unknown TTS provider: {settings.tts_provider}")
    if settings.tts_pocket_decode_steps not in POCKET_DECODE_PRESETS:
        raise ValueError(
            f"Unsupported pocket decode_steps {settings.tts_pocket_decode_steps!r}; "
            f"choose one of {sorted(POCKET_DECODE_PRESETS)}"
        )


def build_providers(settings: InferenceSettings) -> ProviderBundle:
    _validate_settings(settings)
    return ProviderBundle(
        vad=_VAD_REGISTRY[settings.vad_provider](settings),
        stt=_STT_REGISTRY[settings.stt_provider](settings),
        tts=_TTS_REGISTRY[settings.tts_provider](settings),
    )


class ProviderManager:
    """Thread-safe holder for mutable inference settings and hot-swappable providers."""

    def __init__(
        self,
        settings: InferenceSettings,
        bundle: ProviderBundle | None = None,
    ) -> None:
        self._lock = threading.RLock()
        self._settings = settings.model_copy(deep=True)
        self._bundle = bundle if bundle is not None else build_providers(self._settings)

    @property
    def settings(self) -> InferenceSettings:
        with self._lock:
            return self._settings.model_copy(deep=True)

    @property
    def bundle(self) -> ProviderBundle:
        with self._lock:
            return self._bundle

    def configure(self, updates: dict[str, object]) -> ProviderBundle:
        with self._lock:
            current = self._settings
            filtered = {k: v for k, v in updates.items() if v is not None}
            if not filtered:
                return self._bundle

            next_settings = current.model_copy(update=filtered)
            _validate_settings(next_settings)

            vad_changed = any(
                getattr(next_settings, field) != getattr(current, field)
                for field in ("vad_provider", "vad_device")
            )
            stt_changed = any(
                getattr(next_settings, field) != getattr(current, field)
                for field in ("stt_provider", "stt_model", "stt_device", "stt_compute_type")
            )
            tts_changed = any(
                getattr(next_settings, field) != getattr(current, field)
                for field in (
                    "tts_provider",
                    "tts_model",
                    "tts_device",
                    "tts_sample_rate",
                    "tts_pocket_decode_steps",
                    "voices_dir",
                    "voice_cache_dir",
                    "kokoro_voices_dir",
                )
            )

            vad_provider = self._bundle.vad
            if vad_changed:
                vad_provider.unload()
                vad_provider = _VAD_REGISTRY[next_settings.vad_provider](next_settings)
            elif next_settings.vad_threshold != current.vad_threshold and hasattr(
                vad_provider, "threshold"
            ):
                vad_provider.threshold = next_settings.vad_threshold  # type: ignore[attr-defined]

            stt_provider = self._bundle.stt
            if stt_changed:
                stt_provider.unload()
                stt_provider = _STT_REGISTRY[next_settings.stt_provider](next_settings)
            elif next_settings.stt_language != current.stt_language and hasattr(
                stt_provider, "default_language"
            ):
                stt_provider.default_language = next_settings.stt_language  # type: ignore[attr-defined]

            tts_provider = self._bundle.tts
            if tts_changed:
                tts_provider.unload()
                tts_provider = _TTS_REGISTRY[next_settings.tts_provider](next_settings)
            elif next_settings.tts_default_voice != current.tts_default_voice and hasattr(
                tts_provider, "default_voice"
            ):
                tts_provider.default_voice = next_settings.tts_default_voice  # type: ignore[attr-defined]

            self._settings = next_settings
            self._bundle = ProviderBundle(
                vad=vad_provider,
                stt=stt_provider,
                tts=tts_provider,
            )
            return self._bundle

    def unload(self, targets: list[str] | None = None) -> list[str]:
        selected = list(targets) if targets else list(_VALID_TARGETS)
        invalid = [t for t in selected if t not in _VALID_TARGETS]
        if invalid:
            raise ValueError(
                f"Unknown unload target(s): {', '.join(invalid)}. Expected one of: vad, stt, tts."
            )

        unloaded: list[str] = []
        with self._lock:
            for target in selected:
                if target == "vad":
                    self._bundle.vad.unload()
                elif target == "stt":
                    self._bundle.stt.unload()
                elif target == "tts":
                    self._bundle.tts.unload()
                unloaded.append(target)
        return unloaded
