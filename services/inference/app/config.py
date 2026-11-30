from pydantic_settings import BaseSettings, SettingsConfigDict


class InferenceSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    inference_host: str = "127.0.0.1"
    inference_port: int = 8001

    vad_provider: str = "silero"
    vad_device: str = "cpu"

    stt_provider: str = "faster-whisper"
    stt_model: str = "base.en"
    stt_device: str = "cpu"

    tts_provider: str = "omnivoice"
    tts_device: str = "cpu"


def get_settings() -> InferenceSettings:
    return InferenceSettings()
