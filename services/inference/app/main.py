from collections.abc import AsyncIterator
import json
from pathlib import Path
from typing import Literal
import wave

from fastapi import FastAPI, Query, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import AliasChoices, BaseModel, ConfigDict, Field

from app.audio import pcm_s16le_to_wav
from app.config import InferenceSettings, get_settings
from app.providers.base import ProviderUnavailableError
from app.providers.kokoro_tts import KOKORO_VOICES, list_custom_kokoro_voices
from app.providers.pocket_tts import POCKET_BUILTIN_VOICES
from app.providers.registry import ProviderBundle, ProviderManager, list_available_providers


class TTSRequest(BaseModel):
    text: str = Field(min_length=1, description="Text to synthesize into speech.")
    voice_id: str | None = Field(default=None, description="Optional voice ID or reference audio path.")
    format: Literal["wav", "pcm"] = Field(
        default="wav",
        description="Output audio format: 'wav' (buffered WAV) or 'pcm' (streaming s16le PCM).",
    )


class ConfigureProvidersRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    vad_provider: str | None = Field(
        default=None,
        validation_alias=AliasChoices("vad_provider", "vadProvider"),
    )
    vad_device: str | None = Field(
        default=None,
        validation_alias=AliasChoices("vad_device", "vadDevice"),
    )
    vad_threshold: float | None = Field(
        default=None,
        ge=0.0,
        le=1.0,
        validation_alias=AliasChoices("vad_threshold", "vadThreshold"),
    )
    stt_provider: str | None = Field(
        default=None,
        validation_alias=AliasChoices("stt_provider", "sttProvider"),
    )
    stt_model: str | None = Field(
        default=None,
        validation_alias=AliasChoices("stt_model", "sttModel"),
    )
    stt_device: str | None = Field(
        default=None,
        validation_alias=AliasChoices("stt_device", "sttDevice"),
    )
    stt_compute_type: str | None = Field(
        default=None,
        validation_alias=AliasChoices("stt_compute_type", "sttComputeType"),
    )
    stt_language: str | None = Field(
        default=None,
        validation_alias=AliasChoices("stt_language", "sttLanguage"),
    )
    tts_provider: str | None = Field(
        default=None,
        validation_alias=AliasChoices("tts_provider", "ttsProvider"),
    )
    tts_model: str | None = Field(
        default=None,
        validation_alias=AliasChoices("tts_model", "ttsModel"),
    )
    tts_device: str | None = Field(
        default=None,
        validation_alias=AliasChoices("tts_device", "ttsDevice"),
    )
    tts_sample_rate: int | None = Field(
        default=None,
        ge=8000,
        le=48000,
        validation_alias=AliasChoices("tts_sample_rate", "ttsSampleRate"),
    )
    tts_default_voice: str | None = Field(
        default=None,
        validation_alias=AliasChoices("tts_default_voice", "ttsDefaultVoice"),
    )
    tts_pocket_decode_steps: int | None = Field(
        default=None,
        validation_alias=AliasChoices(
            "tts_pocket_decode_steps",
            "pocket_decode_steps",
            "pocketDecodeSteps",
        ),
    )


class UnloadProvidersRequest(BaseModel):
    targets: list[Literal["vad", "stt", "tts"]] | None = None


def _wav_duration_seconds(path: Path) -> float | None:
    try:
        with wave.open(str(path), "rb") as wf:
            rate = wf.getframerate()
            if rate > 0:
                return round(wf.getnframes() / rate, 3)
    except (OSError, wave.Error):
        return None
    return None


def _scan_pocket_voices(voices_dir: str) -> list[dict[str, object]]:
    options: list[dict[str, object]] = []
    root = Path(voices_dir)

    if root.is_dir():
        for entry in sorted(root.iterdir()):
            if entry.is_dir():
                seen_files: set[str] = set()
                manifest = entry / "voices.json"
                if manifest.is_file():
                    try:
                        data = json.loads(manifest.read_text(encoding="utf-8"))
                    except (OSError, json.JSONDecodeError):
                        data = []
                    if isinstance(data, list):
                        for item in data:
                            if not isinstance(item, dict):
                                continue
                            file_name = item.get("file")
                            if not isinstance(file_name, str):
                                continue
                            wav_path = entry / file_name
                            if not wav_path.is_file():
                                continue
                            seen_files.add(file_name)
                            voice_id = str(item.get("id") or f"{entry.name}/{file_name}")
                            label = str(item.get("label") or wav_path.stem.replace("_", " ").title())
                            opt: dict[str, object] = {
                                "id": voice_id,
                                "label": label,
                                "path": str(wav_path.resolve()),
                                "builtin": False,
                            }
                            if item.get("mood"):
                                opt["mood"] = str(item["mood"])
                            dur = item.get("duration_seconds")
                            if isinstance(dur, (int, float)):
                                opt["durationSeconds"] = round(float(dur), 3)
                            else:
                                measured = _wav_duration_seconds(wav_path)
                                if measured is not None:
                                    opt["durationSeconds"] = measured
                            options.append(opt)

                for wav_path in sorted(entry.glob("*.wav")):
                    if wav_path.name in seen_files:
                        continue
                    opt = {
                        "id": f"{entry.name}/{wav_path.name}",
                        "label": f"{entry.name.replace('_', ' ').title()} — {wav_path.stem.replace('_', ' ').title()}",
                        "path": str(wav_path.resolve()),
                        "builtin": False,
                    }
                    measured = _wav_duration_seconds(wav_path)
                    if measured is not None:
                        opt["durationSeconds"] = measured
                    options.append(opt)
            elif entry.is_file() and entry.suffix.lower() == ".wav":
                opt = {
                    "id": entry.name,
                    "label": entry.stem.replace("_", " ").title(),
                    "path": str(entry.resolve()),
                    "builtin": False,
                }
                measured = _wav_duration_seconds(entry)
                if measured is not None:
                    opt["durationSeconds"] = measured
                options.append(opt)

    for voice_id, label in POCKET_BUILTIN_VOICES:
        options.append(
            {
                "id": voice_id,
                "label": label,
                "builtin": True,
            }
        )
    return options


