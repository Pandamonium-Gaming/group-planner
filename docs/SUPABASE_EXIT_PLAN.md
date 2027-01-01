# Supabase Exit Plan

## Purpose

This document defines a practical migration plan to remove direct Supabase dependency from the application, including auth replacement, database ownership, and a low-risk cutover path.

## Scope

In scope:

* Replace Supabase Auth with Discord-first auth owned by this app.
* Replace Supabase client data access with app-owned server APIs and a direct Postgres layer.
* Migrate operational tooling and local/dev environments to Docker Compose.
* Preserve existing behaviour for permissions, group membership, character ownership, and auditability.

Critical execution rule:

* The migration target must support a fully containerized runtime where `app` and `db` are started together via Docker Compose.
* Supabase exit work must include a reproducible data-migration path from Supabase Postgres into the containerized Postgres target.

Out of scope for initial migration:

* Feature redesign.
* Large UI refactors unrelated to auth/data ownership.
* Immediate storage redesign unless required by bucket/file dependencies.

## Current Baseline (Phase 0 Discovery)

Findings from repository inspection:

* Supabase is deeply coupled in app/runtime code and tests (200+ direct references in `src` were observed before search output cap).
* Supabase environment usage appears across runtime and scripts (42 references to `NEXT_PUBLIC_SUPABASE*` / `SUPABASE_*` across source/docs/scripts/config).
* Existing migrations are in `supabase/migrations/` and include Discord ID migration + RLS policy evolution.
* Current auth and ownership model already uses Discord-linked identity fields, which lowers auth migration risk.

Key existing assets that reduce risk:

* Discord ID strategy is already documented and validated in `docs/DISCORD_ID_MIGRATION_PLAN.md`.
* Existing DB shape and entities are documented in `docs/DATABASE_ERD.md`.

## Target Architecture

### Auth

* Auth.js (NextAuth) with Discord provider.
* Session strategy:
  * Preferred: database sessions for revocation and admin control.
  * Alternative: JWT sessions if operational simplicity is prioritized.
* Canonical identity mapping:
  * Internal user ID (UUID) for app relations.
  * Discord ID as immutable external identity.

### Data

* App-owned Postgres connection (no client-side direct DB access).
* ORM/query layer:
  * Preferred: Prisma for ecosystem maturity and migration ergonomics.
  * Alternative: Drizzle for lighter runtime and SQL-first control.
* Server-only data access from API routes/server actions.

### Runtime/Operations

* Docker Compose for local/dev stack:
  * `app` (Next.js)
  * `db` (Postgres)
  * Optional: `redis`, `PgAdmin`/`adminer`
* Structured migrations via ORM migration tooling.

## Migration Strategy (Phased)

### Phase 0: Decision + Contract (now)

Goals:

* Lock technology choices.
* Define migration contract boundaries.
* Define acceptance criteria for cutover readiness.

Deliverables:

* Architecture Decision Record (ADR) for auth/session and ORM choice.
  * `docs/adr/ADR-001-auth-session-strategy.md` (accepted)
  * `docs/adr/ADR-002-orm-and-migration-strategy.md` (accepted)
* Identity contract (`users.id`, `users.discord_id`, session claims).
* Initial domain boundaries for repository/service interfaces.

### Identity and Session Contract

Canonical identity:

* `users.id` (UUID): internal, relational primary identity used by app tables and FK links.
* `users.discord_id` (string or bigint-normalized string): immutable external identity from Discord.
* `users.discord_id` must be unique globally.

Session contract (Auth.js, DB sessions):

* Session lookup key: Auth.js session token (database-backed).
* Required server session fields:
  * `user.id` (UUID)
  * `user.discordId`
  * `user.displayName` (nullable)
* Optional derived claims (resolved server-side per request or short-lived cache):
  * `activeGroupId`
  * `groupRole` (`admin|officer|member|trial|pending`)

Authorization contract:

* Authorization decisions are server-owned and must not rely solely on client claims.
* Group role checks are resolved from authoritative DB state (`group_members`) for protected operations.
* Discord identity is used for account linking and resilience; internal UUID remains FK source of truth.

Session lifecycle:

* Session creation: after successful Discord OAuth callback and user link/upsert.
* Session revocation: supported via DB session invalidation (global or targeted).
* Role-change propagation: protected endpoints must resolve role from DB at request time or bounded cache TTL.

Data invariants:

* Every authenticated principal maps to exactly one `users.id`.
* `users.discord_id` uniqueness is enforced at DB level.
* No domain table should depend on Discord OAuth token persistence.

### Phase 1: Abstraction Seam

* Introduce app-owned interfaces for auth/data operations.
* Keep Supabase implementation behind adapters temporarily.
* Convert direct component/hook dependencies to call domain services.

### Phase 2: Parallel Backend

* Implement Discord auth via Auth.js.
* Stand up Compose Postgres and ORM models/migrations.
* Implement first server API endpoints with app-owned authorization checks.

### Phase 3: Data Migration + Validation

* Export/import schema and data to app-owned Postgres.
* Validate counts and integrity (PK/FK/unique constraints).
* Optionally dual-read/dual-write for high-risk domains.
* Group-icon migration is available as a dry-run-first utility that copies
  selected Supabase Storage objects into private S3-compatible storage and
  updates only an explicitly confirmed local working database. Source objects
  are retained; migration still requires a reviewed rehearsal before cutover.

### Phase 4: Incremental Cutover

* Migrate domain by domain (auth, permissions, characters, events, etc.).
* Move hooks/components to app endpoints.
* Monitor and validate behaviour parity.

### Phase 5: Decommission Supabase

* Remove direct client dependency and env vars.
* Remove Supabase-specific runtime flows and scripts.
* Keep archived migration history for audit/rollback documentation.

## Phase 0 Tracker (Started)

Status key: `[ ]` not started, `[~]` in progress, `[x]` complete.

* `[~]` Inventory Supabase coupling and env dependencies.
* `[x]` Choose auth/session strategy (Auth.js DB sessions vs JWT) - ADR-001 accepted.
* `[x]` Choose ORM/migration tool (Prisma vs Drizzle) - ADR-002 accepted.
* `[x]` Define identity and authorization contract.
* `[x]` Define first migration slice (auth + permissions read path).
* `[x]` Define rollback strategy and go/no-go criteria.
* `[x]` Create dated Phase 1 checklist with PR sequence (`docs/PHASE1_CHECKLIST.md`).

## Phase 0 Decision Matrix

### 1) Auth/session

Option A: Auth.js + DB sessions (recommended)

* Pros: revocation, admin control, easier incident response.
* Cons: session table management and slightly more DB load.

Option B: Auth.js + JWT sessions

* Pros: simpler infra and fewer DB writes.
* Cons: harder revocation and role update propagation.

### 2) ORM/migrations

Option A: Prisma (recommended)

* Pros: strong ecosystem, migration workflow, good type-safety for teams.
* Cons: heavier generated client and occasional migration verbosity.

Option B: Drizzle

* Pros: lightweight, SQL-first clarity.
* Cons: team familiarity and migration ergonomics vary by workflow.

## Proposed Initial Defaults (to confirm)

* Auth: Auth.js + Discord provider + DB sessions.
* DB: Postgres in Docker Compose for local/dev.
* Data layer: Prisma + server-side repository/services.
* Cutover style: incremental, domain-by-domain (no big-bang rewrite).

## Acceptance Criteria for Completing Phase 0

* Technology choices are explicitly approved.
* Identity/session contract is documented.
* First migration slice is selected and sized.
* Risk register includes top 5 migration risks and mitigations.
* A dated Phase 1 implementation checklist exists.

## Risks and Mitigations

1. Auth parity regressions

* Mitigation: preserve Discord ID mapping and create parity tests around login, membership checks, and role resolution.

1. Authorization drift without RLS

* Mitigation: centralize authorization in server services and add role-based integration tests.

1. Data migration integrity

* Mitigation: scripted verification (counts, orphan checks, unique constraints, FK checks).

1. Feature freeze pressure

* Mitigation: incremental vertical slices with short-lived branch flags.

1. Test suite churn

* Mitigation: replace Supabase chain mocks with service-level test doubles gradually.

## Suggested First Slice (Phase 1 Candidate)

* Auth/session bootstrap.
* Group permissions read endpoint.
* Current-user profile read endpoint.

Reason: this validates identity + authorization early and unlocks downstream domain migration safely.

### First Slice Definition (Locked)

Scope boundaries:

* In scope:
  * Discord login callback and app-owned session issuance.
  * Current authenticated user profile read.
  * Group permission read for current user in active group.
* Out of scope:
  * Writes to recruitment/events/builds domains.
  * Bulk data migration and dual-write.
  * Storage/bucket migration.

Proposed endpoints and handlers:

* `GET /api/auth/session`
  * Returns normalized session payload (`user.id`, `user.discordId`, display fields).
* `GET /api/me/profile`
  * Returns app profile record for authenticated user.
* `GET /api/groups/:groupId/permissions`
  * Returns resolved role + effective permissions for authenticated user in group.

Service/repository modules to introduce:

* `src/server/auth/session-service.ts`
* `src/server/users/user-profile-repository.ts`
* `src/server/permissions/group-permissions-service.ts`

Consumer cutover targets (first slice):

* `useAuth` and auth callback flow.
* Existing permissions read path used by settings/admin gating.
* Current-user profile reads in app shell and settings surfaces.

Effort sizing (engineering days):

* Auth.js bootstrap + Discord provider wiring: 1.0-1.5 days.
* Session and profile endpoint implementation: 1.0 day.
* Group permissions endpoint + role resolution parity tests: 1.0-1.5 days.
* Hook/client integration and cleanup for slice: 1.0 day.
* Total estimated first-slice effort: 4.0-5.0 days.

Test plan and parity checks:

* Unit:
  * Session normalization and identity mapping.
  * Permission resolution for each role (`admin|officer|member|trial|pending`).
* Integration:
  * Authenticated and unauthenticated access for all three endpoints.
  * Group mismatch and non-member scenarios return expected status.
* Regression/parity:
  * Compare outputs against current Supabase-backed path for a fixed fixture dataset.

Go/no-go criteria for slice cutover:

* Go:
  * All new endpoint tests pass.
  * Existing `yarn lint` and `yarn test --runInBand` pass.
  * Role/permission parity matches baseline fixtures in all supported roles.
  * No increase in auth-related error rate during staged rollout window.
* No-go:
  * Any role mismatch causing privilege escalation or unexpected denial.
  * Session invalidation/revocation does not take effect immediately.
  * Repeated 401/403 spikes after enabling slice path.

Rollback strategy for first slice:

* Keep a runtime feature flag (example: `AUTH_STACK=v1|v2`) for endpoint/router selection.
* On failure, switch reads back to Supabase-backed auth/permission path.
* Preserve new tables/sessions for diagnostics; do not run destructive rollback migrations during incident response.
* Require post-rollback incident note with failed criteria and remediation tasks before reattempt.

