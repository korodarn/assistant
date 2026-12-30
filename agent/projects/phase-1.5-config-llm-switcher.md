# Phase 1.5 Track 1D — Config Page, Hardware Stats & Qwen4 / Ollama Switcher

- **Status:** Done
- **Parent:** [phase-1.5-enhanced-poc.md](phase-1.5-enhanced-poc.md)

## Goal
Provide live hardware telemetry (`nvidia-smi` + `/proc/meminfo`), persisted runtime settings, mutually exclusive Qwen4 (`llama-server`) ↔ Ollama model switching with VRAM eviction, `/api/system/*` endpoints (including audio provider hot-swap proxy), and the SolidJS 2.0 Lego-Block `<ConfigModal>` with projected VRAM/RAM bars.

## Scope & Non-Goals
- **In scope (Wave 1):** `apps/server/src/db/settings-repository.ts`, `apps/server/src/system/hardware.ts`, `apps/server/src/system/llm-manager.ts` (+ test), `apps/server/src/routes/system.ts`, `apps/web/src/components/ConfigModal.tsx`, this tracker.
- **In scope (Wave 2 coordinator):** `apps/server/src/config.ts`, `apps/server/src/db/schema.ts`, `apps/server/src/db/client.ts`, `apps/server/src/app.ts`, `apps/server/src/index.ts`, `apps/web/src/lib/api.ts`, `apps/web/src/App.tsx`, `package.json`, `start.sh`, `.env.example`.

## Checklist
- [x] Implement SQLite settings repository (`apps/server/src/db/settings-repository.ts`) with idempotent `CREATE TABLE IF NOT EXISTS settings`.
- [x] Implement hardware telemetry reader (`apps/server/src/system/hardware.ts`) parsing `nvidia-smi` and `/proc/meminfo`.
- [x] Implement `DynamicLLMProvider` and `LlmManager` (`apps/server/src/system/llm-manager.ts`) with Ollama discovery/eviction, GGUF shard scanning, `llama-server` spawn/health/stop lifecycle, and clean `dispose()`.
- [x] Add unit tests in `apps/server/src/system/llm-manager.test.ts` (mocked `fetch`, `spawn`, temp GGUF dirs).
- [x] Implement `/api/system/*` route handler (`apps/server/src/routes/system.ts`).
- [x] Implement SolidJS 2.0 Lego-Block `<ConfigModal>` (`apps/web/src/components/ConfigModal.tsx`) with stacked VRAM/RAM bars and LLM/TTS/STT/Avatar cards.
- [x] Wave 2: Wire `config.ts`, `schema.ts`, `client.ts`, `app.ts`, `index.ts` (signal cleanup), `api.ts`, `App.tsx`, `package.json`, `start.sh`, `.env.example`.

## Decisions & Notes
- `llama-server` and Ollama models are treated as mutually exclusive in VRAM: switching to Qwen4 calls Ollama `keep_alive: 0` eviction first; switching to Ollama/Custom stops managed `llama-server` first.
- `qwen4ModelsDir` scans any downloaded GGUF quants (e.g., existing `UD-IQ4_XS` and future `UD-IQ3_XXS` downloaded via `qwen4/scripts/download-model.sh UD-IQ3_XXS`).
- `settings-repository.ts` accepts `bun:sqlite` `Database` directly and executes idempotent `CREATE TABLE IF NOT EXISTS settings` so Wave 1 stays decoupled from `db/schema.ts` until Wave 2 wiring.
- `ConfigModal.tsx` accepts a typed `api: ConfigModalApi` prop so Wave 1 stays decoupled from Wave 2's `apps/web/src/lib/api.ts` updates; uses split `createEffect(() => props.isOpen, ...)` and `createMemo` over draft selections for live projected VRAM/RAM bar updates.
- `GET /api/system/settings` overlays `llmManager.getActiveConfig()` onto stored SQLite settings so active LLM state is always consistent.
- `POST /api/system/audio/configure` only persists `audio` settings in SQLite after the inference sidecar returns HTTP 2xx.
- In `llm-manager.test.ts`, Bun's `typeof fetch` type includes `.preconnect`; used a test-local `asFetch(...)` cast helper instead of loosening production `fetchImpl` typing.

## Verification
- `bun test apps/server/src/system/llm-manager.test.ts` — exit 0 (`4 pass, 0 fail, 27 expect() calls [16.00ms]`)
- `bun run typecheck` — exit 0 (`@assistant/shared`, `@assistant/server`, `@assistant/web` all clean)
- `bun run typecheck`, `bun test` (`40 pass, 0 fail`, 200 assertions), and `bun run build` all exited `0`.
