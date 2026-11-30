# Inference Sidecar (`services/inference`)

Stateless Python FastAPI microservice for local audio ML inference (VAD, STT, TTS).

## Prerequisites

- [uv](https://docs.astral.sh/uv/)
- Python `>=3.11,<3.13` (automatically managed by `uv`)

## Setup & Run

```bash
uv sync
uv run uvicorn app.main:app --reload --port 8001
```

Verify health endpoint:

```bash
curl http://127.0.0.1:8001/health
```

## Optional ML Dependencies (Milestone 4)

Heavy ML packages (`torch`, `faster-whisper`, `silero-vad`) are grouped under the `ml` extra so baseline scaffolding stays lightweight:

```bash
uv sync --extra ml
```