## PR-06: Runtime Decoupling Sprint (Next)

Goal:

* Remove remaining high-impact direct Supabase runtime usage from client hooks/components and route all reads and writes through app-owned API services.

Scope:

* In scope:
  * Replace direct client-side Supabase auth/session reads in hooks and UI entry points.
  * Replace direct client-side Supabase data mutations in high-impact domains.
  * Define API parity checks for each migrated surface.
* Out of scope:
  * Full data-store replacement in one PR.
  * Bulk schema migration cutover.

Acceptance criteria:

* No direct `@/lib/supabase` imports remain in priority PR-06 target surfaces.
* Equivalent API endpoints exist for each replaced read/write path.
* A runnable Compose profile exists for app + Postgres (`docker-compose.stack.yml`) with documented env bootstrap.
* A documented migration runbook exists for Supabase -> containerized Postgres (file-based export/import).
* `yarn build`, `yarn lint`, and `yarn test --runInBand --silent` pass.
* Feature-flag fallback behavior remains available where required.

### Supabase Coupling Inventory (Current)

Observed runtime coupling areas (non-test sources):

* Client/runtime imports of `@/lib/supabase` remain widespread across hooks, components, app pages, and library actions.
* Server/API routes still initialize Supabase clients for service-role and anon token bridge operations.

Priority extraction buckets for PR-06:

1. Auth/session client coupling
   * Examples:
     * `src/hooks/useAuth.ts`
     * `src/app/auth/callback/page.tsx`
     * `src/app/page.tsx`
2. High-impact data hooks (read/write)
   * Examples:
     * `src/hooks/useGroupData.ts`
     * `src/hooks/useEvents.ts`
     * `src/hooks/useGroupMembership.ts`
     * `src/hooks/useBuilds.ts`
3. Settings and admin UI mutations
   * Examples:
     * `src/components/settings/RecruitmentSettings.tsx`
     * `src/components/settings/GroupDiscordSettings.tsx`
     * `src/components/settings/ClanSettings.tsx`
4. Game operations and logistics domains
   * Examples:
     * `src/hooks/useParties.ts`

### PR-06 Tracking Table

Browser authentication now loads the legacy Supabase client only when a v1
auth operation is requested. Unused direct-database auth helpers have been
removed; public-events group lookup is owned by a backend-selecting server
repository, with no legacy client initialization on the PostgreSQL branch.
Standalone Compose explicitly builds the browser with `NEXT_PUBLIC_AUTH_STACK=v2`;
runtime environment variables cannot change a Next.js public flag after build.
Legacy server adapters remain intentionally available for current deployments.

| Slice | Status | Primary owner | Supporting owners | Evidence / notes |
| --- | --- | --- | --- | --- |
| PR-06A Runtime decoupling | In progress | `@api-owner` | `@auth-owner`, `@qa-owner` | Wave 1 target files have zero direct Supabase imports; permission, achievement, activity, citizenship, alliance, siege, freehold, caravan, guild-bank, loot, party, character transfer, subscriber resync, public recruitment/events/search, group icons, group-game configuration, FleetView/ShipsView ships, migration-banner admin status, profile reads/updates, Discord notification clients, game tracking and approved-group lookups, game-specific recruitment/ranks, and achievement sync use app APIs for both auth stacks/backends |
| PR-06B Containerized Postgres rehearsal | In progress | `@data-owner` | `@api-owner`, `@qa-owner` | Fresh stack and snapshot-specific adoption rehearsed locally; signed Discord session, selected reads and sign-out verified. Full browser parity and production procedures remain |
| PR-06C Data migration + naming compatibility | In progress | `@data-owner` | `@api-owner`, `@qa-owner` | 58 development tables copied via file with exact content parity; Prisma baseline replays into a fresh database |
| PR-06D App cutover to canonical contracts | In progress | `@api-owner` | `@auth-owner`, `@data-owner`, `@qa-owner` | Wave 1 API cutover and dual-stack request identity are implemented; broader runtime, browser/OAuth, storage, realtime, worker, and operational parity remain |

### Automated Readiness Evidence (2026-11-15)

* Full `yarn tsc --noEmit --pretty false` passes with zero diagnostics,
  including tests. The previous 89 diagnostics were resolved through complete
  fixtures, correctly typed mocks, real request objects and asserted result
  narrowing, without disabling type checks.
* All 151 Jest suites pass (877 tests) in sequential batches of at most 25 files.
  Loot and guild-bank stable-order assertions now exercise the server API layer
  that owns those queries, rather than obsolete direct-query hook paths.
* Full ESLint and the production build pass.
* The guarded standalone runner passes 122 tests with no skips, verifies all
  11 migrations are present with none pending in the local
  `group_planner_rehearsal_validation` database, and runs real PostgreSQL service
  tests plus migration/auth utility checks. It does not target production or
  the pristine mirror. This validates synthetic fixtures, not a migrated
  production working copy or a browser OAuth session.
* Storage copying, signed browser/OAuth testing, working-copy data parity and
  deployment/operational rehearsal remain separate open gates.

The `common.home` key exists in all locales. The initial server-render warning
was fixed by loading the default English translations before client-side locale
fetching; the subsequent production build passed without that warning.

### Working-Copy Rehearsal (2026-11-16)

* The saved production archive was restored into the separate local
  `group_planner` database, with no production connection or mirror writes.
  All 58 tables initially matched the saved manifest and constraints validated.
* After snapshot-specific baseline adoption and all standalone migrations,
  57 data tables matched when newly added columns were excluded, and all 88
  original migration-history entries were retained. Prisma model diff was
  empty. Read-only services checked 15 profiles, one group and 14 membership
  permission snapshots without Supabase credentials.
* Later migrations had restored execution grants to the legacy service role.
  A new migration revokes legacy-role function access, with real PostgreSQL
  regression coverage. The validation runner passes 123 tests without skips.
* Icon dry run found one candidate. Local MinIO did not start: Docker Hub
  denied the configured images, and the upstream registry returned 401 in this
  environment. No icon was copied. The production-source public anon key was
  not present in the existing development configuration. Storage and
  operational rehearsals remain open; no application or worker was started.
* Garage was subsequently started in a separate local storage project using a
  private bucket and bucket-scoped key. S3 put, get, delete, content type,
  anonymous denial, bucket-management denial and restart persistence passed.
  The real icon service also passed upload and retrieval with disposable
  PostgreSQL fixtures and Garage.
  The one legacy icon was copied into local Garage on 2026-11-16; the real
  app service returned identical source bytes and content type. A repeat
  dry-run and apply found no remaining candidates, and the pristine mirror
  still matched its snapshot.
* A quiescent local working database and Garage bucket were backed up to
  separate files, then restored into a new local database and a separate Garage
  instance. All 59 public-table digests, constraints, the Auth.js session
  schema and the restored icon's hash/content type matched; the actual icon
  service read the restored object. Anonymous object access was denied.
  The recovery storage service was stopped after verification; its volumes and
  recovery database remain available. No scheduler or app server was started.
  This exercise covers the present icon objects and their content types, not
  arbitrary S3 metadata, bucket policies, credentials or off-site recovery.
* Standalone notification delivery now requires its own opt-in flag in addition
  to the cron secret. Interactive standalone Discord webhooks require a separate
  opt-in and fail explicitly while disabled. Achievement and ship jobs also
  default to disabled. Route and worker tests use stubbed outbound requests;
  copied destinations must be reviewed before enabling either delivery path.
* No database realtime subscriptions were found in current source or the
  committed baseline. Hooks load and refresh data, but do not guarantee
  automatic updates in another open session. Browser parity must verify the
  intended refresh behaviour before declaring realtime requirements satisfied.

### PR-06A First Work Slice (Wave 1 - Locked)

Wave 1 target files:

1. `src/app/page.tsx`
2. `src/app/settings/page.tsx`
3. `src/hooks/useEvents.ts`
4. `src/hooks/useGroupData.ts`
5. `src/hooks/useGroupMembership.ts`
6. `src/hooks/useBuilds.ts`
7. `src/components/settings/RecruitmentSettings.tsx`
8. `src/components/settings/GroupDiscordSettings.tsx`
9. `src/components/settings/ClanSettings.tsx`
10. `src/components/views/PublicEventsView.tsx`

Current inventory evidence (captured 2026-05-24):

* Hooks with direct `@/lib/supabase` imports: 15
* Settings components with direct imports: 5
* App pages with direct imports: 3
* View components with direct imports: 5

Latest Wave 1 verification: the ten target files have **zero direct `@/lib/supabase` imports**. Permission, achievement, activity, node-citizenship, alliance, siege, freehold, caravan, guild-bank, loot, party, character-transfer, subscriber-ship-resync, group-game configuration, FleetView/ShipsView ship operations, and migration-banner admin status use app APIs; `apiFetch` supplies v1 bearer authentication and v2 uses Auth.js sessions. Migration status is admin-gated on both data backends, including linked legacy identities. Group permissions, bank minimum roles, group-scoped loot character/siege checks, party creator/character scope, and administrator-only character transfers are enforced server-side. PostgreSQL retains transactional balance, audit and bulk-award behavior. The previous full run passed all 148 Jest suites (969 tests) in bounded batches; the latest party and character-focused tests pass 37 tests across 11 suites. The single-command full Jest run exceeds the default Node heap and exits with an out-of-memory error, so keep bounded batches as the test strategy.

Wave 1 acceptance checks:

* Wave 1 files no longer use direct `@/lib/supabase` imports for runtime paths.
* Equivalent API-backed read/write behaviors are validated for events/settings/member/group surfaces.
* `yarn lint` and `yarn test --runInBand --silent` pass before moving to Wave 2.

### PR-06A: Runtime decoupling (priority hooks/surfaces)

Implementation sequence:

1. Create API-first contract list for each priority bucket.
2. Migrate auth/session calls to API session endpoints only.
3. Migrate group/member/event/settings mutation paths to API-only calls.
4. Remove obsolete direct Supabase imports in touched surfaces.
5. Add or extend integration tests for migrated endpoints.

Acceptance checks:

* Priority auth/session surfaces no longer call `supabase.auth.*` on client.
* Priority mutation surfaces use API routes only under v2 path.
* Endpoint parity tests are updated and passing.

Rollback:

* Keep `AUTH_STACK=v1|v2` feature-flag fallback available for staged rollback.
* On regression, revert runtime flag to `v1`, redeploy, and record parity deltas before retry.

### PR-06B: Containerized Postgres rehearsal

Implementation sequence:

1. Validate stack artifacts (`docker-compose.stack.yml` and `.env.stack.example`) as canonical local setup.
2. Run app + db together in Compose and execute smoke checks for auth/session/profile/permissions.
3. Document reproducible bootstrap steps for contributors.

Acceptance checks:

* Containerized stack profile (`app + db`) runs end-to-end.
* Smoke checks pass without ad hoc local patches.

Rollback:

* If stack stability fails, pause cutover activities and keep traffic on Supabase-backed runtime.

