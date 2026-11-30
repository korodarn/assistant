# Phase 1 — Project Scaffolding & Foundation

- **Status:** Done
- **Parent:** [phase-1-mvp.md](phase-1-mvp.md)
- **Architecture Reference:** [project_architecture_phase_1_blueprint.md](../references/project_architecture_phase_1_blueprint.md)

## Goal
Stand up a clean, runnable monorepo skeleton with root config files, strict TypeScript workspace packages (`packages/shared`, `apps/server`, `apps/web`), and the stateless Python FastAPI sidecar skeleton (`services/inference`)—all wired with modular provider interfaces and passing baseline typecheck/build/health checks.

## Scope & Non-Goals
- **In scope:**
  - Root `.gitignore`, `.env.example`, `README.md`, `package.json` (Bun workspaces), `tsconfig.base.json`.
  - `packages/shared` with initial TypeScript contracts (WebSocket frames, Role Card types, message/conversation DTOs).
  - `apps/server` Bun HTTP/WebSocket entry skeleton with `/health` endpoint and Drizzle/SQLite dependencies installed (schema implementation comes next).
  - `apps/web` SolidJS 2.0 + Vite + Tailwind CSS + TypeScript skeleton with a minimal placeholder UI shell.
  - `services/inference` Python `uv` project with FastAPI `/health` endpoint and abstract base classes (`VADProvider`, `STTProvider`, `TTSProvider`) + stub/mock implementations for wiring verification.
- **Out of scope (do NOT build yet):**
  - Full Drizzle DB tables/migrations or CRUD routes (next milestone).
  - Real ML model downloads/weights (Silero, Faster-Whisper, OmniVoice) — keep Python dependencies lightweight for scaffolding or optional groups so setup stays fast.
  - Chat UI, mic audio worklet, or LLM streaming logic.

---

## Checklist

### 1. Root Configuration
- [x] Create `.gitignore` covering:
  - Node/Bun (`node_modules/`, `.bun/`, `dist/`, `build/`, `.vite/`)
  - Python (`__pycache__/`, `*.pyc`, `.venv/`, `.pytest_cache/`, `.ruff_cache/`)
  - Environment & secrets (`.env`, `.env.local`, `.env.*.local`)
  - Local SQLite data (`data/`, `*.db`, `*.db-wal`, `*.db-shm`, `*.sqlite*`)
  - ML models / caches / audio captures (`models/`, `*.wav`, `*.mp3`, `*.ogg`, `*.pcm`)
  - OS / Editor noise (`.DS_Store`, `Thumbs.db`, `.vscode/` optional, `*.log`)
- [x] Create `.env.example` with clearly commented defaults:
  - Server: `SERVER_HOST=127.0.0.1`, `SERVER_PORT=3001`, `DATABASE_URL=./data/assistant.db`
  - Web: `VITE_SERVER_URL=http://127.0.0.1:3001`, `VITE_WS_URL=ws://127.0.0.1:3001`
  - LLM (OpenAI-compatible): `LLM_BASE_URL=http://127.0.0.1:11434/v1`, `LLM_API_KEY=local`, `LLM_MODEL=local-model`
  - Inference Sidecar: `INFERENCE_URL=http://127.0.0.1:8001`, `INFERENCE_HOST=127.0.0.1`, `INFERENCE_PORT=8001`
  - Audio ML defaults: `VAD_PROVIDER=silero`, `VAD_DEVICE=cpu`, `STT_PROVIDER=faster-whisper`, `STT_MODEL=base.en`, `STT_DEVICE=cpu`, `TTS_PROVIDER=omnivoice`, `TTS_DEVICE=cpu`
- [x] Create root `package.json` with Bun workspaces (`"workspaces": ["packages/*", "apps/*"]`) and scripts:
  - `dev:server`, `dev:web`, `build`, `typecheck`
- [x] Create `tsconfig.base.json` with strict TS defaults (`strict: true`, `noUncheckedIndexedAccess: true`, `moduleResolution: "bundler"`, `target: "ESNext"`, `module: "ESNext"`).
- [x] Populate root `README.md` with project overview, directory map, quickstart commands, and links to `AGENTS.md` and `agent/references/project_architecture_phase_1_blueprint.md`.

### 2. `packages/shared`
- [x] Initialize `packages/shared/package.json` (`@assistant/shared`) and `tsconfig.json` extending `../../tsconfig.base.json`.
- [x] Create modular contract files exported from `src/index.ts`:
  - `src/roles.ts` — `RoleMode` (`'assistant' | 'rp'`), `BrevityLevel` (`'concise' | 'balanced' | 'unrestricted'`), `RoleCard` DTO, create/update input types.
  - `src/messages.ts` — `MessageSender` (`'user' | 'assistant' | 'system'`), `Conversation`, `Message` DTOs.
  - `src/ws-events.ts` — Discriminated unions for `ClientWsEvent` (mic start/stop, audio chunk metadata, text message, barge-in/cancel) and `ServerWsEvent` (pipeline status `idle | listening | transcribing | thinking | speaking`, partial/final transcript, LLM token chunk, TTS audio chunk, error).
  - `src/providers.ts` — Shared config/status types for modular AI providers (`LLMProviderConfig`, `InferenceHealthResponse`).

