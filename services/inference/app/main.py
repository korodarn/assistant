from fastapi import FastAPI

from app.config import get_settings
from app.providers.registry import build_providers

settings = get_settings()
providers = build_providers(settings)

app = FastAPI(
    title="Assistant Inference Sidecar",
    version="0.1.0",
)


@app.get("/health")
async def health() -> dict[str, object]:
    return {
        "status": "ok",
        "service": "inference",
        "providers": {
            "vad": {
                "provider": providers.vad.name,
                "device": providers.vad.device,
            },
            "stt": {
                "provider": providers.stt.name,
                "device": providers.stt.device,
                "model": providers.stt.model,
            },
            "tts": {
                "provider": providers.tts.name,
                "device": providers.tts.device,
            },
        },
    }
