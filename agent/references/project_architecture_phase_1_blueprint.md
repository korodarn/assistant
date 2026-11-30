# Local Voice Assistant, Recorder & RP Companion — Architecture & Roadmap

## 1. Project Vision
A self-hosted, local-first, real-time voice and text web application designed to run on a single host machine (**RTX 4090 24GB VRAM + 64GB System RAM**) and be accessed from any platform (Windows, Linux, Mobile) via a web browser.

The application serves two primary use cases controlled via switchable **Role Cards**:
1. **Assistant / Recorder Mode:** Captures spoken notes, holds concise voice conversations, asks useful follow-up questions without taking over the conversation, and (in Phase 2+) manages reminders and calendar entries.
2. **Roleplay (RP) Mode:** Unrestricted conversational voice/text companion inspired by local chat frontends (e.g., Lumiverse/SillyTavern), with editable message history for conversation steering and expressive TTS.

---

## 2. Core Architectural Principles
* **Modular AI Providers:** STT, VAD, LLM, and TTS must each sit behind clean, swappable TypeScript interfaces / Python adapters so models can be upgraded independently as better ones release.
* **Editable Source of Truth:** Every spoken or typed turn (both user and assistant) is persisted to SQLite and rendered in the UI. Users can inline-edit *any* message (their own or the model's) to correct STT mistakes or steer future context.
* **Manual Toggle Over Wake Word:** Audio capture is controlled via an explicit UI **On/Off mic toggle** paired with server-side Voice Activity Detection (VAD) and noise suppression—no always-listening wake word required.
* **Hardware-Aware Memory Split (4090 + 64GB RAM):**
  * **GPU (24GB VRAM):** Reserved primarily for the local LLM (~16–20GB quantized) plus lightweight real-time audio models if headroom permits.
  * **CPU / System RAM (64GB):** Fallback or dedicated host for fast STT (Faster-Whisper), VAD (Silero), and low-latency TTS (OmniVoice) to avoid VRAM thrashing and keep turn latency low.

---

## 3. Tech Stack & Monorepo Structure

### Stack
* **Frontend (`apps/web`):** SolidJS 2.0 + TypeScript + Vite (`@solidjs/vite-plugin` Oxc compiler) + Tailwind CSS.
* **Orchestrator Backend (`apps/server`):** Bun + TypeScript (`bun:sqlite`, Drizzle ORM, native Bun WebSockets, OpenAI-compatible HTTP client for LLMs).
* **Shared Types (`packages/shared`):** Shared TypeScript interfaces for WebSocket events, DB DTOs, Role Cards, and API contracts.
* **ML Inference Sidecar (`services/inference`):** Thin Python 3.11+ FastAPI microservice strictly responsible for running local ML audio models (Silero VAD, Faster-Whisper STT, OmniVoice TTS).
* **Local LLM Server (External Process):** Any OpenAI-compatible local server (`llama.cpp` server, Ollama, or vLLM) running on the host machine and configured via `.env`.

### Recommended Directory Layout
```text
/
├── docs/
│   └── PROJECT_BLUEPRINT.md       # This reference document
├── packages/
│   └── shared/                    # Shared TS types, WS event schemas, prompt builders
├── apps/
│   ├── web/                       # SolidJS 2.0 + TS + Vite frontend
│   └── server/                    # Bun + TS orchestrator, WebSockets, SQLite/Drizzle
└── services/
    └── inference/                 # Python FastAPI sidecar (VAD, STT, TTS adapters)
```

---

## 4. AI Coding Agent Guardrails (CRITICAL)

### SolidJS 2.0 Rules (Do NOT use Solid 1.x patterns)
This project uses **SolidJS 2.0** (stable Nov 2026). Agents must adhere to 2.0 APIs:
1. **No `createResource`:** Async data flows natively through async `createMemo` and reactive graph primitives.
2. **Split `createEffect`:** Use `createEffect(compute, apply)` to cleanly separate reactive dependency tracking (`compute`) from side effects (`apply`). Do not use removed `on()` or `createComputed()`.
3. **No `batch()`, `startTransition()`, or `useTransition()`:** Writes batch automatically on a microtask (use `flush()` only when immediate synchronous flushing is required). Use `isPending` and `latest` directly.
4. **Stores use direct drafts:** `produce()` and `createMutable()` are removed; store setters directly pass a mutable draft.
5. **`Loading` replaces `Suspense`:** Use `<Loading>` for initial async readiness boundaries.
6. **JSX Import Source:** Ensure `tsconfig.json` uses `"jsxImportSource": "@solidjs/web"` and import DOM/JSX types from `@solidjs/web`.
7. **Built-in Agent Diagnostics:** If Solid 2.0 dev mode emits a diagnostic code (e.g., `[STRICT_READ_UNTRACKED]`), consult `node_modules/solid-js/skills/` for the official repair guide before patching.

### Backend & Sidecar Boundaries
* Keep **all** application state, SQLite queries, WebSocket session management, conversation history, and prompt assembly in **Bun (TypeScript)**.
* Keep the **Python FastAPI sidecar** stateless and strictly focused on audio/ML inference endpoints (`/vad`, `/stt`, `/tts`, `/health`).

---

## 5. Phase 1 Scope (MVP — Build This First)

**Goal:** A working, low-latency local voice & text chat loop with editable history, SQLite persistence, and switchable plain-text Role Cards.

### Deliverables
1. **Project Scaffolding & Shared Contracts**
   * Bun workspace monorepo (`apps/web`, `apps/server`, `packages/shared`) + `services/inference` Python project (`uv` or `venv`).
   * Shared TypeScript types for WebSocket frames (audio chunks, VAD status, partial/final transcripts, LLM token streams, TTS audio chunks, control signals).
2. **SQLite Database (Drizzle ORM + `bun:sqlite`)**
   * `roles`: `id`, `name`, `mode` (`'assistant' | 'rp'`), `system_prompt` (plain text), `brevity_level` (`'concise' | 'balanced' | 'unrestricted'`), `voice_id`, `avatar_config_json` (nullable, reserved for Phase 4), `created_at`, `updated_at`.
   * `conversations`: `id`, `role_id`, `title`, `created_at`, `updated_at`.
   * `messages`: `id`, `conversation_id`, `sender` (`'user' | 'assistant' | 'system'`), `content`, `audio_url` (optional saved clip), `is_edited`, `created_at`.
   * Seed 2 default roles on startup: **Concise Assistant** and **Open RP Companion**.
3. **Python Inference Sidecar (`services/inference`)**
   * **VAD Adapter:** Silero VAD to detect speech start/end and filter out non-speech background noise.
   * **STT Adapter:** Faster-Whisper (configurable model size & device `cuda`/`cpu`).
   * **TTS Adapter:** OmniVoice (configurable device/voice reference) with sentence-level synthesis returning streamable audio (WAV/PCM or Opus).
   * Abstract base classes for `STTProvider` and `TTSProvider` so engines can be swapped via config.
4. **Real-Time Audio & Chat Pipeline (`apps/server`)**
   * WebSocket endpoint `/ws/session/:conversationId`.
   * **Input flow:** Browser mic (16kHz PCM/WebAudio Worklet) -> WS -> Bun -> Sidecar VAD/STT -> Final transcript saved to `messages` & broadcast to UI.
   * **LLM flow:** Bun assembles system prompt + active Role rules + full (potentially edited) conversation history -> streams tokens from local OpenAI-compatible LLM -> broadcasts tokens to UI in real time.
   * **Output flow:** Bun buffers LLM tokens into sentences -> dispatches each sentence sequentially to Sidecar TTS -> streams audio chunks back over WS to browser audio queue.
   * **Barge-in / Stop:** Pressing "Stop" or toggling mic interrupt immediately cancels in-flight LLM/TTS generation and clears browser audio playback.
5. **Web UI (`apps/web` — SolidJS 2.0)**
   * **Main Chat Window:** Streaming text display for user and AI turns.
   * **Inline Editing:** Click any user or AI message to edit its text and save to SQLite (with an option to "Regenerate from here" for AI messages).
   * **Voice Controls:** Prominent **Mic On/Off Toggle**, live status indicator (`Idle`, `Listening`, `Transcribing`, `Thinking`, `Speaking`), mute TTS toggle, and text input box for hybrid typing.
   * **Role Manager Drawer:** Switch active role, create/edit plain-text role prompts, choose mode (`assistant` vs `rp`), and assign a TTS voice ID.

### Prompting Guidelines (Built into Role Builder)
* **Assistant Mode (`concise`):** Append system guardrails instructing the model to answer in 1–3 sentences by default, avoid filler/monologuing, and—only when relevant—offer a single brief, actionable follow-up question rather than taking over the conversation.
* **RP Mode (`unrestricted`):** Pass the user's plain-text role card cleanly without brevity clamping; allow non-verbal tags supported by OmniVoice (e.g., `[laughter]`, `[sigh]`) when enabled.

### Explicitly Out of Scope for Phase 1
* Do **not** build calendar UI, reminders, cloud LLM routing, mobile PWA auth/tunneling, ComfyUI integration, or 3D avatars yet. Keep schemas extensible for them, nothing more.

---

## 6. Future Roadmap (Context Only)

* **Phase 2 — Assistant Tools & Cloud Fallback:**
  * Add SQLite tables for `reminders` and `calendar_events` + simple internal Calendar UI view.
  * Implement structured LLM tool-calling so Assistant mode can create, list, and update reminders/events.
  * Add an optional **Cloud Fallback Toggle** (fully disableable) supporting low-cost APIs (e.g., Gemini API Flash/Flash-Lite or OpenRouter) for complex requests.
* **Phase 3 — Remote Mobile & Audio Isolation:**
  * Stripped-down mobile-first PWA view focused on Assistant/Recorder workflows.
  * Secure remote access setup guide (Tailscale or Cloudflare Tunnel—no raw port forwarding).
  * Speaker verification / voice isolation to filter out background TV or other people's voices.
* **Phase 4 — ComfyUI Avatars:**
  * Standardize an `avatar.json` schema attached to `roles.avatar_config_json`.
  * Integrate local ComfyUI API workflow to generate/swap character portraits and expression states per role.
* **Phase 5 — 3D / VTuber Rigs & External Sync:**
  * WebGL/Three.js viewport supporting VRM/Live2D or game-extracted character rigs (e.g., WuWa/AKE web-viewer style) driven by TTS audio lip-sync and mood tags.
  * Two-way external sync with Google Calendar.

---

## 7. Kickoff Checklist for Phase 1 Implementation
When starting work in this repository, proceed in this order:
1. Initialize the Bun workspace (`package.json`), `packages/shared`, `apps/server`, and `apps/web` (via `npm create solid@latest` / Solid 2.0 template).
2. Set up SQLite + Drizzle schema in `apps/server` and verify CRUD endpoints for `roles`, `conversations`, and `messages`.
3. Build the text-only streaming chat UI in `apps/web` with inline message editing and Role switching, connected to the local OpenAI-compatible LLM.
4. Stand up `services/inference` (FastAPI) with Silero VAD, Faster-Whisper STT, and OmniVoice TTS behind modular adapter classes.
5. Wire up the browser WebAudio mic capture (On/Off toggle), WebSocket audio streaming, sentence-chunked TTS playback, and barge-in cancellation.