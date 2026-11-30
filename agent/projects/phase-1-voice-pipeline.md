# Phase 1 — Real-Time Voice Pipeline & Barge-In (Milestone 5)

- **Status:** Done
- **Parent / Related:** [phase-1-mvp.md](phase-1-mvp.md), [project_architecture_phase_1_blueprint.md](../references/project_architecture_phase_1_blueprint.md)

## Goal
Wire up end-to-end real-time voice interaction: browser 16kHz PCM WebAudio Worklet mic capture, `/ws/session/:conversationId` WebSocket pipeline in `apps/server` (VAD -> STT -> LLM -> sentence-chunked TTS), browser audio playback queue, and immediate barge-in / Stop cancellation across LLM, TTS, and client playback.

## Scope & Non-Goals
- **In scope:**
  - `apps/server`: `InferenceProvider` interface + `HttpInferenceProvider` (`/vad`, `/stt`, `/tts`), sentence-chunking buffer for LLM token streams, Bun WebSocket handler for `/ws/session/:conversationId`, barge-in/Stop `AbortController` cancellation.
  - `apps/web`: `public/pcm-capture-processor.js` AudioWorklet (resamples to 16kHz mono s16le PCM), WebSocket voice session client, sequential WebAudio playback queue, Mic On/Off toggle, Mute TTS toggle, live pipeline status badge (`idle` / `listening` / `transcribing` / `thinking` / `speaking`), and Stop/barge-in button.
  - Tests: Bun unit/integration tests for sentence chunker, `HttpInferenceProvider`, and `/ws/session/:conversationId` (with mock `InferenceProvider` & `LLMProvider`).
- **Out of scope:**
  - Wake-word detection, speaker diarization/isolation (Phase 3), saved audio file persistence (`audio_url`), or Phase 2+ tools.

## Checklist
- [x] Update `packages/shared/src/ws-events.ts` if needed (optional `ttsEnabled` / `tts.config` support, keeping existing event shapes backward-compatible).
- [x] Add `apps/server/src/providers/inference.ts` (`InferenceProvider` interface + `HttpInferenceProvider`).
- [x] Add `apps/server/src/pipeline/sentence-buffer.ts` for low-latency sentence chunking of LLM tokens.
- [x] Add `apps/server/src/routes/ws.ts` handling `/ws/session/:conversationId` (audio buffering, VAD segmentation, STT, LLM streaming, sequential sentence-chunked TTS, and barge-in cancellation).
- [x] Wire WebSocket upgrade & `websocket` handlers into `apps/server/src/app.ts` and `apps/server/src/index.ts`.
- [x] Add `apps/web/public/pcm-capture-processor.js` AudioWorkletProcessor (16kHz mono s16le PCM).
- [x] Add `apps/web/src/lib/audio-player.ts` (queued WAV/PCM playback with immediate `.stop()` / clear on barge-in).
- [x] Add `apps/web/src/lib/voice-session.ts` (WebSocket client + mic capture lifecycle).
- [x] Integrate Mic On/Off toggle, Mute TTS toggle, live status indicator, and Stop/barge-in into `apps/web/src/App.tsx`.
- [x] Add tests in `apps/server/src/routes/ws.test.ts` and run `bun test`, `bun run typecheck`, and `bun run build`.

## Decisions & Notes
- 2026-11-30: Placed `pcm-capture-processor.js` in `apps/web/public/` with built-in linear resampling to 16kHz mono s16le PCM so it loads cleanly in `AudioWorkletGlobalScope` across both Vite dev and production builds regardless of hardware sample rate.
- 2026-11-30: Added `InferenceProvider` interface + `HttpInferenceProvider` in `apps/server/src/providers/inference.ts` so WebSocket pipeline tests can inject mock inference providers without requiring the Python sidecar.
- 2026-11-30: Added optional `id` to `CreateMessageInput` so streamed WebSocket `llm.token`, `tts.audio`, and `llm.done` events share the exact persisted SQLite message ID.
- 2026-11-30: `App.tsx` prefers the active WebSocket session for hybrid text+TTS replies when connected and falls back to SSE `streamChat` if the WebSocket is unavailable.

## Verification
- `bun test` — 19 pass, 0 fail (89 expect() calls across `api.test.ts`, `chat.test.ts`, and `ws.test.ts`).
- `bun run typecheck` — passed across `@assistant/shared`, `@assistant/server`, and `@assistant/web`.
- `bun run build` — passed across `@assistant/shared`, `@assistant/server`, and `@assistant/web` (`vite build` produced `dist/`).