Profile guidance:

* Use `docker-compose.stack.yml` for migration rehearsal and parity checks.
* Use `docker-compose.prod.stack.yml` only for disposable local validation of
  the production app override. Its database uses a published sample password;
  it is not a production deployment configuration.

### PR-06C: Data migration + naming compatibility layer

Implementation sequence:

1. Execute Supabase -> containerized Postgres file-based migration (dump to file, restore from file).
2. Introduce canonical `group/groups` naming in migration target structures.
3. Add compatibility views/aliases for legacy `clan/guild` contracts used by current app paths.
4. Validate parity using row counts, FK/unique checks, and representative domain queries.

Acceptance checks:

* Migration runbook is documented and validated on sample data.
* Canonical naming is available without breaking existing consumers.
* Parity checks pass for groups, members, events, permissions, and builds domains.

Rollback:

* Rebuild containerized DB from previous dump snapshot and keep compatibility layer active.

### PR-06D: App cutover to canonical contracts

Implementation sequence:

1. Migrate app reads to canonical contracts first.
2. Migrate writes after read-path parity is stable.
3. Re-run gate checks and record parity outcomes.
4. Defer removal of compatibility views/aliases to a follow-up stabilization PR.

Acceptance checks:

* No direct `@/lib/supabase` usage remains in priority PR-06 buckets.
* `yarn build`, `yarn lint`, and `yarn test --runInBand --silent` pass.
* Rollout notes updated in `docs/PHASE1_CHECKLIST.md` (or follow-on tracker).

Rollback:

* Re-enable compatibility contract paths and staged auth fallback as needed.
* Capture failed gate criteria and corrective actions before re-entry.

### Containerized Migration Runbook (PR-06)

Use file-based export/import to move data from Supabase Postgres to the containerized Postgres stack.

Safety rules:

* Do not perform direct source->target streaming writes.
* Always export to a local file first, then restore from file.

