# Phase 1.5 Track 1B — `gacha-models` Avatar Embed Bridge & Face Rig Polish

- **Status:** Done
- **Parent:** [phase-1.5-enhanced-poc.md](phase-1.5-enhanced-poc.md)

## Goal
Expose a clean loopback `postMessage` bridge on `gacha-models` when running in `?mode=avatar`, allow configuring the Vite dev port via `PORT` env (default `5173`), polish Zhuang Fangyi's `EndfieldFaceRig` native vowel phoneme ctrls and `wink` fallback, and add unit tests + `CHANGELOG.md` entry.

## Scope & Non-Goals
- **In scope:** `/home/korodarn/Projects/gacha-models/**`, this tracker.
- **Out of scope:** `/home/korodarn/Projects/assistant/apps/*`, `/home/korodarn/Projects/assistant/packages/*`, `/home/korodarn/Projects/assistant/services/*`.

## Checklist
- [x] Prioritize native `mouth_{a,i,u,e,o}_normal_ctrl` phoneme ctrls in `src/viewer/endfieldFaceRig.ts`.
- [x] Add single-eye `wink` fallback (`eye_thinkcloseeyes_a_R_ctrl` / `eye_thinkcloseeyes_a_L_ctrl`) when `winka` is absent in `src/viewer/endfieldFaceRig.ts`.
- [x] Add `avatarMode` loopback `window.addEventListener("message", ...)` handler (`avatar.speaking`, `avatar.perform`, `avatar.character`, `avatar.reset`) and `avatar.ready` parent postMessage in `src/App.tsx`.
- [x] Make dev server port configurable via `Number(process.env.PORT) || 5173` in `vite.config.ts`.
- [x] Add unit test verifying Zhuang Fangyi `EndfieldFaceRig` resolves `"あ"` -> `mouth_a_normal_ctrl` and synthesizes `"ウィンク"` from `eye_thinkcloseeyes_a_R_ctrl`.
- [x] Run `npm run typecheck && npm test` in `gacha-models`.
- [x] Update `gacha-models/CHANGELOG.md` under `## [Unreleased]`.

## Decisions & Notes
- Keep `window.parent.postMessage({ type: "avatar.ready", characterId }, "*")` compatible across loopback dev ports (`5173` -> `5174`).
- Added `avatarModeRef` in `src/App.tsx` so `loadCharacterEntry` always checks current avatar mode without stale closure capture.
- Stored `_ctrlNames` in parallel with `_ctrls` and exposed `getVirtualMorphCtrlNames(morphName: string)` on `EndfieldFaceRig` for exact unit-test assertions.
- Updated `@babylonjs/core/Maths/math.vector` import in `src/viewer/endfieldFaceRig.ts` to `@babylonjs/core/Maths/math.vector.js` so `node --test scripts/test-catalog.ts` resolves cleanly under Node ESM.

## Verification
- `cd /home/korodarn/Projects/gacha-models && npm run typecheck && npm test`: exited `0` (`tsc --noEmit && tsc -p packages/mcp-server/tsconfig.json --noEmit` clean; `16 pass, 0 fail`, `135.39ms`).
  - `EndfieldFaceRig prioritizes native vowel phoneme ctrls and wink fallback on Zhuang Fangyi` passed (`3.34ms`).
