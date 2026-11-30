# Phase 1 — Python ML Inference Sidecar (`services/inference`)

- **Status:** Done
- **Parent:** [phase-1-mvp.md](phase-1-mvp.md)
- **Architecture Reference:** [project_architecture_phase_1_blueprint.md](../references/project_architecture_phase_1_blueprint.md)

## Goal
Stand up the stateless Python FastAPI inference sidecar (`services/inference`) with modular provider adapters and HTTP endpoints for Silero VAD (`/vad`), Faster-Whisper STT (`/stt`), and OmniVoice TTS (`/tts`) with sentence-level streaming output.

## Scope & Non-Goals
- **In scope:**
  - `VADProvider`, `STTProvider`, `TTSProvider` abstract interfaces and structured result types in `app/providers/base.py`.
  - `SileroVADProvider` in `app/providers/silero_vad.py` (16kHz/8kHz PCM `s16le` or WAV, lazy model load, `cpu`/`cuda` device support).
  - `FasterWhisperSTTProvider` in `app/providers/faster_whisper_stt.py` (PCM `s16le` or WAV, configurable model & device, `int8` on CPU / `float16` on CUDA).
  - `OmniVoiceTTSProvider` in `app/providers/omnivoice_tts.py` (sentence-level splitting & streaming synthesis, `voice_id` support, WAV & raw PCM output).
  - Provider registry (`app/providers/registry.py`) and configuration (`app/config.py`, `.env.example`) with clean fallback/error reporting when ML extras aren't installed.
  - FastAPI endpoints: `GET /health`, `POST /vad`, `POST /stt`, `POST /tts`.
  - Unit & ASGI endpoint tests (`tests/`) runnable offline with `uv run --no-sync python -m unittest`.
- **Out of scope:**
  - Application state, SQLite, conversation history, or WebSocket session management (handled by `apps/server` in Milestone 5).
  - Speaker isolation / diarization (Phase 3).

## Checklist
- [x] Update `pyproject.toml` `ml` extra to include `omnivoice` alongside `torch`, `faster-whisper`, `silero-vad`, and `numpy`.
- [x] Expand `app/config.py` and `.env.example` with VAD/STT/TTS tuning settings (`VAD_THRESHOLD`, `STT_COMPUTE_TYPE`, `TTS_MODEL`, `TTS_SAMPLE_RATE`).
- [x] Update `app/providers/base.py` with structured `VADResult`, `STTResult`, `TTSChunk` types and `synthesize_stream` on `TTSProvider`.
- [x] Implement `app/audio.py` helper utilities (PCM `s16le` <-> float32 normalization, WAV header parsing & encoding, stereo-to-mono downmix, sentence splitting).
- [x] Implement `SileroVADProvider` (`app/providers/silero_vad.py`).
- [x] Implement `FasterWhisperSTTProvider` (`app/providers/faster_whisper_stt.py`).
- [x] Implement `OmniVoiceTTSProvider` (`app/providers/omnivoice_tts.py`).
- [x] Wire providers into `app/providers/registry.py` and expose `/vad`, `/stt`, `/tts` in `app/main.py` with structured error responses.
- [x] Add unit and ASGI integration tests in `services/inference/tests/` and verify with `uv run --no-sync python -m unittest`.

## Decisions & Notes
- 2026-11-30: All ML providers (`SileroVADProvider`, `FasterWhisperSTTProvider`, `OmniVoiceTTSProvider`) lazy-load their underlying ML libraries/weights on first inference inside `asyncio.to_thread` with a `threading.Lock`, keeping `/health` instant and raising `ProviderUnavailableError` (mapped to HTTP `503`) if `--extra ml` is not installed.
- 2026-11-30: `POST /vad` and `POST /stt` accept raw `s16le` PCM or WAV bodies to avoid base64/multipart overhead between Bun and Python; `POST /tts` supports `format="wav"` (buffered WAV) and `format="pcm"` (sentence-level streaming `s16le` PCM with `X-Sample-Rate` header).
- 2026-11-30: Note for host setup: run `cd services/inference && uv sync --extra ml` in a networked environment to download `torch`, `faster-whisper`, `silero-vad`, `numpy`, and `omnivoice` weights/wheels.
- 2026-11-30: Next step is Milestone 5 in [phase-1-mvp.md](phase-1-mvp.md) (`phase-1-voice-pipeline.md`: browser 16kHz PCM WebAudio Worklet, `/ws/session/:conversationId` audio pipeline, sentence-chunked TTS playback, and barge-in cancellation).

## Verification
1. `cd services/inference && uv run --no-sync python -m unittest discover -s tests -v` — **Passed** (13 tests in 0.023s: audio PCM/WAV/sentence utilities, ASGI endpoint & provider registry tests, plus OmniVoice batch-output and Faster-Whisper resampling regressions).
2. `bun run typecheck` — **Passed** (`@assistant/shared`, `@assistant/server`, `@assistant/web` all exited 0).
3. `bun test` — **Passed** (13 tests, 73 assertions across `apps/server`).
