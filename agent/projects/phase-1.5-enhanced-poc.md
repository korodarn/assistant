# Phase 1.5 — Enhanced Local Avatar, CPU Audio Stack & Resource-Aware Config POC

- **Status:** Done
- **Parent / Related:** [project_architecture_phase_1_blueprint.md](../references/project_architecture_phase_1_blueprint.md), [Local Agent Memory & Model Routing Architecture.md](../references/Local%20Agent%20Memory%20%26%20Model%20Routing%20Architecture.md)

## Goal
Deliver the Phase 1.5 Enhanced POC combining:
1. Fast zero-VRAM CPU audio inference (PocketTTS with true streaming & cloning, Kokoro presets, Parakeet TDT 0.6B v3 int8 ONNX STT) + curated Zhuang Fangyi voice kit.
2. Torso-up 3D avatar (`gacha-models` `?mode=avatar` iframe embed + `postMessage` bridge) with live WebAudio `AnalyserNode` lip-sync and LLM-driven expression/gesture cues.
3. Lego-Block Resource & Model Config page with live `nvidia-smi` / `/proc/meminfo` bars, mutually exclusive Qwen4 (`llama-server`) ↔ Ollama model switching, and runtime audio provider hot-swap.

## Sub-Trackers (Parallel Waves)
| Track | Tracker | Scope | Status |
| :--- | :--- | :--- | :--- |
| 1A | [phase-1.5-audio-voices.md](phase-1.5-audio-voices.md) | `services/inference` (PocketTTS, Kokoro, Parakeet, hot-swap) + Zhuang Fangyi voice kit | Done |
| 1B | [phase-1.5-gacha-avatar-bridge.md](phase-1.5-gacha-avatar-bridge.md) | `gacha-models` (`postMessage` bridge, native phoneme lip-sync, `wink` fallback, port env) | Done |
| 1C | [phase-1.5-avatar-pipeline.md](phase-1.5-avatar-pipeline.md) | `AvatarCueParser`, `AudioPlaybackQueue` `AnalyserNode`, `<AvatarPanel>`, WS/SSE cue wiring, Zhuang Fangyi role seed | Done |
| 1D | [phase-1.5-config-llm-switcher.md](phase-1.5-config-llm-switcher.md) | SQLite `settings`, hardware stats, Ollama/Qwen4 `LlmManager`, `/api/system/*`, `<ConfigModal>`, `start.sh` | Done |

## Acceptance Checklist
- [x] Shared contracts frozen in `packages/shared/src/` (`roles.ts`, `ws-events.ts`, `prompts.ts`, `providers.ts`, `system.ts`, `budget.ts`).
- [x] Track 1A complete (`services/inference` unit tests pass; Zhuang Fangyi voice kit mastered).
- [x] Track 1B complete (`gacha-models` typecheck + test pass + `CHANGELOG.md` updated).
- [x] Track 1C complete (`AvatarCueParser`, `AudioPlaybackQueue`, `<AvatarPanel>`, WS/SSE cue wiring, Zhuang Fangyi role seed).
- [x] Track 1D complete (`LlmManager`, `settings`, `/api/system/*`, `<ConfigModal>`, `start.sh` / `package.json`).
- [x] Python ML extra synced (`uv sync --extra ml`) and PocketTTS / Kokoro live smoke test passed.
- [x] Full verification suite passed (`bun run typecheck`, `bun test`, `bun run build`, `services/inference` unittest, `gacha-models` typecheck/test).

## Decisions & Notes
- 2026-12-29: Avatar uses `<iframe>` embed (`?mode=avatar` on port `5174`) + `postMessage` bridge for POC simplicity and easy VRAM reclaim.
- 2026-12-29: PocketTTS, Kokoro, and Parakeet are integrated directly into `services/inference` (not proxied through Voicebox) to enable true 80 ms frame streaming + instant barge-in cancellation and single-sidecar architecture.
- 2026-12-29: Qwen4 currently uses `UD-IQ4_XS`; `LlmManager` auto-discovers any GGUF quants under `~/Models/Qwen4-35B-A3B-GGUF` (including `UD-IQ3_XXS` once downloaded via `qwen4/scripts/download-model.sh UD-IQ3_XXS`).

## Verification
- `cd /home/korodarn/Projects/assistant && bun run typecheck` — passed (`@assistant/shared`, `@assistant/server`, `@assistant/web`).
- `cd /home/korodarn/Projects/assistant && bun test` — `40 pass, 0 fail` (200 assertions across 5 files).
- `cd /home/korodarn/Projects/assistant && bun run build` — passed (`vite build` 143 ms).
- `cd /home/korodarn/Projects/gacha-models && npm run typecheck && npm test` — `16 pass, 0 fail`.
- `uv sync --project services/inference --extra ml` — exit 0 (installed `pocket-tts==4.0.1`, `kokoro==0.9.4`, `misaki==0.9.4`, `en-core-web-sm==3.8.0`, `onnx-asr==0.13.0`).
- `cd services/inference && uv run --no-sync python -m unittest discover -s tests -v` — `Ran 24 tests in 0.436s — OK`.
- Offline smoke test (`HF_HUB_OFFLINE=1`): PocketTTS (`zhuang_fangyi/honorary_medal.wav`) streamed 8 chunks / 72,960 bytes @ 24 kHz (`cloning=True`, cold load + first voice cache `5.03s`, remaining 7 chunks `0.39s`); Kokoro (`af_heart`) synthesized 43,698 bytes @ 24 kHz (`4.00s` cold); `onnx_asr==0.13.0` imported cleanly.

## Next Steps
- Run `./start.sh` in `/home/korodarn/Projects/assistant` to test the full live loop (chat UI + inference sidecar + `gacha-models` avatar on `:5174` + Ollama/Qwen4 switching).
- Optionally run `./scripts/download-model.sh UD-IQ3_XXS` in `/home/korodarn/Projects/qwen4` to compare `UD-IQ3_XXS` (~17.2 GB trunk) against `UD-IQ4_XS` (~20.5 GB VRAM) in the Config modal.
- First Parakeet STT call will auto-download `istupakov/parakeet-tdt-0.6b-v3-onnx` (~670 MB) when online.
- Update local `.env` if you want `STT_PROVIDER=parakeet` / `TTS_PROVIDER=pocket-tts` as startup defaults (matching `.env.example`), or switch live via the Config modal.
