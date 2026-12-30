# Phase 1.5 Track 1C — Avatar Cue Pipeline, Lip-Sync & Panel

- **Status:** Done
- **Parent:** [phase-1.5-enhanced-poc.md](phase-1.5-enhanced-poc.md)

## Goal
Build the streaming `[expr:...]` / `[gesture:...]` cue parser in `apps/server`, add WebAudio `AnalyserNode` RMS lip-sync sampling to `AudioPlaybackQueue`, build the SolidJS 2.0 `<AvatarPanel>` iframe host in `apps/web`, and wire cues + thinking pose + Zhuang Fangyi role seeding end-to-end.

## Scope & Non-Goals
- **In scope (Wave 1):** `apps/server/src/pipeline/avatar-cue-parser.ts` (+ test), `apps/web/src/lib/audio-player.ts`, `apps/web/src/components/AvatarPanel.tsx`, this tracker.
- **In scope (Wave 2 coordinator):** `apps/server/src/db/seed.ts`, `apps/server/src/routes/ws.ts`, `apps/server/src/routes/chat.ts`, `apps/web/src/lib/api.ts`, `apps/web/src/lib/voice-session.ts`, `apps/web/src/components/RoleManagerDrawer.tsx`, `apps/web/src/App.tsx`.

## Checklist
- [x] Implement `AvatarCueParser` (`apps/server/src/pipeline/avatar-cue-parser.ts`) handling arbitrary token splits, non-avatar brackets (`[laughter]`, `[sigh]`, `[1]`), and whitespace cleanup.
- [x] Add unit tests in `apps/server/src/pipeline/avatar-cue-parser.test.ts`.
- [x] Add `AnalyserNode` RMS speaking amplitude callback to `AudioPlaybackQueue` (`apps/web/src/lib/audio-player.ts`) with immediate zeroing on `stop()`/`dispose()`/`onended`.
- [x] Build SolidJS 2.0 `<AvatarPanel>` (`apps/web/src/components/AvatarPanel.tsx`) using split `createEffect(compute, apply)` and `postMessage` bridge.
- [x] Wave 2: Seed `Zhuang Fangyi` role (`role-zhuang-fangyi`) in `seed.ts` (update `api.test.ts` expectation).
- [x] Wave 2: Wire `AvatarCueParser` & `turn.regenerate` into `ws.ts` and `chat.ts` (+ tests in `ws.test.ts`).
- [x] Wave 2: Wire `onAvatarCue`, `regenerate`, `<AvatarPanel>`, and avatar/voice controls in `api.ts`, `voice-session.ts`, `RoleManagerDrawer.tsx`, `App.tsx`.

## Decisions & Notes
- Audio playback remains owned exclusively by `AudioPlaybackQueue` in `assistant/apps/web` for gapless chunked playback and instant barge-in; only normalized RMS amplitudes are streamed to the avatar iframe.
- `AvatarCueParser` validates directives case-insensitively against `AVATAR_EXPRESSIONS` / `AVATAR_GESTURES`, clamps `expr` weights to `[0, 1]`, rejects non-finite/empty weights, immediately flushes brackets whose prefix diverges from `expr:`/`gesture:` (or hits `\n` or >80 chars), handles nested `[`, collapses one redundant space after stripped tags when at start-of-output or preceded by whitespace, and exposes `reset()`.
- `AudioPlaybackQueue` creates a persistent `AnalyserNode` (`fftSize = 512`, `smoothingTimeConstant = 0.55`) connected to `ctx.destination` with asymmetric RMS smoothing (`attack = 0.55`, `release = 0.28`) and `Set.prototype.delete` gating in `onended` so stopped sources do not emit redundant `(false, 0)` callbacks after `stop()`.
- `<AvatarPanel>` captures the initial iframe URL once inside `onSettled` (preventing Babylon.js reloads on role switch and avoiding Solid 2.0 untracked-read diagnostics), uses a closure boolean for the 8s offline timeout, and drives speaking, deduplicated cues, thinking pose (`ponder` -> `idle` only when leaving `thinking` to `idle`/`listening`), and character swaps via split `createEffect(compute, apply)`.

## Verification
- `bun test apps/server/src/pipeline/avatar-cue-parser.test.ts`: exit 0 — `13 pass, 0 fail, 67 expect() calls` (11.00ms).
- `bun run typecheck`: exit 0 — `@assistant/shared` (322 ms), `@assistant/web` (861 ms), `@assistant/server` (1.18 s).
- Fixed `AvatarPanel.tsx` `buildAvatarUrl` to pass `?mode=avatar&mcp=off&bg=transparent&character=...` matching `gacha-models`, and stripped the `game:` prefix in `formatCharacterLabel`.
- `bun run typecheck`, `bun test` (`40 pass, 0 fail`, 200 assertions), and `bun run build` all exited `0`.
