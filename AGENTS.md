# Repository Agent Instructions

This repository is a self-hosted, local-first, real-time voice & text assistant, recorder, and RP companion.

## Required Reading Before Making Changes
1. **[agent/persona.md](agent/persona.md)** — Engineering philosophy, modularity principles, and how to use `agent/projects/`.
2. **[agent/references/project_architecture_phase_1_blueprint.md](agent/references/project_architecture_phase_1_blueprint.md)** — Master architecture, hardware targets, stack, and Phase 1–5 roadmap.
3. **[agent/projects/README.md](agent/projects/README.md)** — Index of active phase trackers and tangent docs. Read the relevant tracker before starting work and update it before finishing.

---

## Non-Negotiable Architecture Rules

### 1. Service & Language Boundaries
- **`packages/shared` (TypeScript):** Shared types, WebSocket event schemas, Role Card types, DB DTOs, and prompt-building utilities. No runtime side effects.
- **`apps/server` (Bun + TypeScript):** Owns **all** application state, SQLite/Drizzle persistence (`bun:sqlite`), WebSocket sessions, conversation history, prompt assembly, and OpenAI-compatible LLM streaming.
- **`apps/web` (SolidJS 2.0 + Vite + Tailwind + TypeScript):** Browser UI, WebAudio mic capture, audio playback queue, inline message editing, and Role Manager.
- **`services/inference` (Python FastAPI, managed with `uv`):** Stateless ML audio inference sidecar **only** (`/health`, `/vad`, `/stt`, `/tts`). Never store app state, DB connections, or conversation history in Python.

### 2. Modularity & Swappable Providers
- Every AI/audio capability (`VAD`, `STT`, `TTS`, `LLM`) must sit behind a clean interface / abstract base class and be selectable via configuration (`.env`), not hardcoded into routes or UI components.
- Keep schemas extensible for future phases (e.g., nullable `avatar_config_json` on `roles`), but **do not build out-of-scope features** from Phases 2–5 unless working on a dedicated tangent doc in `agent/projects/`.

### 3. SolidJS 2.0 Guardrails (CRITICAL — Do NOT Use Solid 1.x Patterns)
- **No `createResource`:** Use async `createMemo` and reactive graph primitives.
- **Split `createEffect`:** Use `createEffect(compute, apply)` to separate tracking from side effects. Do not use removed `on()` or `createComputed()`.
- **No `batch()`, `startTransition()`, or `useTransition()`:** Writes batch automatically on a microtask (`flush()` only when synchronous flushing is required). Use `isPending` and `latest` directly.
- **Stores use direct drafts:** `produce()` and `createMutable()` are removed; store setters receive a mutable draft directly.
- **`<Loading>` replaces `<Suspense>`** for initial async readiness boundaries.
- **TypeScript/JSX:** Set `"jsxImportSource": "@solidjs/web"` in `apps/web/tsconfig.json` and import DOM/JSX types from `@solidjs/web`.
- **Diagnostics:** If Solid 2.0 dev mode emits a diagnostic code (e.g., `[STRICT_READ_UNTRACKED]`), inspect `node_modules/solid-js/skills/` for the official repair guide before patching.

### 4. Tooling & Environment Conventions
- **JS/TS:** Use `bun` (`bun install`, `bun run ...`, `bun test`) as the workspace package manager and server runtime.
- **Python (`services/inference`):** Use `uv` with Python `>=3.11,<3.13` (3.12 recommended) to ensure prebuilt wheel compatibility for PyTorch / Faster-Whisper / Silero VAD / OmniVoice, even if the system default Python is newer.
- **Hardware Target:** Single host with RTX 4090 (24GB VRAM) + 64GB RAM. Default audio/ML configs should allow independent `cpu` / `cuda` device selection so VRAM stays prioritized for the local LLM.
- **Secrets & Local Files:** Never commit `.env`, SQLite database files (`*.db`, `*.db-wal`, `*.db-shm`), downloaded model weights, or local audio recordings. Keep `.env.example` up to date whenever adding config variables.

---

## Project Tracking Workflow (`agent/projects/`)
- **Before coding:** Read the relevant doc in `agent/projects/` to see current status, decisions, and scope.
- **While coding:** If you discover an exploratory tangent, blocker, or future-phase idea, log it in `agent/projects/` (either in the active doc's Notes/Tangents section or as a new `tangent-<topic>.md`) instead of silently expanding scope.
- **Before finishing:** Update the active doc in `agent/projects/` with:
  - Checked-off tasks
  - Any architectural/library decisions made (and why)
  - Verification commands run and their results
  - Clear next steps for the next session

---

## Phase 1.5 Runtime Gotchas
- **Audio / ML sidecar (`services/inference`):**
  - Keep CPU `SileroVADProvider` on `load_silero_vad(onnx=True)` (isolated single-threaded `onnxruntime` session) so VAD never mutates global `torch.set_num_threads()` while PocketTTS/Kokoro run.
  - `pocket_tts` calls `torch.set_num_threads(1)` at import time; `KokoroTTSProvider` saves/restores CPU thread counts around inference to avoid throttling.
  - Do **not** pin the stale Parakeet HF commit hash `8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce` (returns HTTP 404); let `onnx_asr.load_model()` resolve the repo default (`revision=None`).
  - Pass `InferenceSettings(_env_file=None)` in unit tests asserting default settings so local `.env` overrides do not break tests.
- **Server / client transport:**
  - `HttpInferenceProvider` retries once with `Connection: close` on transient `ECONNRESET`/`EPIPE`/`ConnectionClosed` (never retrying `AbortError`); `start.sh` launches `uvicorn` with `--timeout-keep-alive 65`.
  - Voice `mic.start` supports `mode: 'ptt' | 'vad'`. `PTT` (hold `Space`) skips Silero VAD completely; `VAD` (`M`) runs Silero VAD plus pre-STT waveform metrics/gating (`AUDIO_MIN_SPEECH_MS`, `AUDIO_MIN_VAD_PROB`, `AUDIO_MIN_RMS_DBFS`, `AUDIO_MAX_ZCR`, `AUDIO_DEBUG_LOG`). Mock all-zero PCM tests in `ws.test.ts` pass `AUDIO_MIN_RMS_DBFS='-96'`.
- **Avatar embed (`gacha-models`):**
  - `start.sh` starts `gacha-models` on `PORT=5174` and `<AvatarPanel>` embeds `?mode=avatar&mcp=off&bg=transparent&character=...` with true WebGL alpha transparency over the page card (no checkerboard) and a loopback `postMessage` bridge (`avatar.ready`, `avatar.speaking`, `avatar.perform`, `avatar.character`, `avatar.reset`).
