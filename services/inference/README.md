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

To install real ML backends (`numpy`, `torch`, `faster-whisper`, `silero-vad`, `omnivoice`):

```bash
uv sync --extra ml
```

For quick offline testing without ML weights, set:

```bash
VAD_PROVIDER=stub STT_PROVIDER=stub TTS_PROVIDER=stub uv run uvicorn app.main:app --port 8001
```

## Endpoints

- `GET /health` — Provider configuration & readiness descriptor.
- `POST /vad?sample_rate=16000` — Accepts raw `s16le` PCM or WAV body; returns `{ is_speech, probability, sample_rate }`.
- `POST /stt?sample_rate=16000&language=en` — Accepts raw `s16le` PCM or WAV body; returns `{ text, language, duration_seconds }`.
- `POST /tts` — Accepts JSON `{ text, voice_id?, format?: "wav" | "pcm" }`.
  - `format="wav"` returns buffered `audio/wav`.
  - `format="pcm"` streams sentence-level `s16le` mono PCM chunks (`X-Sample-Rate`, `X-Channels`, `X-Sample-Format` headers).

## Tests

```bash
uv run python -m unittest discover -s tests -v
```
