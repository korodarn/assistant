# Phase 1 — SQLite Database & CRUD API (`apps/server`)

- **Status:** Done
- **Parent:** [phase-1-mvp.md](phase-1-mvp.md)
- **Architecture Reference:** [project_architecture_phase_1_blueprint.md](../references/project_architecture_phase_1_blueprint.md)

## Goal
Implement SQLite persistence with Drizzle ORM (`bun:sqlite`) in `apps/server`, seed the two default Role Cards (`Concise Assistant`, `Open RP Companion`), and expose clean REST CRUD endpoints for `roles`, `conversations`, and `messages` (including inline message editing and truncate-after-message support for regeneration).

## Scope & Non-Goals
- **In scope:**
  - Add conversation/message create/update DTOs to `packages/shared`.
  - Drizzle schema (`roles`, `conversations`, `messages`) in `apps/server/src/db/schema.ts`.
  - SQLite connection & schema initialization (`WAL` mode, foreign keys enabled) in `apps/server/src/db/client.ts`.
  - Idempotent startup seeding for `Concise Assistant` and `Open RP Companion` in `apps/server/src/db/seed.ts`.
  - Repository helpers & input validation for roles, conversations, and messages.
  - REST API router in `apps/server` with structured JSON errors and CORS support.
  - Comprehensive `bun test` suite using in-memory SQLite (`:memory:`).
- **Out of scope:**
  - OpenAI-compatible LLM streaming adapter & prompt builder (Milestone 3).
  - WebSocket `/ws/session/:conversationId` (Milestone 5).
  - Phase 2 tables (`reminders`, `calendar_events`).

## Checklist
- [x] Add `CreateConversationInput`, `UpdateConversationInput`, `CreateMessageInput`, `UpdateMessageInput`, `TruncateMessagesResult` to `packages/shared/src/messages.ts`.
- [x] Create `apps/server/src/db/schema.ts` with `roles`, `conversations`, and `messages` tables.
- [x] Create `apps/server/src/db/client.ts` (`createDatabase`, `WAL` + `foreign_keys`, idempotent `CREATE TABLE IF NOT EXISTS`).
- [x] Create `apps/server/src/db/seed.ts` with idempotent default roles (`Concise Assistant`, `Open RP Companion`).
- [x] Create `apps/server/src/db/repositories.ts` with CRUD + `truncateAfterMessage(messageId, inclusive)` operations.
- [x] Create `apps/server/src/routes/api.ts` and `apps/server/src/app.ts`, wired into `apps/server/src/index.ts`.
- [x] Write `apps/server/src/db/api.test.ts` covering seeding, role/conversation/message CRUD, editing (`isEdited`), cascade delete, and `truncate-after`.
- [x] Run `bun run typecheck`, `bun run build`, `bun test`, and live HTTP verification.

## Decisions & Notes
- 2026-11-30: Used `CREATE TABLE IF NOT EXISTS` in `createDatabase()` alongside the Drizzle schema so both `:memory:` tests and fresh local file databases initialize with zero manual migration steps.
- 2026-11-30: `conversations.roleId` uses `ON DELETE RESTRICT` (`409 ROLE_IN_USE` via API) so conversations never lose their active role; `messages.conversationId` uses `ON DELETE CASCADE`.
- 2026-11-30: `truncateAfterMessage` orders/compares by `(created_at, rowid)` and supports `?inclusive=true` so same-millisecond message inserts truncate deterministically for both "edit user message & regenerate" (`inclusive=false`) and "regenerate assistant message" (`inclusive=true`).
- 2026-11-30: Next step is Milestone 3 in [phase-1-mvp.md](phase-1-mvp.md) (`phase-1-text-chat.md`: OpenAI-compatible LLM streaming adapter, role prompt builder, and SolidJS 2.0 chat UI).

## Verification
1. `bun run typecheck` — **Passed** (`@assistant/shared`, `@assistant/server`, `@assistant/web` all exited 0).
2. `bun run build` — **Passed** (`tsc --noEmit` on shared/server, `vite build` on web).
3. `bun test` — **Passed** (7 tests, 43 assertions across `apps/server/src/db/api.test.ts` using `:memory:` SQLite).
4. Live `Bun.serve` smoke test with file-backed SQLite (`DATABASE_URL=./data/smoke.db`) + `curl /health` & `curl /api/roles` — **Passed** (returned `ok` and both seeded default roles).
