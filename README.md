# Local Voice Assistant, Recorder & RP Companion

A self-hosted, local-first, real-time voice and text web application designed to run on a single host machine (RTX 4090 24GB VRAM + 64GB RAM) and be accessed from any browser.

## Directory Map

```text
.
├── agent/                  # Engineering persona, architecture blueprint, and phase trackers
├── apps/
│   ├── server/             # Bun + TypeScript orchestrator, HTTP/WS server, SQLite/Drizzle
│   └── web/                # SolidJS 2.0 + Vite + Tailwind CSS browser UI
├── packages/
│   └── shared/             # Shared TypeScript contracts (WS events, Role Cards, DTOs)
└── services/
    └── inference/          # Stateless Python FastAPI sidecar (VAD, STT, TTS) via uv
```

## Quickstart

### 1. JavaScript / TypeScript Workspaces (Bun)

```bash
cp .env.example .env
bun install
bun run typecheck
```

Run the server and web UI in separate terminals:

```bash
bun run dev:server
bun run dev:web
```

### 2. Python Inference Sidecar (`services/inference`)

```bash
cd services/inference
uv sync
uv run uvicorn app.main:app --reload --port 8001
```

## Documentation

- [AGENTS.md](AGENTS.md) — Repository rules, SolidJS 2.0 guardrails, and project tracking workflow
- [Architecture Blueprint](agent/references/project_architecture_phase_1_blueprint.md) — Master architecture, hardware targets, and Phase 1–5 roadmap
- [Project Trackers](agent/projects/README.md) — Active phase checklists and tangent docs
