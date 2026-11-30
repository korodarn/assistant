from collections.abc import AsyncIterator
from typing import Literal

from fastapi import FastAPI, Query, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from app.audio import pcm_s16le_to_wav
from app.config import get_settings
from app.providers.base import ProviderUnavailableError
from app.providers.registry import ProviderBundle, build_providers


class TTSRequest(BaseModel):
    text: str = Field(min_length=1, description="Text to synthesize into speech.")
    voice_id: str | None = Field(default=None, description="Optional voice ID or reference audio path.")
    format: Literal["wav", "pcm"] = Field(
        default="wav",
        description="Output audio format: 'wav' (buffered WAV) or 'pcm' (streaming s16le PCM).",
    )


def create_app(providers: ProviderBundle | None = None) -> FastAPI:
    active_providers = providers or build_providers(get_settings())

    app = FastAPI(
        title="Assistant Inference Sidecar",
        version="0.1.0",
    )

    @app.exception_handler(ValueError)
    async def handle_value_error(_request: Request, exc: ValueError) -> JSONResponse:
        return JSONResponse(
            status_code=400,
            content={"error": {"code": "invalid_input", "message": str(exc)}},
        )

    @app.exception_handler(ProviderUnavailableError)
    async def handle_provider_unavailable(
        _request: Request,
        exc: ProviderUnavailableError,
    ) -> JSONResponse:
        return JSONResponse(
            status_code=503,
            content={"error": {"code": "provider_unavailable", "message": str(exc)}},
        )

    @app.get("/health")
    async def health() -> dict[str, object]:
        return {
            "status": "ok",
            "service": "inference",
            "providers": {
                "vad": {
                    "provider": active_providers.vad.name,
                    "device": active_providers.vad.device,
                },
                "stt": {
                    "provider": active_providers.stt.name,
                    "device": active_providers.stt.device,
                    "model": active_providers.stt.model,
                },
                "tts": {
                    "provider": active_providers.tts.name,
                    "device": active_providers.tts.device,
                },
            },
        }

    @app.post("/vad")
    async def vad(
        request: Request,
        sample_rate: int = Query(default=16000, ge=8000, le=48000),
    ) -> dict[str, object]:
        audio_bytes = await request.body()
        if not audio_bytes:
            raise ValueError("Audio body must not be empty.")
        result = await active_providers.vad.detect_speech(
            audio_bytes,
            sample_rate=sample_rate,
        )
        return {
            "is_speech": result.is_speech,
            "probability": result.probability,
            "sample_rate": result.sample_rate,
        }

    @app.post("/stt")
    async def stt(
        request: Request,
        sample_rate: int = Query(default=16000, ge=8000, le=48000),
        language: str | None = Query(default=None),
    ) -> dict[str, object]:
        audio_bytes = await request.body()
        if not audio_bytes:
            raise ValueError("Audio body must not be empty.")
        result = await active_providers.stt.transcribe(
            audio_bytes,
            sample_rate=sample_rate,
            language=language,
        )
        return {
            "text": result.text,
            "language": result.language,
            "duration_seconds": result.duration_seconds,
        }

    @app.post("/tts")
    async def tts(payload: TTSRequest) -> Response:
        text = payload.text.strip()
        if not text:
            raise ValueError("TTS text must not be empty.")

        if payload.format == "pcm":
            stream = active_providers.tts.synthesize_stream(
                text,
                voice_id=payload.voice_id,
            )
            first_chunk = await anext(stream, None)
            if first_chunk is None:
                raise ValueError("TTS text produced no synthesizable sentences.")

            async def audio_generator() -> AsyncIterator[bytes]:
                if first_chunk.audio_bytes:
                    yield first_chunk.audio_bytes
                async for chunk in stream:
                    if chunk.audio_bytes:
                        yield chunk.audio_bytes

            return StreamingResponse(
                audio_generator(),
                media_type="audio/pcm",
                headers={
                    "X-Sample-Rate": str(first_chunk.sample_rate),
                    "X-Channels": "1",
                    "X-Sample-Format": "s16le",
                },
            )

        pcm_bytes = await active_providers.tts.synthesize(
            text,
            voice_id=payload.voice_id,
        )
        wav_bytes = pcm_s16le_to_wav(
            pcm_bytes,
            sample_rate=active_providers.tts.sample_rate,
        )
        return Response(
            content=wav_bytes,
            media_type="audio/wav",
            headers={
                "X-Sample-Rate": str(active_providers.tts.sample_rate),
                "X-Channels": "1",
            },
        )

    return app


app = create_app()