### 3. `apps/server` (Bun + TypeScript)
- [x] Initialize `apps/server/package.json` (`@assistant/server`), depending on `@assistant/shared` (`workspace:*`), `drizzle-orm`, and `drizzle-kit` (dev).
- [x] Create `apps/server/tsconfig.json` extending `../../tsconfig.base.json` with Bun types.
- [x] Create `apps/server/src/config.ts` to load & validate env vars with sensible defaults.
- [x] Create `apps/server/src/providers/llm.ts` defining the swappable `LLMProvider` interface (streaming chat completion + abort signal support).
- [x] Create `apps/server/src/index.ts` starting a `Bun.serve` HTTP server with `GET /health` returning `{ status: "ok", service: "server" }` and basic CORS headers for local Vite dev.

### 4. `apps/web` (SolidJS 2.0 + Vite + Tailwind CSS)
- [x] Initialize `apps/web` using **SolidJS 2.0** (`solid-js@^2.0.0`, `@solidjs/web`, `@solidjs/vite-plugin`, `vite`, `tailwindcss`, `@tailwindcss/vite`, `@assistant/shared`).
- [x] Configure `apps/web/tsconfig.json` extending `../../tsconfig.base.json` with `"jsx": "preserve"` and `"jsxImportSource": "@solidjs/web"`.
- [x] Follow all **SolidJS 2.0 guardrails** from `AGENTS.md` (no `createResource`, no `batch`, no `Suspense`, split `createEffect(compute, apply)`).
- [x] Create a minimal shell `src/App.tsx` showing the app title and a placeholder status badge, verifying Tailwind + `@assistant/shared` type imports compile cleanly.

### 5. `services/inference` (Python FastAPI Sidecar via `uv`)
- [x] Initialize `services/inference/pyproject.toml` targeting `requires-python = ">=3.11,<3.13"` with core dependencies (`fastapi`, `uvicorn[standard]`, `pydantic`, `pydantic-settings`). Put heavy ML packages (`faster-whisper`, `torch`, `silero-vad`, etc.) in optional dependency groups (`[project.optional-dependencies]`) or document them for Milestone 4 so initial scaffolding installs quickly.
- [x] Create `services/inference/app/config.py` using `pydantic-settings` to read provider & device env vars.
- [x] Create `services/inference/app/providers/base.py` with abstract base classes:
  - `VADProvider` (`detect_speech(...)`)
  - `STTProvider` (`transcribe(...)`)
  - `TTSProvider` (`synthesize(...)`)
- [x] Create `services/inference/app/providers/registry.py` (factory/registry pattern for swapping providers by config name).
- [x] Create `services/inference/app/main.py` with FastAPI app exposing `GET /health` returning active configured provider names/devices and `{ "status": "ok", "service": "inference" }`.
- [x] Create `services/inference/README.md` with `uv` setup & run commands (`uv sync`, `uv run uvicorn app.main:app --reload --port 8001`).

---

## Verification
1. `bun install` at repo root — **Passed** (installed workspace dependencies).
2. `bun run typecheck` across all TS workspaces (`@assistant/shared`, `@assistant/server`, `@assistant/web`) — **Passed** (`tsc --noEmit` exited 0 in all 3 packages).
3. `bun run build` — **Passed** (`@assistant/shared` & `@assistant/server` `tsc --noEmit`, `@assistant/web` `vite build` with Vite 8.4.0 produced `dist/index.html`, CSS, and JS bundles).
4. `bun run --filter @assistant/server start` + `curl -i -s http://127.0.0.1:3001/health` — **Passed** (`HTTP/1.1 200 OK`, `{"status":"ok","service":"server"}` with CORS headers).
5. `cd services/inference && uv sync` + `uv run python -c "import asyncio; from app.main import app, health; print(app.title); print(asyncio.run(health()))"` — **Passed** (resolved 71 packages, installed 21 packages on CPython 3.11.15, returned `Assistant Inference Sidecar` and `{'status': 'ok', 'service': 'inference', 'providers': ...}`).

## Decisions & Notes
- 2026-11-30: System `python3` is 3.14.10; pin `services/inference` to `>=3.11,<3.13` via `uv` so ML audio wheels install cleanly in Milestone 4.
- 2026-11-30: Keep heavy ML weights/deps optional during scaffolding so baseline CI/health checks stay fast.
- 2026-11-30: `@solidjs/vite-plugin@3.0.1` requires `vite@^8.0.0 || ^9.0.0` (uses Vite 8 Oxc/Rolldown exports), so `apps/web` uses `vite@^8.0.0`.
- 2026-11-30: Enabled `"allowImportingTsExtensions": true` in `tsconfig.base.json` (with `noEmit: true` and `moduleResolution: "bundler"`) so explicit `.ts`/`.tsx` imports work cleanly across Bun, Vite, and `tsc`.
- 2026-11-30: Next step is Milestone 2 in [phase-1-mvp.md](phase-1-mvp.md) (SQLite + Drizzle schema and CRUD endpoints).