The guarded snapshot procedure in [README.md](../README.md#standalone-postgresql-rehearsal-work-in-progress)
exports a source snapshot to files, disconnects, and restores into an empty
local database. It verifies table digests and constraints and preserves the
pristine mirror. An imported schema has no Prisma migration metadata: do not
run migrations or mark the baseline applied without validating that specific
snapshot and rehearsing adoption on a separate working copy. A general
production adoption and rollback procedure still needs to be established.
The 2026-12-01 snapshot already contains game-scoped banks, WoW skills and
objects created by later standalone migrations. Blindly adopting the baseline
and replaying every migration remains unsafe. For this snapshot only, a separate
local icon-working clone was compared with the fresh standalone schema and
migration history. The already represented baseline, migrations 003–009 and
013–014 were marked applied; migrations 002, 010–012 and 015 then ran normally.
Migration 015 restored a missing webhook-log game guard.

The adopted clone matched 57 source application-table digests with new columns
excluded, including all 12 characters with recorded WoW skills. The original
migration history was preserved, Prisma reported no model differences, and
read-only services verified 23 profiles and 22 permission snapshots. A separate
file backup was restored to a new local database; all 59 public-table digests,
Auth.js table inventory, constraints, migration status and legacy-function
privileges matched. This is evidence for that local snapshot, not a general
production adoption or recovery procedure.

On 2026-12-03, the original 2026-12-01 production-public archive was restored
again to a newly created local PostgreSQL container on an internal network;
only a temporary loopback-bound TCP proxy connected it to the host. The saved
restore list matched the archive and omitted only the reviewed foreign key to
Supabase Auth. That rehearsal recorded all 58 public-table counts and digests
as matching the saved source manifest, and the archive hash was unchanged. A
later fresh restore initially appeared to contradict that result, failing first
at `members` despite a matching row count. The mismatch was reproducibly caused
by session `TimeZone`: hashing under `America/Los_Angeles` differed in 21 of 58
tables, while hashing the same restored rows under UTC matched all 58 saved
source digests, including `members`. The saved source and target manifest files
are byte-for-byte identical. `readTableManifest` now sets UTC before hashing so
timestamp-with-time-zone values serialize consistently across sessions. This
resolves the digest discrepancy for this archive; it does not prove that the
historical snapshot is current production data or establish auth/ACL parity.

On a separate clone, an earlier snapshot-specific adoption sequence recorded
all 15 Prisma migrations completing with no model diff. A fresh migration
sequence then verified the legacy-history rows for
`021_delete_group_game.sql`, `024_game_scoped_guild_banks.sql`, and
`027_wow_character_skills.sql`, along with their corresponding objects. The
bank migration's two unique constraints, seven triggers, three functions and
all 52 named seed resources were present. Only after those checks, the clone
marked the baseline and Prisma migrations `20261103000700`,
`20261103001300`, and `20261103001400` applied; `prisma migrate deploy`
successfully applied the other 11 migrations. This is a validated mapping for
this snapshot, not a general rule to mark legacy migrations applied. The fresh
sequence did not rerun the model diff, data parity checks or application
services. In a separate fresh restore, the full read-only production mirror
checker passed after manifest hashing was normalized to UTC: all 58 table
counts and digests matched, constraints were valid, Supabase login tables were
absent, and the private RPC grant was revoked. Read-only application parity
passed for 23 profiles and one group without Supabase credentials. Permission
service parity was explicitly skipped because this historical snapshot lacks
the standalone event-permission columns; 22 membership rows were not changed.
On a separate fresh clone, the snapshot-specific legacy migration mapping let
all remaining Prisma migrations deploy; status reported no pending migrations.
With the current permission columns present, permission-service consistency
checks passed for all 22 memberships, including trial-role override/default
checks for two memberships. These checks use historical snapshot data and do
not prove parity with current Supabase RLS or current production state. No
application server, scheduler or notification delivery was started. The
archive hash remained unchanged, and the disposable databases and temporary
manifest copy were removed.

On 2026-12-04, the clean synthetic recovery rehearsal was rerun from an empty
disposable PostgreSQL and Garage pair. It compared schema evidence, adopted the
public baseline, applied all 14 subsequent Prisma migrations, imported a
checksummed synthetic icon bundle, and verified the application icon service.
It then restored database, roles and Garage volumes into new containers and
verified table digests, the Auth.js fixture, icon bytes and content type, and
anonymous denial. The run did not use the historical production snapshot or
test its schema adoption; it does not establish current-schema compatibility,
live authentication, deployment, cutover or rollback readiness.

This archive is a historical application-data snapshot, not the current
production state. It excludes Supabase Auth users and sessions and was dumped
without source owners or ACLs, so this rehearsal does not prove production
role or permission parity. It also does not test a coordinated icon export,
live authentication, current schema adoption, or cutover and recovery on the
eventual destination.

With Discord delivery and scheduled jobs disabled, a local browser signed in
through Discord against the adopted clone. Its session matched the existing
profile and admin membership; group, permissions, WoW character, bank and
character-export reads succeeded. All 37 exported characters retained their
skill arrays, including 12 with recorded skills. After rebuilding, migration
status reported no pending migrations and the WoW characters page showed no
pending banner. Sign-out invalidated the session, and replaying its old cookie
could not access protected groups. This was a read-focused smoke test, not full
browser parity or a production cutover rehearsal.

A separate disposable database and local app server were exercised with
synthetic Auth.js database sessions. Authenticated WoW character creation,
editing, skill export and bank currency writes succeeded; unauthenticated and
non-member requests were denied. No Discord OAuth or outbound delivery was
used for that write test.

On 2026-12-04, a separate copy of the uncommitted worktree was compared with
`origin/main` at `5f8536f`. The overlapping event, character, guild-bank and
authentication changes retain standalone adaptations alongside the reviewed
upstream behavior. A no-commit merge in an independent local clone exposed 15
conflicted files; resolving those with the corresponding current worktree files,
then copying the remaining worktree changes and deletions, left no unmerged
paths in that clone. The resulting working files passed all 164 Jest suites
(1,019 tests), TypeScript checking and translation synchronization with
synthetic endpoints. The tested working files include unstaged changes and are
not the same as the simulated merge index. This is not a complete proof of
parity: no new production-data rehearsal was performed.

On 2026-12-05, the reconciled work was saved in a checkpoint and `origin/main` at
`5f8536f` was merged locally in `99bfe14`. The actual merge passed all 164
Jest suites (1,019 tests), TypeScript, ESLint and translation synchronization.
A fresh synthetic PostgreSQL and Garage rehearsal on that commit adopted the
baseline, applied the subsequent migrations, imported icons, and restored
database, roles and icons into isolated containers. Local Restic backup,
verification, failure and exact-snapshot recovery also passed. This did not
rehearse current production data, live authentication, deployment or cutover.

On 2026-12-08, a synthetic staging stack was deployed to the Docker host from
`99bfe14` plus the then-uncommitted reconciliation worktree changes. A fresh
PostgreSQL database applied all 15 Prisma migrations, and the app returned a
synthetic public group and an anonymous v2 session. Garage object writes,
reads and anonymous denial passed. The app, database and Garage use an internal
network; a separate proxy binds only to host loopback. The app was also reached
through an SSH tunnel. Restart policies are configured and the services were
recreated and checked, but a host reboot was not rehearsed.

The staging stack uses synthetic credentials and fixtures, including invalid
Discord credentials; it does not demonstrate interactive OAuth. It is not a
deployment of `develop` or `main`, and neither automated deployment nor
production backups, monitoring, DNS changes or cutover were performed.

After this work reaches `develop`, CI is configured to build the standalone
v2 image and publish it to GitHub Container Registry with the commit SHA as
its tag, only after the standalone, test and build jobs pass. The separate
restricted deployment job is disabled until explicitly enabled. Registry
access, the deployment job, development secrets, HTTPS and interactive
Discord OAuth remain to be provisioned and tested separately; see the
[development deployment guide](DEVELOPMENT_DEPLOYMENT.md).

The development Compose configuration was also rehearsed locally with an
isolated synthetic PostgreSQL database and Garage bucket: all 15 migrations,
the anonymous v2 session, authenticated icon read/write, anonymous object
denial, loopback-only app port and internal database/storage network passed.
This did not exercise the GitHub publishing or SSH deployment path, real
Discord OAuth, external HTTPS or existing development data.

On 2026-12-10, the installed development Compose and Garage configuration also
passed those checks on the Docker host with separate disposable resources and
the earlier synthetic staging image. The fixture resources were removed and
the existing staging stack remained available. This did not test the current
uncommitted application changes, a GitHub-published image or deployment job.

### Cutover and Recovery Gates

The local restore exercise is evidence for one snapshot, not an approved
production runbook. Before a production switch:

For this hobby project, self-hosted storage is the working assumption; managed
S3 is not assumed to be affordable. No self-hosted S3-compatible backend is
currently approved: the MinIO Compose option was removed because its upstream
container images are no longer published. Garage remains a self-hosted
candidate: its ordinary object operations and private icon service were
rehearsed, and a separate import mode supports its lack of conditional writes
under an explicitly isolated writer window. Database and storage choices are
independent. Keep the local-only transfer guards and generic importer's
conditional-write checks in force. Backup, restore and monitoring checks are
still required before any backend is treated as production-ready.

#### Disposable recovery and monitoring rehearsal

On 2026-12-10, the local disposable recovery rehearsal passed again with
synthetic fixtures: baseline adoption, subsequent migrations, icon transfer,
role and database restore, private storage checks, online backup, Restic
snapshot history and corruption detection. This used only local disposable
resources; it did not test the current live database or production backups.
The standalone validation also applied all 15 migrations to a separate fresh
synthetic database and passed 138 checks; its Garage-dependent check was
skipped in that run and passed in the separate recovery rehearsal.

On 2026-12-03, a synthetic-only rehearsal adopted the known public baseline,
applied the remaining Prisma migrations, and imported icons into an isolated
Garage bucket. During a fixture write freeze it exported PostgreSQL global
roles and the complete database separately, stopped Garage, and archived both
its metadata and data volumes. A manifest recorded byte lengths and SHA-256
hashes. The artifacts passed integrity and freshness checks before restoration
into separate new PostgreSQL and Garage containers. Public-table digests,
an Auth.js fixture, a role and its table grant, icon bytes and content type,
application icon reads and anonymous denial matched after restore.

The rehearsal exports roles with `--no-role-passwords`: actual login passwords
and other credentials must be provisioned separately during recovery.
PostgreSQL role-membership grants can require the original bootstrap superuser
as grantor. The synthetic restore therefore uses the same bootstrap role and
omits only its known, already-existing `CREATE ROLE` statement from a copy of
the verified globals dump. A real restore must review its own roles and
grantors rather than assuming this fixture-specific adjustment applies. The
Garage archive contains its metadata and keys; a real backup would need
restricted access, encryption, retention and a separately tested off-site
copy. Hashes detect accidental changes but do not authenticate the manifest.
This exercise validates one synthetic baseline and stopped single-node Garage,
not the production dump, live schema, bucket configuration on another
destination, off-site storage, or a recovery-time target.

#### Online backup investigation

PostgreSQL can take a consistent `pg_dump` while applications read and write.
On 2026-12-03, a disposable PostgreSQL and Garage test demonstrated why that
alone is insufficient: a read-only database snapshot retained an icon
reference while a concurrent application update replaced the icon and deleted
the referenced object. The new icon remained readable, but the object needed
to restore the snapshot returned 404. No real data or existing containers were
used.

The application now retains replaced icons and uploads whose database update
outcome is uncertain. A local-only synthetic rehearsal takes a PostgreSQL dump
using an exported snapshot and copies the exact icons referenced by that
snapshot through Garage's S3 API. During the backup it replaces an icon without
stopping the source, then restores the database, roles and snapshot icons into
fresh containers. Public-table digests, Auth.js fixtures, application icon
reads and anonymous denial are verified. A missing object fails the backup
without publishing a completed manifest. Unsupported external references also
fail closed. A simulated public bucket is refused before icon upload.

The logical backup contains `globals.sql`, `database.dump`, `icons.json` and a
checksummed manifest. It recreates the bucket and credentials rather than
restoring Garage metadata. It fails on external or unsupported icon URLs; it
does not back up arbitrary buckets. All other object writers and deletion paths
must respect the retention rule, and role changes need separate coordination.
Old and uncertain uploads currently accumulate without automatic cleanup, so
capacity must be monitored. Garage's metadata snapshot alone is not a complete
object-data backup.

On 2026-12-27, the disposable exporter was changed to checksum backup files
as streams and write icon records one at a time, retaining the existing archive
format. A 128 MiB synthetic dump checksum test used less than 80 MiB of
additional peak process memory. Each icon stream is bounded at 5 MiB; oversized
objects fail the export. A local PostgreSQL, Garage and Restic rehearsal
restored a snapshot with two icons and repeated the failure and integrity
checks. This is not a full-size backup benchmark.

The local icon restore now reads the existing compact archive format one
bounded record at a time. Both the previous and current exporters produce
this compact envelope; unlike the previous JSON parser, the reader rejects
other valid JSON layouts, including whitespace or reordered envelope keys.
It validates the complete archive before storage
requests, then reads and validates it again while uploading. The source must
remain unchanged between those passes; a changed source or upload error can
leave a partially populated isolated destination. A synthetic 128 MiB archive
parser test passed with a 64 MiB Node heap and less than 112 MiB additional peak
process memory. This measures the parser alone, not end-to-end recovery.

The disposable rehearsal also encrypts the four backup files together using
a freshly generated synthetic AES-256-GCM key, uploads the encrypted object to
a separate private Garage bucket, downloads and authenticates it, and restores
from the decrypted files into fresh PostgreSQL and Garage containers. A wrong
key, altered ciphertext and an incomplete source are rejected. The encryption
key is temporary and the fixture format is not a production backup format.

An optional local rehearsal uses Restic 0.20.0 as a candidate standard
encrypted repository format. It creates a unique repository in the disposable
Garage backup bucket with a temporary synthetic password, backs up the four
online-backup files, checks all repository data, rejects an incorrect password,
and verifies the hashes of a scoped restore. The restored files are then used
for the isolated PostgreSQL and Garage recovery. A separate disposable
repository exercises two successive snapshots: each restores the appropriate
changed, added, deleted and unchanged files. The check detects a deliberately
altered data pack and passes again after the original bytes are restored. This
demonstrates detection, not automatic repair or a retention policy. The test
uses a locally supplied Restic binary; the binary used for the rehearsal matched
the published release checksum, but its authenticity was not independently
verified.

On 4 December 2026, a separate smoke test used Restic 0.20.0 and a temporary
password with a synthetic text file in a uniquely generated prefix of a test
Cloudflare R2 bucket. Repository initialization, backup, `check --read-data`,
restoration by the uploaded snapshot ID and byte comparison succeeded. The
test deleted its own prefix objects and confirmed the prefix listing was empty;
it did not verify object version history or other bucket contents. This was
not a database recovery, a test of the daily runner against R2, or a test of
production keys, retention, recovery permissions, scheduling or costs.

The same rehearsal uses a separate read-only Garage credential to restore and
hash-check the four files. A normal restore fails because it cannot create a
repository lock; `--no-lock` succeeds while the fixture repository is idle.
Skipping the lock removes protection against concurrent repository changes.
Any real read-only recovery procedure must first stop and independently verify
that all backup and maintenance processes are stopped, especially pruning.
Read-only recovery permissions and locking have not been tested against R2.

The optional rehearsal also runs a local-only daily backup prototype twice. It
exports the database and referenced icons, validates the local manifest,
uploads to Restic, checks repository data, restores the exact uploaded snapshot,
and compares its files. It then uploads and restores a tagged marker to verify
its contents before atomically updating a local last-success marker. The marker
records the snapshot ID and path, the database transaction start (a conservative
snapshot boundary), and verification time. A local lock rejects overlapping
backup and recovery runs sharing the fixture root; it does not coordinate
other hosts or external pruning. A lock left by a crash requires an
operator to confirm no run is active before removing it. Local plaintext staging
is removed after each run, but a crash can leave staging behind.
Online-manifest freshness checks use the snapshot boundary when present. For
older manifests without it, they warn and use the completion time, which can
understate the age of recoverable data.

A denied upload, corrupted repository and wrong-password marker-publication
failure leave the previous local success marker unchanged. A failed run can
still leave an unmarked data snapshot in the repository. Recovery selects the
newest tagged marker, rejects an ambiguous ordering or invalid marker rather
than falling back, and restores and integrity-checks its exact data snapshot.
Tests also reject a missing marker and a newest marker whose data snapshot is
missing, without falling back to an older marker.
The local rehearsal removes the local marker and recovers it from the
repository, then restores the synthetic PostgreSQL and two icon fixtures in
fresh containers. Recovery refuses existing destination directories; a failed
attempt can leave directories requiring inspection and cleanup before retry.
This tests neither an actual scheduler nor operator alert delivery.

The marker and its data share the Restic repository, password and failure
domain. A repository writer can publish a marker, and a crash after marker
upload can leave it available before the local success update. Marker recovery
is therefore not independent authentication or independent key recovery.
Both data and marker snapshots are tagged `gp-recovery-anchor`: the separate
retention test below protects these tags under its particular policy, but no
production retention or pruning policy is implemented. Anchors, including
unmarked data from failed runs, can accumulate.

An optional R2 leg starts with that locally recovered daily snapshot, uploads
its four synthetic files to a new Restic repository in the test bucket, checks
all data and compares a restore. It then publishes a tagged marker snapshot in
the same encrypted repository, deletes the local marker copy, and recovers the
marker after another, newer data snapshot has been written. The recovered marker
selects the exact verified data snapshot, which is restored and hash-checked.
The marker shares the repository's failure and credential domain; any repository
writer can publish a marker, and pruning or loss of the repository can remove it.
The rehearsal then wrote and verified a newer
synthetic data snapshot, changed the Restic password in memory, and attempted
to publish a marker for that snapshot. Restic rejected the repository access;
the tagged marker snapshot list stayed unchanged and the prior marker restored
byte-for-byte. This proves preservation for this wrong-password failure after
data verification, not for provider outages, other failure points or
independent marker recovery. The unmarked data snapshot may remain in the
repository and requires an explicit recovery/cleanup policy. The separate
retention rehearsal below tests one tagged recovery-anchor policy.

On 5 December 2026, the same test-bucket leg also ran the shared daily fixture
logic directly against its generated R2 repository. It exported the disposable
database and current icon, verified and restored the exact snapshot, and
recovered a separately published marker from that repository. A deliberately
incorrect Restic password was rejected and did not update the local success
marker. The recovered daily snapshot was restored into fresh PostgreSQL and
Garage containers and checked against the post-replacement source fixture,
including roles, Auth.js, application-served icon bytes and anonymous denial.
The standalone daily entry point remains loopback-only; this separate opt-in
fixture is not a production runner or scheduler. Cleanup confirmed that the
generated R2 prefix had no current objects or multipart uploads. That run
preceded the current shared marker-publication and recovery implementation;
the current implementation has only been rehearsed against local Garage.

The same rehearsal tags the initial data snapshot and its marker as
`gp-recovery-anchor`, creates a newer unanchored data snapshot, then runs
`forget --keep-last 1 --keep-tag gp-recovery-anchor --group-by '' --prune`.
It confirms that only the newest data, anchored data and marker snapshots
remain, reads all repository data, and restores and hashes the anchored
snapshot. This demonstrates that Restic can preserve this tagged marker/data
pair under this explicit disposable policy. It does not configure or approve
production retention, prove behavior under another writer's policy, or address
independent marker/key recovery.

Another synthetic test dated snapshots 31, 29 and zero days before the newest
snapshot and ran `forget --tag gp-retention-window --keep-within 30d --group-by
'' --prune`. The 31-day snapshot was removed, the 29-day and newest snapshots
remained, and the 29-day data and its accompanying verification file restored.
The window is measured from the newest snapshot, not the current wall clock;
this is not proof of a rolling production policy after missed backups. The
verification file and data were in one synthetic snapshot, unlike the separate
daily data and marker snapshots. Retention for those separate snapshots, other
writers and the actual production bucket remains unproven.

On 2026-12-27, a separate local Garage repository tested data and marker
snapshots as distinct pairs across a 30-day boundary. A plain `--keep-within 30d`
prune retained a marker just inside the window but removed its data snapshot
just outside it. A 29-day pair remained and both its marker and referenced data
were restored and checked. This demonstrates that independently applying the
window to paired snapshots is unsafe. The daily prototype's recovery-anchor
tags protect all such snapshots under the earlier tested keep-tag policy, but
that policy accumulates anchors rather than enforcing 30-day retention. A
production policy must preserve every retained marker's referenced data and
coordinate all writers and pruning; it remains unimplemented.

An experimental pair-aware planner uses marker publication time and keeps
both every marker inside the 30-day window and the newest marker, even after
missed runs. It proposes removing older markers and only their data that no
retained marker references; unmarked snapshots are left alone. Unit tests cover
shared data, the boundary and invalid or ambiguous inputs. A separate local
Restic repository test applied the proposed IDs, pruned, checked all data and
restored the boundary pair. The guarded daily fixture's read-only planning
command also enumerates tagged markers, restores and verifies each marker and
its data, and rejects an invalid marker before returning a plan. A separate
fixture-only execution command uses the same local lock, removes the planned
markers before their unreferenced data, prunes, and checks repository contents.
The local test rejected an invalid marker without deleting snapshots and
restored the latest pair after pruning an expired pair. Interrupted removal can
leave unmarked data behind; a wrong-password failure after marker removal
confirmed that the old data and current pairs remain, but the old data is not
automatically removed. Neither command
independently authenticates markers or coordinates other hosts and external
writers; the planning step restores every marked backup and is not benchmarked
at production scale. A production procedure, exclusive maintenance window,
and destination-specific test are still required.

The latest R2 run backed up 64 MiB of random synthetic bytes in 8.3 seconds,
checked all repository data in 4.6 seconds and restored the bytes in 5.1
seconds. These are single-run transport timings, not application backup
duration, memory use, cost estimates or recovery targets. The small database
fixture, random data and network conditions are not representative of a real
workload.

In the test bucket, R2 returned different opaque upload IDs in multipart create
and list responses for the same key. Aborting the listed ID removed the upload
identified by the original ID. The fixture checks its synthetic upload by key
and verifies that the original ID no longer exists after cleanup; it does not
assume those IDs are identical.

`scripts/check-backup-monitor.mts` checks the last-success marker's format,
snapshot ID, path and capture/verification timestamps against a configured
freshness limit. On failure it can POST a fixed, non-secret event to a loopback
HTTP alert sink; non-2xx responses and delivery timeouts fail visibly. The
disposable test exercised missing, stale and invalid markers and a rejecting
alert sink. Discord delivery now requires explicit opt-in and an exact HTTPS
Discord webhook URL. Its fixed payload and destination validation were tested
with a mock transport, and a loopback sink simulated HTTP 429 and timeouts. No
real Discord webhook was contacted. The monitor does not retry rate-limited
alerts. A real destination and operator-visible delivery remain untested.
The marker is not cryptographically authenticated, so the monitor is not proof
that a remote repository is available or restorable.

The custom fixture archive is held in memory and limited to 64 MiB. Production
scaling also needs work: the exporter still holds the icon reference inventory
and individual icon bytes in memory; restore also holds that inventory and one
bounded icon record at a time.
The daily prototype reads all repository data and restores every file on each
run. End-to-end memory use, runtime and R2 request costs have not been
assessed for real data.

Production key storage and recovery, destination-specific recovery, alert
delivery and retention enforcement across all writers are not yet proven.
Role passwords and other credentials still need separate recovery. A complete
production process must test these gates and the actual destination before use.

Restic's password is essential to recovery: losing it makes the repository
unreadable. The password and R2 access credentials need separate, recoverable
storage and access procedures. Snapshot retention and deletion protection
also require a design: Restic's `forget` and `prune` remove repository objects,
while R2 bucket locks can block deletion and overwriting. Do not apply a blanket
lock or lifecycle policy to a repository without testing backups, locking,
retention, pruning and recovery together against the chosen R2 configuration.
Bucket administrators can remove R2 lock rules, so access separation matters.
The operator selected Cloudflare R2 as the intended production backup
destination, with a separate production bucket; the existing test bucket remains
test-only. No production bucket has been configured or accessed. Its name,
credentials, access separation, and destination-specific recovery and retention
tests remain outstanding.
The operator accepts a 24-hour data-loss target and prefers a shorter interval
if practical. Daily backup and 30-day retention were selected initially;
a missed run increases possible data loss beyond the target. An hourly cadence
is a candidate, not an enabled schedule, and requires capacity and recovery
testing. RTO remains undefined. The operator reports that the Restic password
is stored in Keeper, and approves a real Discord alert test once the production
configuration is ready. Destination-specific backup, prune, restore and
alert-delivery tests remain necessary before use.

#### Prepared backup runner and scheduler

`scripts/daily-backup.mts` is a Linux host runner for a local PostgreSQL
instance, local Garage bucket and dedicated HTTPS R2 Restic repository prefix.
It shares the fixture's snapshot exporter and verified-backup pipeline: it
checks the repository, restores and verifies each backup, publishes and checks
the marker, then updates the local success marker. It does not initialize a
repository or install a schedule. Its `recover` action restores the newest
verified marker and the referenced files into new `daily-recovered-marker`
and `daily-recovered` directories under the private state directory; it does
not itself restore them into a running database or bucket.
`scripts/restore-recovered-database.mts` accepts the recovered logical backup
and restores its global SQL and custom-format database dump to a fresh local
PostgreSQL cluster. Set `GP_RECOVERY_CONFIRM_ISOLATED=1`,
`GP_BACKUP_STATE_DIR`, and `RECOVERY_ADMIN_URL`; the URL must point to the
local `postgres` database using a dedicated superuser named `gp_recovery_`
followed by 32 lowercase hexadecimal characters. Use a newly created,
dedicated cluster, stop all other writers and ensure the administrator name
does not exist in the source roles.

Some role-membership grants require the source cluster's bootstrap role to
remain the PostgreSQL bootstrap role in the destination. After independently
identifying that source role, initialize the fresh cluster with the same
bootstrap role, add the dedicated recovery administrator, and set
`RECOVERY_SOURCE_BOOTSTRAP_ROLE` to the source role name. This mode supports
lowercase ASCII letters, digits and underscores, starting with a letter or
underscore. It checks that the named role is the destination bootstrap
superuser, verifies the original backup, and omits exactly one matching
`CREATE ROLE` statement from a temporary copy of the global SQL. It refuses
missing or duplicate statements, invalid UTF-8 and global SQL larger than
64 MiB. Other
grantor arrangements and role names need separate review; the setting does not
prove that the selected name was the source bootstrap role. An abrupt process
termination can leave the temporary global SQL copy in the private state
directory; inspect and remove it before reuse.

Without that setting, the recovery administrator must be the only non-system
role, but some membership grants can fail. The checks reject several
non-pristine cluster states, but do not prove isolation or detect every
modification. The state-directory lock does not coordinate other hosts, tools
or processes.

The script validates the manifest and files before executing the global SQL.
Only restore trusted backups: a repository writer can replace both the data and
its marker, and the global SQL executes with superuser privileges. Global role
restore, database creation and database restore are separate operations. A
failure can leave roles or an incomplete database behind; do not retry into
that cluster. Inspect the failure and start again with a fresh isolated
cluster. The new `group_planner_recovery` database is owned by the recovery
administrator. Recovery initially creates it with connections disabled,
revokes default public database privileges, then enables connections for the
restore. It does not reconstruct the source database owner, database-level
grants or database settings. New logical backup manifests record the source
database name, owner, raw database ACL and database-wide and per-role database
settings for review; older manifests may lack these fields. This is not a
complete database configuration inventory and recovery does not apply the
recorded values. Review and apply required ownership, grants and settings
separately before allowing application access; do not assume privilege parity.
Set `GP_RECOVERY_RESTORE_METADATA=1` for the reviewed, opt-in replay of
captured database owner, database ACL entries and database/role settings.
The destination role and owner names must exist after global role restoration;
the replay rejects missing or system-prefixed role names and resets existing
database settings before applying the captured values. This is a privilege
reconstruction procedure, not a guarantee of full source ACL parity.
Protect the manifest as sensitive backup data: settings may contain secrets.
Role passwords are excluded from the backup and must be recovered separately.
Role export and database metadata are not coordinated with concurrent role or
database configuration changes. The global restore
uses a single transaction, so custom `CREATE TABLESPACE` statements require a
separate reviewed procedure and were not tested.

An isolated Linux rehearsal used PostgreSQL 17, Garage and a local Restic
repository with synthetic data. It recovered a verified marker and snapshot,
restored a database with a synthetic Auth.js-shaped session table and role
membership and table grant, and verified two restored icons and anonymous
denial. It rejected a non-pristine cluster. An injected database-restore
failure left roles and a database behind, and a retry into that cluster was
rejected. This was not a full application schema or sign-in test, an R2
destination test, or evidence of source database privilege parity. It used the
shared backup and recovery pipeline with local Restic, not the R2-only runner's
production configuration.

On 2026-12-27, a separate network-isolated Linux rehearsal applied the public
baseline and Prisma migrations to synthetic PostgreSQL 17 data, backed it up
to local Restic, recovered its verified marker, and compared row digests for
all 59 public tables. It also checked a restored role membership and table
grant, two application-served icons and anonymous Garage denial. The recovery
created the database without PUBLIC privileges; its owner, application CONNECT
grant and database and per-role settings did not initially match the source.
The new manifest retained those synthetic source values for review. After
explicitly restoring the fixture owner, application CONNECT grant and both
settings, those checked values matched and a new application-role connection
observed the settings. This does not establish full ACL or configuration
parity for another database.

On 2027-01-01, a separate disposable PostgreSQL 17 replay used the opt-in
metadata restoration procedure. It restored a synthetic database owned by
`fixture_owner`, granted `fixture_app` database CONNECT, denied PUBLIC CONNECT
and replayed both `statement_timeout` and `lock_timeout`. Direct queries
confirmed all five source/check values after restore. This was a focused
database-metadata rehearsal, not a full application or production rehearsal.

The recovery implementation now verifies the replay immediately after
application: the database owner, ACL grantees, grantors, privileges and grant
options, and all database-specific and per-role database settings are compared
with the manifest. ACL entries granted by a role other than the database owner
are rejected before restoration and require a separate reviewed procedure.
This does not prove complete database metadata parity. A separate disposable
PostgreSQL 17 rehearsal passed owner-granted ACL replay and the grantor-aware
comparison, and detected unexpected database and per-role settings; non-owner
grantors were rejected in preflight tests. The earlier full-schema synthetic
replay preceded these checks.

The metadata replay handles PostgreSQL 17's built-in list-quoted settings,
including `search_path`, as lists rather than single literals. A disposable
PostgreSQL 17 restore verified database and per-role lists with embedded commas,
quotes, empty elements and raw empty lists, as well as scalar settings. Other
PostgreSQL versions and extension-defined settings require separate review; this
is not evidence of full configuration parity.

On 2027-01-01, `scripts/check-standalone.mts` passed 140 of 141 tests against
disposable PostgreSQL 17 with all 15 Prisma migrations applied. The skipped test
requires the separate Garage icon-bundle rehearsal and was not relevant to the
PostgreSQL suite. Covered paths included auth/session revocation, permissions,
events and waitlists, RSVP ownership, inventory and guild bank, characters,
transfers, ships, sieges, freeholds, caravans, alliances, parties and
administration. This evidence is application acceptance in a synthetic
database, not real Discord OAuth or production acceptance.

On 2027-01-01, the repository's production Next.js build completed successfully
and repository lint passed. The build used no production credentials or
database; its missing database/Auth.js credential warnings are configuration
gaps for deployment, not build failures.

The application build and restored Auth.js database session worked against the
recovered data. An anonymous request and an outsider's character write were
denied, while a group admin's write succeeded. A direct synthetic
verified-profile sign-in callback reused the application identity; no real
Discord OAuth exchange occurred. The synthetic non-superuser application role
needed `BYPASSRLS`: with only table grants, legacy policies prevented the
profile update because this sign-in path did not set the legacy identity
context. This tests those particular application checks with a privileged
server role, not complete application authorization or RLS parity. Selecting
and reviewing the production application role remains a gate.

After restoring the database,
`scripts/restore-recovered-icons.mts` validates the archive against that
database, refuses a non-empty bucket, checks anonymous denial and restores and
verifies each icon. It requires `GP_RECOVERY_CONFIRM_ISOLATED=1`,
`RECOVERY_DATABASE_URL`, `RECOVERY_S3_ENDPOINT`, `RECOVERY_S3_ACCESS_KEY`
and `RECOVERY_S3_SECRET_KEY`, as well as `GP_BACKUP_STATE_DIR`. Those recovery
settings must describe an isolated database and a separate local Garage
`group-icons` bucket; the confirmation does not itself enforce isolation from
other local writers. Stop those writers before restoring. An upload or
interruption may leave a partially populated recovery bucket.

`plan-retention` checks every tagged pair before proposing 30-day removals.
`prune-retention` requires `GP_BACKUP_MAINTENANCE_CONFIRMED=1`, deletes
expired markers before unshared data and then verifies the repository. This
confirmation is not a distributed lock: first stop all backup, recovery,
pruning and other repository writers on every host and keep them stopped until
maintenance finishes. Unmarked snapshots are not automatically deleted.
The local lock coordinates only commands using the same state directory.

Inactive templates in `docker/systemd/` run the backup daily at 02:00 UTC,
send an immediate failure alert, and check freshness hourly. They assume the
repository is installed at `/opt/group-planner`, Node at `/usr/bin/node`, a
`group-planner-backup` account and a private state directory at
`/var/lib/group-planner/backup`. Adapt those paths and account to the approved
host before use. Install unit files as root-owned, non-executable mode `0644`;
do not enable them until configuration and destination tests are approved.
The host also needs Node 24 or later, the repository dependencies including
`tsx`, PostgreSQL client tools at least as new as the source server and the
reviewed Restic executable. The database account must be able to export the
database and required global roles.

The backup service reads `/etc/group-planner/backup.env` with these settings:

* `GP_BACKUP_STATE_DIR`: absolute, owner-only Linux directory owned by the
  service account; its space holds plaintext database and icon exports.
* `GP_BACKUP_RESTIC_BINARY`: absolute path to the reviewed Restic executable.
* `GP_BACKUP_REPOSITORY`: `s3:https://<account>.r2.cloudflarestorage.com/<bucket>/<prefix>`.
  The repository must already exist and be dedicated to this backup policy.
* `APP_DATABASE_URL`, `S3_ENDPOINT`, `S3_REGION=garage`,
  `S3_BUCKET=group-icons`, `S3_ACCESS_KEY`, and `S3_SECRET_KEY`: the local
  source database and private Garage bucket.
* `GP_BACKUP_MIN_FREE_BYTES`: positive minimum available state-directory space.

The alert services read a separate `/etc/group-planner/backup-alert.env`:
`BACKUP_SUCCESS_MARKER` points to `daily-last-success.json` in the state
directory, `BACKUP_MONITOR_MAX_AGE_SECONDS` supplies the approved freshness
limit, and `BACKUP_ALERT_FORMAT=discord` and
`BACKUP_ALERT_ALLOW_DISCORD=1` enable the approved webhook. Protect both
environment files as secrets; do not put their contents in source control. The
three units also load `/etc/group-planner/secrets/backup-secrets.env`, which
contains the Restic password, R2 keys and `BACKUP_ALERT_URL`. The system
manager reads this file; it must not be readable by other host users.
The immediate failure notifier and freshness monitor exit nonzero on failure,
including failed alert delivery. An independent host-down or missed-timer
alert is still needed: a stopped host cannot send its own notification.

The local rehearsal tests the shared pipeline with synthetic PostgreSQL,
Garage and Restic destinations. The Linux entry point, inactive units, actual
R2 permissions, production-sized workload and real Discord route require
destination-specific validation before this is a production recovery plan.
The runner's local lock can remain after a crash; confirm that no operation
is running before an operator removes a stale lock. Secure or remove any
plaintext stage left by an interrupted process.

#### Prepared secret provisioning

The manually triggered `.github/workflows/provision-backup-secrets.yml` is
disabled unless the repository variable `GP_BACKUP_SECRETS_PROVISIONING_ENABLED`
is explicitly set to `true`. Its job accepts only `main` and uses the GitHub
`Production` environment. On 2027-01-01, the environment was configured and
verified to require approval from `@homotechsual`, restrict deployment to
`main`, and disallow administrator bypass. Self-approval is allowed, so this
is not an independent review. The workflow's own branch check and variable
are not substitutes for those GitHub protections. Do not enable or run the
workflow merely because it exists.

The workflow expects the four named backup secrets in `Production`, plus a
dedicated `GP_BACKUP_SSH_PRIVATE_KEY` and independently verified
`GP_BACKUP_SSH_KNOWN_HOSTS`. It sends the values over pinned-host-key SSH to
`group-planner-backup-provision@host.groupplanner.app`; it does not print them.
The installed host setup comprises:

* A dedicated SSH account and key restricted to the forced command below,
  with no password login, forwarding, PTY or other interactive access. The
  account must not share development deployment credentials.
* A root-owned, non-user-writable receiver installed as
  `/usr/local/lib/group-planner/receive-backup-secrets.py`, copied from
  `scripts/receive-backup-secrets.py`, with root-controlled parent directories
  and SSH authorization files. The authorized key must force
  `/usr/bin/python3 /usr/local/lib/group-planner/receive-backup-secrets.py`
  and use OpenSSH `restrict`; verify the installed SSH configuration actually
  enforces those restrictions.
* A root-controlled `/etc/group-planner` parent and a
  `/etc/group-planner/secrets` directory owned by the receiver account with
  mode `0700`. The receiver creates one mode-`0600` environment file. It
  refuses to overwrite an existing file, so a rerun or rotation requires a
  separate reviewed procedure; never replace the Restic password without
  preserving access to existing backups.

On 2027-01-01 the dedicated account, receiver and private directory were
installed. A disposable SSH key and synthetic values verified delivery,
arbitrary-command and port-forwarding denial, file ownership and mode, and
no-overwrite behavior; the temporary key and fixture were removed. A separate
dedicated CI key was then installed and tested with synthetic values, and its
private key and the verified host public key were stored in the protected
GitHub environment. The account password is locked and the authorized key is
restricted. No backup secret environment file exists on the host. The actual
GitHub-to-host path, systemd environment parsing and backup secret values
remain untested. Do not enable or run the workflow until those checks and host
configuration are reviewed.

Run the disposable rehearsal on Windows with PowerShell 7, PostgreSQL 17
client tools, Node, Yarn, Docker Desktop's local Linux engine and the pinned
Garage, PostgreSQL and Alpine images already cached:

```powershell
.\scripts\rehearse-garage-recovery.ps1
```

To include the optional Restic test, set `GP_RESTIC_REHEARSAL_BINARY` to the
absolute path of a locally supplied Windows Restic executable before running
the same command. The default rehearsal does not require Restic.

For the optional R2 leg, also set `GP_R2_REHEARSAL` to `1` and provide
`GP_R2_TEST_ACCOUNT_ID`, `GP_R2_TEST_BUCKET`, `GP_R2_TEST_ACCESS_KEY` and
`GP_R2_TEST_SECRET_KEY` in the process environment. Use a dedicated test bucket
and credentials only; never put credential values in this document or source
control. The R2 leg creates a unique repository prefix, deletes only its own
objects and aborts its own incomplete multipart uploads, then verifies both
listings are empty. It does not configure production storage.

The script uses generated credentials, random loopback ports and new containers
and anonymous volumes. It does not pull images or touch existing containers.
It cleans up its own containers, volumes and synthetic temporary files; a
cleanup failure reports the affected resources. The capacity thresholds and
one-hour backup age inside the rehearsal are fixture values, not production
recommendations. It does not connect to a production database or read its dump.

`scripts/check-storage-readiness.mts` checks an HTTPS S3 endpoint's live TLS
certificate expiry, authenticated object access and anonymous denial. The
local Garage overlay is HTTP, so a separate HTTPS endpoint is needed to run it
against Garage. TLS trust, hostname verification, certificate-expiry
thresholds, credentials, missing objects and anonymous exposure passed or
failed as expected against a local HTTPS fixture. This does not verify a
configured Garage TLS deployment or any production endpoint.

`scripts/check-garage-capacity.mts` checks Garage's authenticated Prometheus
`garage_local_disk_avail` metrics for both data and metadata. It requires
`GARAGE_METRICS_URL`, `GARAGE_METRICS_TOKEN`, `GARAGE_MIN_DATA_FREE_BYTES` and
`GARAGE_MIN_META_FREE_BYTES`. Plain HTTP is allowed only on loopback; remote
metrics require HTTPS. The disposable Garage instance denied anonymous metrics
and passed both normal and deliberately impossible capacity thresholds. The
existing Garage overlay does not enable its admin or metrics API. If metrics are
enabled later, require a token, restrict network access and protect transport;
do not expose the admin endpoint publicly.

`scripts/check-backup-readiness.mts` checks the rehearsal's completed
`manifest.json`, the hashes and lengths of its required `globals.sql`,
`database.dump` and `garage.tar` files for the physical fixture, or
`icons.json` instead of `garage.tar` for the logical export, plus backup age
and free space at a selected filesystem path. Set `BACKUP_DIRECTORY`, `BACKUP_CAPACITY_PATH`,
`BACKUP_MAX_AGE_SECONDS` and `BACKUP_MIN_FREE_BYTES`; no thresholds are
defaulted. Tests covered stale, incomplete and corrupted backups and low
capacity. The selected filesystem is not automatically Garage's data or
metadata volume. The checker is not a backup scheduler or proof of a
consistent, authentic or restorable backup.

These checks and `scripts/check-backup-monitor.mts` return a failure exit on
invalid configuration, failed checks or failed alert delivery. The freshness
monitor can POST either its event JSON or Discord-compatible `content` payload
to a loopback HTTP test sink or, with explicit opt-in, an HTTPS Discord webhook;
a non-2xx response (including a simulated Discord 429) makes the check fail.
Tests exercised stale and missing
markers, invalid data, low capacity, expired certificates and alert rejection.
The tests prove that a scheduler could observe a nonzero result and that the
local mock receives a payload. The prepared systemd units are not installed;
no heartbeat or operator destination has been configured. No failure has been
shown to reach an operator. Before production, test the selected Discord
webhook end to end and arrange independent alerts when the host or timer stops.
Capacity limits and recovery targets remain to be set for that deployment.

#### Read-only adoption evidence

`scripts/check-adoption-schema.mts` captures or compares a hash of the public
schema dump, PostgreSQL and `pg_dump` versions, installed extensions and the
exact local Prisma migration files. Set `ADOPTION_DATABASE_URL` and use:

```powershell
node --import tsx scripts\check-adoption-schema.mts --capture .backups\reviewed-schema.json
node --import tsx scripts\check-adoption-schema.mts --compare .backups\reviewed-schema.json
```

The reference must come from the specific snapshot whose adoption plan was
reviewed; preserve and protect it against modification. The command only reads
the database and never adopts or applies migrations. A mismatch fails closed;
an exact match is not proof of safe adoption. The dump excludes ownership and
ACLs, and this check does not verify data, external dependencies or function
privileges. Review those separately and confirm the current live source schema
and data after the write freeze. Schema dumps can vary between PostgreSQL
versions or providers; differences require investigation, not an override.
Remote connections require certificate-verified TLS; custom CA configuration
must be supplied to both Node and `pg_dump`.

A read-only comparison of the local snapshot-derived working schema matched its
own captured evidence and rejected a different local schema. The earlier
file-based restore exercise remains the recovery evidence for that snapshot;
this comparison does not replace a destination-specific recovery drill.

On 5 December 2026, the disposable migration-readiness rehearsal started with
fresh local PostgreSQL and Garage containers. It installed the public baseline,
ran read-only adoption comparison including intentional schema-drift detection,
marked that baseline applied only in the disposable database, and successfully
deployed the remaining 14 Prisma migrations. The Garage icon-transfer test
imported a synthetic checksummed bundle, verified collision, privacy,
conditional-write and exclusive-writer behavior, then served the imported bytes
through the application icon service. A separate fresh PostgreSQL/Garage
restore verified the synthetic schema, roles, Auth.js rows, application
records, icon bytes and anonymous object denial. All created containers,
anonymous volumes and temporary fixture files were cleaned.

This rehearsal proves the tested baseline and migrations work against this
synthetic empty destination; it does not prove that the current production
snapshot can safely adopt that baseline or apply all 14 migrations. Production
schema and permissions must be compared against a reviewed, current snapshot,
and any drift or pre-existing migration must be investigated before a
production-specific adoption plan. No production source, destination, credentials,
or services were accessed or changed.

#### Portable icon transfer workflow

The first implementation exports a checksummed bundle from the local database
snapshot and selected public Supabase Storage bucket, then imports it into the
disposable `group_planner_rehearsal_validation` or
`group_planner_icon_transfer_validation` database and local Garage. The
original `--plan` and `--import` commands still reject non-local targets.
The separate `--plan-destination` and `--import-destination` commands accept
provider-neutral PostgreSQL and path-style S3-compatible destinations with
explicit review and additional safeguards. Source reads and bundle creation
must finish before destination writes begin.

With `ICON_TRANSFER_DATABASE_URL`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`,
`S3_ACCESS_KEY` and `S3_SECRET_KEY` configured, first run:

```powershell
node --import tsx scripts\transfer-group-icons.mts --plan-destination .backups\icon-bundle
```

Review the displayed database, endpoint, bucket and bundle inventory. Only
after separate destination-write approval, set `ICON_TRANSFER_APPROVAL` to
the displayed digest and run the same command with `--import-destination`.
The digest binds the destination and manifest, but is not an authorization
system. Remote PostgreSQL requires `sslmode=verify-full` and an actually
encrypted connection; remote S3 endpoints require HTTPS. Source Supabase
endpoints are rejected. Local destinations must be approved disposable
database and storage pairs. Review DNS, credentials and provider isolation:
hostname checks cannot identify an alias pointing back to the source.

The destination importer checks conditional `If-None-Match` and `If-Match`
behaviour with harmless temporary objects before touching icon keys. For each
icon it checks anonymous access using a harmless probe at the intended key
before conditionally replacing it with the icon, verifies bytes and content
type, checks anonymous denial again, then conditionally updates the database.
It refuses collisions and retains objects or probes after uncertain failures
for inspection. These checks do not prove complete bucket policy, encryption,
access controls for other principals or safety against concurrent policy
changes. Freeze writes and bucket-policy changes throughout the transfer.

The pinned Garage v2.3.0 image ignores `If-None-Match`, so the generic
destination importer still fails closed. For Garage, use the separate
`--plan-garage-destination` and `--import-garage-destination` modes. Review the
Garage-specific approval digest, then set `ICON_TRANSFER_EXCLUSIVE_BUCKET` to
the exact destination bucket name as an explicit acknowledgement before import.
The digest for the generic mode cannot approve Garage mode.

```powershell
node --import tsx scripts\transfer-group-icons.mts --plan-garage-destination .backups\icon-bundle
# After review and establishing isolation:
$env:ICON_TRANSFER_APPROVAL = 'REPLACE_WITH_GARAGE_PLAN_DIGEST'
$env:ICON_TRANSFER_EXCLUSIVE_BUCKET = $env:S3_BUCKET
node --import tsx scripts\transfer-group-icons.mts --import-garage-destination .backups\icon-bundle
```

**Garage import requires a genuinely exclusive bucket writer window.** Use a
new private bucket; stop the app, all other importers, jobs and administrative
writes, and prevent any other credential or process from writing or changing
the bucket policy until the import has finished. Use a direct PostgreSQL
connection, not a transaction-pooling proxy. The importer takes a session
advisory lock in the destination database and checks it before writes, so
Garage imports using that same database cannot run simultaneously. The lock
cannot stop the app, the generic importer, other databases, independent S3
clients, or an in-flight write after a lost connection. The environment
acknowledgement does not enforce isolation. If exclusive access cannot be
established and maintained, do not use this mode.

Within that window the importer checks for an existing object before writing,
refuses unexpected collisions, verifies a harmless privacy probe before
uploading the icon, checks read-back and anonymous denial, and updates the
database only if the previous reference still matches. Probes and completed
objects are retained for safe retry. An interrupted or uncertain write must
be reconciled before resuming; never delete a possibly referenced object.
These checks do not replace bucket-policy review or prevent other writers.
The original local-only importer remains available for Garage rehearsals.

On 2026-12-03, the pinned Garage image and a fresh disposable PostgreSQL
database passed synthetic import, collision, retained-probe and completed-object
retries, simultaneous importer attempts, anonymous denial and application
read-back tests. A simulated public bucket was refused before icon upload.
This tests cooperating importers and the isolated fixture, not exclusivity
against arbitrary S3 clients or any real destination.

1. Freeze source writes, including icon uploads, and ensure the database
   snapshot and icon references describe the same point in time. Export source
   icon bytes and content types into a protected bundle. Its manifest records
   checksums, object keys, URL hashes and unchanged/external references without
   copying full legacy URLs. Source reads finish before import writes begin.
2. Verify the complete bundle and exact destination group-icon inventory
   before any writes. Upload objects, verify bytes and content types by reading
   them back, then conditionally update group references. The deterministic
   object key and conditional update make retries idempotent. Uncertain update
   outcomes retain objects for reconciliation; no automatic deletion risks
   removing an object that may now be referenced.
3. Verify every reference resolves to the intended private object and anonymous
   access is denied. Retain the protected bundle and evidence according to an
   approved policy. Add and rehearse adapters for each selected managed or
   self-hosted destination without relaxing local guards in the rehearsal tool.

The synthetic bundle and local Garage/PostgreSQL import have regression
coverage. On 2026-12-01, the production Supabase Storage source was read-only
exported against one legacy icon reference from a local production-mirror
snapshot. A dedicated disposable database was cloned from the pristine mirror;
the transfer bundle contained one 210,237-byte PNG. Import verified the
destination bytes and content type through both S3 read-back and the actual
application icon service. A repeat import verified the existing object and
reference without copying again, and an anonymous object-store request was
denied (HTTP 403). No writes were issued to production or the mirror.

This validates one icon from one snapshot, not a complete migration or
cutover. The source database was a local snapshot, not a coordinated live
production write freeze; production adapters and infrastructure-specific
backup/restore drills remain cutover blockers. Bundles contain private
application data and require protected storage.

#### Cutover checklist

The Supabase compatibility API creates groups using migration
`029_atomic_group_creation.sql`. Apply and verify that migration before
deploying this API to any Supabase-backed environment. It is not applied by
the standalone Prisma migration runner; do not make a live database change
without separate approval.

The reconciliation worktree scopes both bank backends by game. Legacy resource,
currency and fulfilment mutations use the service-only transactional RPC in
Supabase migration 028; it also revokes direct client bank writes and the older
bank mutation RPCs, which could bypass API permissions. Deploy that migration
and the API together under a coordinated bank-write pause: either ordering
temporarily breaks bank writes from an old or new client. Confirm the live
service role's schema usage and table privileges before deployment; the local
snapshot was restored without source ACLs.

Migration 028 and its permission, rollback and scope tests were exercised on a
separate production-snapshot clone with local service-role schema usage granted
only within the test transaction. The 57 application table digests remained
unchanged; the clone gained one migration-history entry. This is not a
production-snapshot Prisma adoption procedure: the snapshot already contains
the bank schema, migration 013 cannot be applied to it blindly, and other
standalone migrations may conflict with newer production objects.

1. Select the destination database and object store, owners, secret handling,
   monitoring, backup retention and recovery targets. The single-node Garage
   example has no redundancy and is for rehearsal, not production.
2. Freeze writes and jobs. Capture a consistent database export to a protected
   file, finish source reads and disconnect before any destination writes.
   Record table digests, constraints, identities and source icon inventory.
3. Restore into an empty destination, validate the actual schema before
   adopting any Prisma baseline, apply subsequent migrations, verify
   permissions, identities, counts and representative domain reads.
4. Copy source icons to the destination with a reviewed production-capable
   procedure. The original local-only importer rejects non-local destinations;
   use the separate reviewed-destination path only after its provider and
   recovery procedures have been validated.
   Verify object bytes, content types, private access and database references.
   If a local migration reports an uncertain database update, it retains the
   uploaded object: inspect its logged key and the group reference before
   retrying or removing it.
5. Prepare a v2-built image, Discord OAuth configuration, separate database,
   storage and scheduler credentials, and controlled notification destinations.
   Verify recovery and perform signed end-to-end testing before switching.
6. Require explicit cutover approval and a documented go/no-go decision. Keep
   outbound jobs disabled until destinations and inherited queues are reviewed.
   Enable only the approved jobs and monitor errors, queues and storage.
7. Rollback is not a simple flag flip after standalone writes: the old database
   will be stale. Stop writes and delivery, assess divergent changes and
   reconcile or accept an explicitly approved recovery point before returning
   traffic to the legacy deployment. Preserve backups and evidence; never
   silently discard standalone writes.

Backups contain private application data, webhook destinations and potentially
session material. Protect and retain them securely; validate a clean restore
and coordinate database and object-store snapshots under a write freeze. The
local object export copied bytes and content type only, not bucket-level
settings or credentials. A production backup design must cover all required
metadata, encryption, off-site copies, restoration and retention.

### Local PostgreSQL 16 to 17 upgrade

The local `docker-compose.stack.yml` now uses PostgreSQL 17. PostgreSQL cannot
read a version 16 data directory with a version 17 server. Do not delete the
old volume, run `down --volumes`, or start the 17 database against that volume.
The standalone baseline itself requires PostgreSQL 17.

For the default **local development** stack, use a dump and restore into a new
volume. This procedure restores application data as the local `postgres` user
without source owners or grants; it is not a production migration or a
procedure for a database with custom roles or ACLs.

1. Stop the local app and any other writers. With the old PostgreSQL 16
   container still running, make a custom-format dump to a protected location:

   ```powershell
   $dumpPath = 'C:\protected\gp16-upgrade.dump' # Choose a private path outside the repository.
   docker exec group-planner-db pg_dump -U postgres -Fc -f /tmp/gp16-upgrade.dump group_planner
   docker cp group-planner-db:/tmp/gp16-upgrade.dump $dumpPath
   ```

   Stop if either command fails. Verify the copied dump before removing the
   temporary file from the old container. Keep the dump private, preserve the
   old volume and take an independent backup before continuing.
2. Stop the old database container without deleting its volume. Create an
   override file, `docker-compose.stack.pg17.local.yml`, with the following
   contents. Confirm the named destination volume does not already exist:

   ```yaml
   volumes:
     group_planner_db_data:
       name: guild-planner-stack_group_planner_db_data_pg17
   ```

3. Using both the stack file and override, start **only** the database service.
   Wait until it is healthy, copy the dump into the new container, and restore:

   ```powershell
   docker compose -f docker-compose.stack.yml -f docker-compose.stack.pg17.local.yml up -d --wait db
   docker cp $dumpPath group-planner-db:/tmp/gp16-upgrade.dump
   docker exec group-planner-db pg_restore -U postgres -d group_planner --exit-on-error --no-owner --no-acl /tmp/gp16-upgrade.dump
   ```

   Stop immediately if any command fails; do not start the app. Remove the
   temporary container files only after verifying the copy and restore.
4. Verify the restored data and migration history before starting the app or
   applying migrations. Do not apply a baseline blindly to an existing schema.
   Keep the dump and old volume until the restored instance is verified; always
   include the override in subsequent Compose commands. Decide separately how
   long to retain and securely dispose of the dump.

### Current-data migration rehearsal

On 2026-12-12, an authorised, certificate-verified read-only production
connection captured a public-schema archive and the icon references from the
same database snapshot. One referenced icon was downloaded and checksummed.
The source was not frozen, so object bytes cannot be proved to represent the
database snapshot's exact point in time. The archive excludes Supabase Auth
users and sessions, and does not restore source ownership or ACLs; it is not
a complete production recovery backup.

The archive and icon bundle were transferred to a separate, access-restricted
host directory. A fresh PostgreSQL container on an internal-only network
restored all 58 public tables with matching counts and digests and validated
constraints. Its schema-only archive matched the earlier rehearsed snapshot;
the legacy migration-history and resource-catalog digests also matched.
On a separate clone, the reviewed baseline and three equivalent legacy
migrations were marked applied, the remaining 11 migrations completed, and
Prisma reported no model differences.

Read-only application checks passed for 25 profiles and one group; permission
service consistency passed for 23 memberships, including two trial members.
A separate private Garage bucket imported the captured icon, verified its
bytes and application service read-back, passed an idempotent retry, and denied
anonymous object access. An isolated app verified the homepage, anonymous
session and icon HTTP route. A temporary synthetic session linked to a captured
member also verified authenticated group reads and anonymous denial; it did
not test interactive Discord OAuth. No outbound jobs were enabled, and no
production writes or cutover were performed.

The capture and results are preliminary: this does not prove live source
permissions, coordinated object consistency, Supabase Auth migration, real
OAuth, production backup recovery, or rollback. A final cutover still requires
a fresh coordinated post-freeze capture and explicit approval.

1. Obtain an authorised, protected current database export and matching icon
   inventory. Finish source reads and disconnect before destination writes.
   A preliminary rehearsal need not freeze production, but only a coordinated
   post-freeze export can serve as the final cutover input.
2. Restore to a separate access-restricted development database on the host;
   never overwrite an existing development database without agreement. Disable
   outbound notifications, jobs and external integrations. Treat the copy,
   access and any exported files as production-sensitive.
3. Compare the actual schema, constraints, migration history, identities and
   permissions. Determine baseline adoption from that snapshot, not the
   historical December mapping. Rehearse the subsequent migrations and check
   representative application reads and writes.
4. Import icons into a separate private bucket using the exclusive-writer
   procedure above; verify inventories, bytes, references and anonymous denial.
   Review failures and repeat the rehearsal before planning the cutover.

### Production-hosting preparation

On 2027-01-01 a read-only host check reported 2 CPUs, 3.7 GiB total memory,
about 2.3 GiB available memory, no swap, and about 46.9 GiB available on the
shared filesystem for `/`, `/opt` and `/var`. This is a point-in-time
observation, not proof of capacity for production, backup staging or recovery.

1. The operator chose the existing host. Review its capacity and the impact of
   running development and production on it. Define separate production Compose resources, database,
   storage, credentials, networks and restricted deployment permissions.
2. Configure firewall, DNS, HTTPS and certificate renewal and production
   Discord OAuth. The current live site uses a different domain; verify its
   routing remains unchanged until an approved switch.
3. Implement and test scheduled encrypted PostgreSQL, role and Garage backups
   to a separate R2 bucket, including daily operation, 30-day retention and
   isolated recovery. Agree independent recovery of the encryption password
   and access credentials before relying on them.
4. Agree capacity and backup-age thresholds. Test readiness, certificate
   expiry, capacity, backup freshness and actual Discord alert delivery.
5. Document and rehearse cutover and forward recovery. Freeze source writes, capture a
   fresh coordinated export and inventory, migrate and verify, then require
   explicit approval before switching traffic. After standalone writes, restore
   standalone from a verified backup rather than switching directly to the
   outdated Supabase database; the last backup determines potential data loss.

## Next Actions

Production-readiness inventory on 2026-12-05 found a GitHub `Production`
environment but no repository or environment secret names and no backup or
deployment workflow. The only available database evidence is the historical
2026-12-01 snapshot at that time. The preliminary 2026-12-12 public-schema and
icon capture above is newer but was not taken under a write freeze. No GitHub
settings, secrets, workflows, production bucket or alert destination were
created or changed during that inventory. For planning only, propose alerting when
the last verified backup is older than 36 hours or local backup/Garage free
space is below 10 GiB. These thresholds are not operator-approved or configured.

1. **Garage destination isolation:** Before any destination import, establish
   and verify the exclusive bucket writer window described above. If this
   cannot be done, the Garage import mode is not safe to use. Do not configure
   production without approval.
2. **Backup and recovery:** Configure nothing yet. The operator named the
   separate production R2 bucket and the four GitHub `Production` secret
   names, and reports the Restic password is stored in Keeper. Review the
   prepared workflow and obtain approval before enabling it or testing backup,
   30-day pruning and isolated restore against the actual destination.
   RTO remains deferred.
3. **Monitoring:** Choose capacity and freshness thresholds, then test the
   Discord webhook delivery path and missed-run alerts with a disposable
   endpoint before configuring any production schedule or alert. The proposed
   thresholds above still need approval. The operator approved one real
   Discord test once the webhook secret and host are configured.
4. **Migration readiness:** Disposable baseline adoption, migration deployment,
   synthetic icon import, application reads and isolated restore are rehearsed.
   The historical 2026-12-01 snapshot's schema mapping and migration deployment
   are now validated locally, and its application data digests match. Before
   cutover, obtain a current reviewed snapshot after the planned write freeze,
   compare its schema and permissions, and investigate any drift. Then select
   and validate the approved destination and obtain explicit cutover and
   rollback approval.

> Continue through these tasks using disposable fixtures only. Do not configure
> real off-site storage, deploy, or change production. Stop and report decisions
> that require my destination, recovery targets or approval. The later operator
> decisions above select the host and recovery approach, approve the restricted
> secret receiver and one eventual Discord test, and set a 24-hour data-loss
> target. They do not approve real R2 access, source freeze, application
> deployment or cutover. RTO stays deferred.

### Cutover gate inputs

`scripts/check-cutover-gate.mts` is an operator checklist, not proof of
readiness. Its inputs are assertions: it does not verify the archive checksum,
snapshot freshness, write freeze, destination or rehearsal results. It does
not execute a cutover and cannot authorize one; it exits unsuccessfully even
when the supplied assertions are complete. Before switching traffic,
provide values through local environment variables or the GitHub Production
environment; do not place passwords or webhook URLs in source control or chat:

* the Cloudflare R2 account ID and dedicated bucket;
* the R2 credential secret names and independent Restic-password recovery path;
* an approved Discord webhook secret name and cutover alert window;
* a local post-freeze snapshot directory under `.backups`;
* evidence that source writes were frozen and destination/R2 rehearsal passed;
* real Discord OAuth acceptance and real Discord alert-test approval;
* an explicit cutover window and rollback/recovery target.

The existing 2026-12-12 snapshot is evidence of a read-only capture, not a
cutover snapshot: its capture metadata reports `coordinatedWriteFreeze: false`.
The checklist rejects its recorded lack of a coordinated write freeze; it
cannot establish whether another snapshot was taken during a freeze.
