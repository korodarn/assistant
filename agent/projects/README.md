# Project Trackers (`agent/projects/`)

This folder tracks active phases, implementation milestones, spikes, and exploratory tangents. Every coding session should check the relevant tracker before starting and update it before finishing.

## Active & Planned Trackers

| File | Status | Scope |
| :--- | :--- | :--- |
| [phase-1-mvp.md](phase-1-mvp.md) | Done | Master Phase 1 MVP roadmap & milestone checklist |
| [phase-1-scaffolding.md](phase-1-scaffolding.md) | Done | Repo root setup (`.gitignore`, `.env.example`, Bun workspace) and package/service skeletons |
| [phase-1-database.md](phase-1-database.md) | Done | SQLite/Drizzle schema, default role seeding, and REST CRUD API (`apps/server`) |
| [phase-1-text-chat.md](phase-1-text-chat.md) | Done | OpenAI-compatible LLM streaming, role prompt builder, and SolidJS 2.0 chat UI |
| [phase-1-inference.md](phase-1-inference.md) | Done | Python FastAPI sidecar: Silero VAD, Faster-Whisper STT, and OmniVoice TTS adapters |
| [phase-1-voice-pipeline.md](phase-1-voice-pipeline.md) | Done | Real-time WebAudio mic capture, `/ws/session/:id` VAD/STT/LLM/TTS pipeline, and barge-in |

---

## Naming Conventions
- `phase-<N>-<topic>.md` — Core roadmap deliverables for Phase N.
- `tangent-<topic>.md` — Side tasks, refactors, or detours discovered while building.
- `spike-<topic>.md` — Short research/prototyping experiments (include findings & decision).

## Minimal Template for New Trackers
```markdown
# <Title>

- **Status:** Planned | In Progress | Blocked | Done
- **Parent / Related:** link to blueprint or phase doc

## Goal
One-paragraph summary of what "done" looks like.

## Scope & Non-Goals
- **In scope:** ...
- **Out of scope:** ...

## Checklist
- [ ] Concrete, verifiable task

## Decisions & Notes
- YYYY-MM-DD: Decision and rationale.

## Verification
Commands run and observed results.
```
