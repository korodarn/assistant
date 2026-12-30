from pydantic_settings import BaseSettings, SettingsConfigDict


class InferenceSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=("../../.env", ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    inference_host: str = "127.0.0.1"
    inference_port: int = 8001

    vad_provider: str = "silero"
    vad_device: str = "cpu"
    vad_threshold: float = 0.5

    stt_provider: str = "faster-whisper"
    stt_model: str = "base.en"
    stt_device: str = "cpu"
    stt_compute_type: str = "auto"
    stt_language: str | None = None

    tts_provider: str = "omnivoice"
    tts_model: str = "k2-fsa/OmniVoice"
    tts_device: str = "cpu"
    tts_sample_rate: int = 24000
    tts_default_voice: str = "default"
    tts_pocket_decode_steps: int = 4

    voices_dir: str = "../../data/voices"
    voice_cache_dir: str = "../../data/cache/pocket_tts_voices"
    kokoro_voices_dir: str = "../../data/kokoro_voices"


def get_settings() -> InferenceSettings:
    return InferenceSettings()
