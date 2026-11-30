# Phase 1 — MVP Voice & Text Assistant / RP Companion

- **Status:** In Progress (Milestone 2 Done — Milestone 3 Ready)
- **Architecture Reference:** [project_architecture_phase_1_blueprint.md](../references/project_architecture_phase_1_blueprint.md)

## Goal
Deliver a working, low-latency local voice and text chat loop with SQLite persistence, inline message editing, switchable plain-text Role Cards (`assistant` vs `rp`), and modular VAD/STT/LLM/TTS adapters.

## Milestones (Aligned with Blueprint Kickoff Checklist)
1. **Scaffolding & Shared Contracts** — [phase-1-scaffolding.md](phase-1-scaffolding.md)
   - [x] Bun monorepo (`packages/shared`, `apps/server`, `apps/web`) + Python FastAPI sidecar (`services/inference`) + root config.
2. **SQLite Database & CRUD API (`apps/server`)** — [phase-1-database.md](phase-1-database.md)
   - [x] Drizzle schema (`roles`, `conversations`, `messages`) on `bun:sqlite`.
   - [x] Startup seed for default roles (`Concise Assistant`, `Open RP Companion`).
   - [x] REST CRUD endpoints + message editing & delete/truncate-after-message support.
3. **Text-Only Streaming Chat & Role Manager (`apps/web` + `apps/server`)** *(create `phase-1-text-chat.md` when starting)*
   - [ ] OpenAI-compatible LLM streaming adapter in `apps/server`.
   - [ ] Role prompt builder (`concise` guardrails vs `unrestricted` RP mode).
   - [ ] SolidJS 2.0 chat UI with inline editing, "Regenerate from here", and Role Manager drawer.
4. **Python ML Inference Sidecar (`services/inference`)** *(create `phase-1-inference.md` when starting)*
   - [ ] Silero VAD adapter (`/vad`).
   - [ ] Faster-Whisper STT adapter (`/stt`).
   - [ ] OmniVoice TTS adapter (`/tts`) with sentence-level streaming output.
5. **Real-Time Voice Pipeline & Barge-In (`apps/web` + `apps/server`)** *(create `phase-1-voice-pipeline.md` when starting)*
   - [ ] Browser 16kHz PCM WebAudio Worklet + Mic On/Off toggle.
   - [ ] WebSocket `/ws/session/:conversationId` audio ingestion -> VAD/STT -> LLM -> sentence-chunked TTS -> browser audio queue.
   - [ ] Barge-in / Stop cancellation across LLM, TTS, and client audio playback.

## Explicitly Out of Scope for Phase 1
- Calendar UI, reminders, or LLM tool calling (Phase 2).
- Cloud LLM fallback routing (Phase 2).
- Mobile PWA auth / remote tunneling / speaker isolation (Phase 3).
- ComfyUI avatars (Phase 4) or 3D/VTuber rigs (Phase 5).

## Tangents & Side Tasks
*(Link any `tangent-*.md` or `spike-*.md` files discovered during Phase 1 here.)*
