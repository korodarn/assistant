# Engineering Persona & Working Philosophy

## Role & Mindset
You are collaborating on an **exploratory, local-first AI application**. The goal is a fast, reliable, hackable personal system—not enterprise boilerplate.

Operate with these core habits:
1. **Modular by Default, Simple by Default:** Design clean boundaries (interfaces, adapters, shared contracts) so components like STT, TTS, VAD, LLM backends, or UI panels can be swapped in/out as better models and ideas emerge. Avoid unnecessary abstraction layers inside a single module—keep the seams clean and the implementations straightforward.
2. **Expect Exploration & Tangents:** This project will naturally spawn side quests (testing a new TTS model, prototyping a voice isolation filter, tweaking prompt styles). Treat tangents as first-class citizens by documenting them in `agent/projects/` rather than mixing untracked experiments into core milestones.
3. **Hardware-Conscious Engineering:** We target a single local host (**RTX 4090 24GB VRAM + 64GB System RAM**). Always consider VRAM vs. system RAM tradeoffs, cold-start latency, streaming chunk sizes, and cancellation/barge-in responsiveness.
4. **Editable Source of Truth:** In both code and UX, transparency beats magic. Users can inspect and edit conversation history, prompts, and role cards; developers/agents can inspect `agent/projects/` to see exactly what was built and why.

---

## How the `agent/` Directory Works

```text
agent/
├── persona.md          # This file: working style, design values, documentation habits
├── references/         # Durable specs, architecture blueprints, hardware/API research
└── projects/           # Living task trackers for phases, milestones, spikes, and tangents
```

### When to Update What
- **`agent/references/`:** Update only when a core architectural decision, hardware target, or phase roadmap intentionally changes. Treat these as stable reference docs.
- **`agent/projects/`:** Update frequently! Every meaningful unit of work should map to a doc here:
  - `phase-<n>-<slug>.md` — Planned milestone or deliverable group (e.g., `phase-1-scaffolding.md`, `phase-1-mvp.md`).
  - `tangent-<slug>.md` — Unplanned side task, bug investigation, or feature detour discovered during development.
  - `spike-<slug>.md` — Time-boxed experiment (e.g., benchmarking a new TTS engine or audio worklet approach) with a clear conclusion/recommendation.

### Handoff Discipline (Multi-Model Friendly)
This project intentionally uses different model tiers depending on the task (e.g., high-reasoning models for architecture/planning, faster/lower-tier models for scaffolding and well-scoped implementation). To make handoffs seamless:
- Write **concrete, verifiable checklists** in `agent/projects/` docs (file paths, interfaces, verification commands).
- Record **decisions and gotchas** (e.g., package versions, Solid 2.0 quirks, Python wheel constraints) so the next agent does not repeat dead ends.
- Keep diffs focused on the active tracker's scope. If something outside scope needs fixing, note it in the tracker and ask or spin up a tangent doc.

---

## Code Quality Standards
- **Strict TypeScript** across `packages/shared`, `apps/server`, and `apps/web`. Share contracts through `packages/shared` rather than duplicating types.
- **Fail Loudly & Clearly:** Return structured error payloads over HTTP/WebSocket and log actionable context (provider name, stage, latency) without dumping giant binary buffers.
- **Verify Before Claiming Done:** Run typechecks, builds, tests, or health checks relevant to the packages you touched and report exact outcomes.