def _scan_kokoro_voices(kokoro_voices_dir: str) -> list[dict[str, object]]:
    options: list[dict[str, object]] = [
        {
            "id": voice_id,
            "label": label,
            "gender": gender,
            "lang": lang,
            "custom": False,
        }
        for voice_id, label, gender, lang in KOKORO_VOICES
    ]
    for voice_id, label, gender, lang in list_custom_kokoro_voices(kokoro_voices_dir):
        options.append(
            {
                "id": voice_id,
                "label": label,
                "gender": gender,
                "lang": lang,
                "custom": True,
            }
        )
    return options


def _build_health_payload(manager: ProviderManager) -> dict[str, object]:
    bundle = manager.bundle
    tts_model = getattr(bundle.tts, "model", None) or getattr(bundle.tts, "model_id", None)
    tts_descriptor: dict[str, object] = {
        "provider": bundle.tts.name,
        "device": bundle.tts.device,
        "loaded": bool(bundle.tts.is_loaded),
    }
    if tts_model is not None:
        tts_descriptor["model"] = str(tts_model)
    tts_extra = bundle.tts.descriptor_extra()
    if tts_extra:
        tts_descriptor["extra"] = tts_extra

    vad_descriptor: dict[str, object] = {
        "provider": bundle.vad.name,
        "device": bundle.vad.device,
        "loaded": bool(bundle.vad.is_loaded),
    }
    vad_extra = bundle.vad.descriptor_extra()
    if vad_extra:
        vad_descriptor["extra"] = vad_extra

    stt_descriptor: dict[str, object] = {
        "provider": bundle.stt.name,
        "device": bundle.stt.device,
        "model": bundle.stt.model,
        "loaded": bool(bundle.stt.is_loaded),
    }
    stt_extra = bundle.stt.descriptor_extra()
    if stt_extra:
        stt_descriptor["extra"] = stt_extra

    return {
        "status": "ok",
        "service": "inference",
        "providers": {
            "vad": vad_descriptor,
            "stt": stt_descriptor,
            "tts": tts_descriptor,
        },
        "availableProviders": list_available_providers(),
    }


def create_app(
    providers: ProviderBundle | None = None,
    settings: InferenceSettings | None = None,
) -> FastAPI:
    resolved_settings = settings or get_settings()
    manager = ProviderManager(resolved_settings, bundle=providers)

    app = FastAPI(
        title="Assistant Inference Sidecar",
        version="0.1.0",
    )
    app.state.provider_manager = manager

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
        return _build_health_payload(manager)

    @app.get("/voices")
    async def voices() -> dict[str, object]:
        current_settings = manager.settings
        return {
            "pocketVoices": _scan_pocket_voices(current_settings.voices_dir),
            "kokoroVoices": _scan_kokoro_voices(current_settings.kokoro_voices_dir),
        }

    @app.post("/providers/configure")
    async def configure_providers(payload: ConfigureProvidersRequest) -> dict[str, object]:
        updates = payload.model_dump(exclude_none=True, by_alias=False)
        manager.configure(updates)
        return _build_health_payload(manager)

    @app.post("/providers/unload")
    async def unload_providers(request: Request) -> dict[str, object]:
        raw_body = await request.body()
        targets: list[str] | None = None
        if raw_body.strip():
            try:
                parsed = json.loads(raw_body)
            except json.JSONDecodeError as exc:
                raise ValueError(f"Invalid JSON payload: {exc}") from exc
            if not isinstance(parsed, dict):
                raise ValueError("Unload payload must be a JSON object.")
            req = UnloadProvidersRequest.model_validate(parsed)
            targets = list(req.targets) if req.targets is not None else None
        manager.unload(targets)
        return _build_health_payload(manager)

    @app.post("/vad")
    async def vad(
        request: Request,
        sample_rate: int = Query(default=16000, ge=8000, le=48000),
    ) -> dict[str, object]:
        audio_bytes = await request.body()
        if not audio_bytes:
            raise ValueError("Audio body must not be empty.")
        result = await manager.bundle.vad.detect_speech(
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
        result = await manager.bundle.stt.transcribe(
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

        tts_provider = manager.bundle.tts
        if payload.format == "pcm":
            stream = tts_provider.synthesize_stream(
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

        pcm_bytes = await tts_provider.synthesize(
            text,
            voice_id=payload.voice_id,
        )
        wav_bytes = pcm_s16le_to_wav(
            pcm_bytes,
            sample_rate=tts_provider.sample_rate,
        )
        return Response(
            content=wav_bytes,
            media_type="audio/wav",
            headers={
                "X-Sample-Rate": str(tts_provider.sample_rate),
                "X-Channels": "1",
            },
        )

    return app


app = create_app()
