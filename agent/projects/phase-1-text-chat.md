# Phase 1 — Text-Only Streaming Chat & Role Manager (`apps/web` + `apps/server`)

- **Status:** Done
- **Parent:** [phase-1-mvp.md](phase-1-mvp.md)
- **Architecture Reference:** [project_architecture_phase_1_blueprint.md](../references/project_architecture_phase_1_blueprint.md)

## Goal
Deliver a working text-only streaming chat loop connected to an OpenAI-compatible local LLM, with Role Card prompt assembly (`concise` / `balanced` / `unrestricted`), inline message editing, "Regenerate from here", and a SolidJS 2.0 Role Manager drawer.

## Scope & Non-Goals
- **In scope:**
  - Pure prompt-building utilities (`buildRoleSystemPrompt`, `buildLLMMessages`) in `packages/shared/src/prompts.ts`.
  - `OpenAICompatibleLLMProvider` streaming adapter in `apps/server/src/providers/llm.ts` with `AbortSignal` cancellation.
  - `POST /api/conversations/:id/chat` SSE streaming endpoint in `apps/server` (supports both new user messages and regeneration from existing history).
  - Unit & integration tests in `apps/server` and `packages/shared`.
  - SolidJS 2.0 web UI in `apps/web`: conversation sidebar, streaming chat window, inline message editing, "Regenerate from here", Stop generation, and Role Manager drawer.
- **Out of scope:**
  - WebSocket `/ws/session/:conversationId` audio pipeline (Milestone 5).
  - Python inference sidecar VAD/STT/TTS (Milestone 4).
  - Phase 2+ features (tools, calendar, cloud fallback).

## Checklist
- [x] Add `packages/shared/src/prompts.ts` (`buildRoleSystemPrompt`, `buildLLMMessages`) and export from `packages/shared/src/index.ts`.
- [x] Implement `OpenAICompatibleLLMProvider` in `apps/server/src/providers/llm.ts` with SSE parsing and `AbortSignal` support.
- [x] Add `POST /api/conversations/:id/chat` SSE endpoint in `apps/server/src/routes/chat.ts` and wire into `apps/server/src/app.ts`.
- [x] Add tests for prompt builder, `OpenAICompatibleLLMProvider`, and `/api/conversations/:id/chat` (streaming, regeneration, abort, error handling).
- [x] Build SolidJS 2.0 UI in `apps/web` (`api.ts`, `ConversationSidebar.tsx`, `MessageItem.tsx`, `RoleManagerDrawer.tsx`, `App.tsx`) adhering strictly to Solid 2.0 APIs.
- [x] Run `bun run typecheck`, `bun run build`, and `bun test`, and verify UI/API behavior.

## Decisions & Notes
- 2026-11-30: Placed `buildRoleSystemPrompt` and `buildLLMMessages` in `packages/shared/src/prompts.ts` so both the SSE chat route and the upcoming Milestone 5 WebSocket session pipeline share identical Role Card prompt assembly.
- 2026-11-30: Implemented text streaming over HTTP SSE (`POST /api/conversations/:id/chat`) with `AbortSignal` cancellation; omitting `content` in the request body regenerates from the existing conversation history (used after `truncate-after`).
- 2026-11-30: `createApp` accepts an optional `llmProvider?: LLMProvider` dependency (defaulting to `OpenAICompatibleLLMProvider`), enabling deterministic SSE + DB integration tests without a live LLM server.
- 2026-11-30: Auto-titles conversations from the first user message when the conversation still has its default `<RoleName> Chat` or `New Conversation` title.
- 2026-11-30: Next step is Milestone 4 in [phase-1-mvp.md](phase-1-mvp.md) (`phase-1-inference.md`: Python FastAPI sidecar with Silero VAD, Faster-Whisper STT, and OmniVoice TTS).

## Verification
1. `bun run typecheck` — **Passed** (`@assistant/shared`, `@assistant/server`, `@assistant/web` all exited 0).
2. `bun run build` — **Passed** (`tsc --noEmit` on shared/server; `vite build` on `@assistant/web` built 57 modules in 106ms).
3. `bun test` — **Passed** (13 tests, 73 assertions across `apps/server/src/db/api.test.ts` and `apps/server/src/routes/chat.test.ts`).
