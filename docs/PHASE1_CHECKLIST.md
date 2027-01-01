# Phase 1 Checklist - Supabase Exit

Date created: 2026-05-21

## Objective

Execute Phase 1 (abstraction seam) in a non-breaking way, with a clear PR sequence, explicit owners, and measurable acceptance criteria.

## Roles

* Owner placeholders:
  * `@auth-owner`: Auth.js and session path
  * `@api-owner`: API route and service implementation
  * `@data-owner`: Repository/ORM seam and migration mapping
  * `@qa-owner`: Test parity and rollout validation

## PR Sequence

### PR-01: Feature Flag and Scaffolding

* Target window: 2026-05-22 to 2026-05-23
* Primary owner: `@api-owner`
* Scope:
  * Add runtime flag for auth stack selection (for example `AUTH_STACK=v1|v2`).
  * Add initial server folder conventions for services/repositories.
  * Add no-op wiring in app startup/middleware paths (without switching behaviour).
* Acceptance criteria:
  * App behaviour unchanged with default flag value (`v1`).
  * Lint and tests pass.

### PR-02: Auth.js Discord Bootstrap

* Target window: 2026-05-23 to 2026-05-26
* Primary owner: `@auth-owner`
* Scope:
  * Add Auth.js route handlers and Discord provider config.
  * Implement DB session setup and session helpers.
  * Add `GET /api/auth/session` normalized response shape.
* Acceptance criteria:
  * Successful login/logout in dev with Auth.js path when flag is `v2`.
  * Session revocation test path documented and validated (`docs/PR02_AUTHJS_VALIDATION.md`).
  * Lint and tests pass.

### PR-03: Profile Read Path

* Target window: 2026-05-26 to 2026-05-27
* Primary owner: `@data-owner`
* Scope:
  * Introduce `session-service` and `user-profile-repository` seam.
  * Add `GET /api/me/profile` and map to current profile contract.
  * Keep Supabase-backed path available behind `v1` flag.
* Acceptance criteria:
  * Profile parity verified against baseline fixture data.
  * Authenticated and unauthenticated response behaviour matches expected status codes.

### PR-04: Group Permissions Read Path

* Target window: 2026-05-27 to 2026-05-29
* Primary owner: `@api-owner`
* Scope:
  * Introduce `group-permissions-service` seam.
  * Add `GET /api/groups/:groupId/permissions`.
  * Resolve role from authoritative membership data and compute effective permissions.
* Acceptance criteria:
  * Role parity for `admin|officer|member|trial|pending` matches baseline fixtures.
  * Non-member and group mismatch cases return expected status codes.

### PR-05: Client Hook Integration (First Slice)

* Target window: 2026-05-29 to 2026-06-02
* Primary owner: `@auth-owner`
* Secondary owner: `@qa-owner`
* Scope:
  * Update `useAuth` and relevant permission/profile read consumers to call new endpoints under `v2`.
  * Keep fallback to current path when `v1`.
* Acceptance criteria:
  * No functional regression in settings/admin gating surfaces.
  * Lint/tests pass and first-slice parity checklist is complete.

## Cross-PR Test Checklist

* Unit tests:
  * Session normalization and identity mapping.
  * Permission resolution matrix by role.
* Integration tests:
  * Authenticated/unauthenticated responses for all first-slice endpoints.
  * Group mismatch and non-member behaviour.
* Regression checks:
  * `yarn lint`
  * `yarn test --runInBand`

## Go/No-Go Gate for Enabling `AUTH_STACK=v2`

* Go when all are true:
  * First-slice endpoint tests pass.
  * Role/permission parity matches baseline fixture dataset.
  * No auth-related error spike during staged test window.
* No-go if any are true:
  * Privilege escalation or unexpected denials.
  * Session invalidation delay or failure.
  * Repeated 401/403 regression pattern after enabling `v2`.

## Rollback Procedure

* Immediate action:
  * Set runtime flag back to `AUTH_STACK=v1`.
* Follow-up actions:
  * Capture failing request traces and parity diff.
  * Open remediation issue(s) linked to failed gate criteria.
  * Do not run destructive schema rollback during incident response.

## Status Tracker

Status key: `[ ]` not started, `[~]` in progress, `[x]` complete.

* `[x]` PR-01 Feature flag and scaffolding
* `[x]` PR-02 Auth.js Discord bootstrap (automated runbook checks, DB session revocation, and manual Discord login/logout verification completed on 2026-05-23)
* `[x]` PR-03 Profile read path (repository seam + `GET /api/me/profile` completed; live parity sign-off validated on 2026-05-23 with authenticated v2 session and profile contract response)
* `[x]` PR-04 Group permissions read path (service seam + `GET /api/groups/:groupId/permissions` completed with role parity and non-member status coverage on 2026-05-23)
* `[x]` PR-05 Client hook integration (updated `useAuth` and permissions/profile consumers for v2 endpoint reads with v1 fallback on 2026-05-23)
* `[x]` Go/no-go gate review completed (2026-05-23)
* `[ ]` PR-06 Runtime decoupling sprint (remove priority direct Supabase client coupling and route through app-owned API services)

## Go/No-Go Review (2026-05-23)

* Decision: **Go** (ready to enable `AUTH_STACK=v2` in staged rollout)
* Evidence:
  * ✅ Lint gate passes: `yarn lint` → `LINT_EXIT=0`
  * ✅ First-slice endpoint and regression tests pass: `yarn test --runInBand --silent` → `24/24` suites, `395/395` tests, `TEST_EXIT=0`
  * ✅ Role/permission parity checks pass via automated coverage:
    * `src/server/permissions/__tests__/group-permissions-service.test.ts`
    * `src/app/api/groups/__tests__/permissions-route.test.ts`
    * `src/hooks/__tests__/usePermissions.test.ts`
* Rollout note:
  * Enable `AUTH_STACK=v2` with staged monitoring for 401/403 error patterns and session revocation behavior.

## Staged Rollout Plan (Develop -> Vercel Dev)

This repository deploys dev builds from `develop` to Vercel automatically. Use that pipeline as the rollout vehicle for `AUTH_STACK=v2`.

### Stage A: Baseline Deploy (control)

* Goal: capture a short baseline window before flipping the flag.
* Steps:
  * Confirm Vercel dev environment has `AUTH_STACK=v1`.
  * Push a no-risk `develop` commit (docs/chore is fine) to trigger a fresh dev deployment.
  * Validate baseline auth paths:
    * `GET /api/auth/session`
    * `GET /api/me/profile`
    * `GET /api/groups/:groupId/permissions`
* Exit criteria:
  * No unusual 401/403 pattern.
  * No session-loop behavior after Discord login.

### Stage B: Enable v2 in Vercel Dev

* Goal: run the first real staged rollout in the automatically deployed dev build.
* Steps:
  * Set Vercel dev env var `AUTH_STACK=v2`.
  * Redeploy `develop` (or trigger redeploy from Vercel).
  * Execute smoke tests for:
    * login/logout
    * profile load and hydration
    * role-gated pages (admin/officer/member)
    * non-member and group-mismatch paths
* Exit criteria:
  * Permission outcomes match expected role matrix.
  * No privilege escalation or unexpected denials.

### Stage C: Observe + Decide

* Goal: confirm stability before wider promotion.
* Monitoring window:
  * At least one normal dev usage cycle after deploy.
* Watch for:
  * Repeated 401/403 spikes
  * Session invalidation lag/failure
  * Endpoint regressions on first-slice routes
* Decision:
  * If stable, mark v2 as the default for next promotion path.
  * If unstable, execute rollback immediately.

### Rollback Trigger and Action

* Trigger:
  * Any observed privilege escalation, persistent 401/403 spikes, or session breakage.
* Action:
  * Set Vercel dev env var `AUTH_STACK=v1`.
  * Redeploy `develop`.
  * Capture traces and parity diffs, then open remediation issue(s).

## PR-06 Focus Checklist (Next)

* Scope owner: `@api-owner` with support from `@auth-owner` and `@qa-owner`.
* Goal: remove high-impact direct Supabase runtime coupling in client surfaces.
* Scope expansion approved: include compatibility-first internal naming normalization (`clan/guild` -> `group`) during containerized Postgres migration.

### PR-06 Tracking Table

| Slice | Status | Primary owner | Supporting owners | Evidence / notes |
| --- | --- | --- | --- | --- |
| PR-06A Runtime decoupling | In progress | `@api-owner` | `@auth-owner`, `@qa-owner` | Wave 1 target files have zero direct Supabase imports; permission, achievement, activity, citizenship, alliance, siege, freehold, caravan, guild-bank, loot, party, character transfer, subscriber resync, public recruitment/events/search, group icons, group-game configuration, FleetView/ShipsView ships, migration-banner admin status, profile reads/updates, Discord notification clients, game tracking and approved-group lookups, game-specific recruitment/ranks, and achievement sync use app APIs for both auth stacks/backends |
| PR-06B Containerized Postgres rehearsal | In progress | `@data-owner` | `@api-owner`, `@qa-owner` | Fresh PostgreSQL 17 app+db stack applied all 11 migrations; root/auth-session returned 200 and unauthenticated profile/group/permission APIs returned 401. Dummy OAuth only; signed-session smoke remains. Existing rehearsal untouched |
| PR-06C Data migration + naming compatibility | In progress | `@data-owner` | `@api-owner`, `@qa-owner` | 58 development tables copied via file with exact content parity; Prisma baseline replays into a fresh database |
| PR-06D App cutover to canonical contracts | In progress | `@api-owner` | `@auth-owner`, `@data-owner`, `@qa-owner` | Wave 1 API cutover and dual-stack request identity are implemented; broader runtime, browser/OAuth, storage, realtime, worker, and operational parity remain |

### PR-06A First Work Slice (Wave 1 - Locked)

#### Working-copy update (2026-11-16)

* A separate local working database restored from the saved production archive
  matched all 58 source-table digests before migration. After migration, 57
  data tables matched with new columns excluded, and all 88 original migration
  records remained. The current Prisma model matched and read-only identity,
  group and membership-permission checks passed on the working copy.
* A standalone migration now removes legacy-role function grants reintroduced
  by later migrations; the real PostgreSQL regression suite passes 123 tests.
* The icon dry run identified one candidate, but MinIO images could not be
  pulled and no icon was copied. The development configuration does not contain
  the production-source public key. Storage, operations and signed browser
  testing remain open. No production or mirror writes, app or worker were run.
* A separate local Garage instance now provides a private icon bucket. S3
  operations, anonymous and bucket-management denials, and persistence across
  restart passed. The real icon service also passed upload and retrieval using
  disposable PostgreSQL fixtures. The one source icon was copied to the local
  working database and Garage, with matching bytes and content type verified
  through the app service. Repeat runs found no candidates; the pristine mirror
  remains unchanged.
* A local file-based backup was restored into a separate recovery database and
  Garage bucket. All 59 public-table digests, constraints, Auth.js session
  schema and the icon served by the application matched; the recovery bucket
  denied anonymous reads. Only object bytes and content type were copied, not
  all possible S3 metadata or bucket configuration. Off-site and production
  recovery remain open.
* Standalone admin delivery now requires an explicit opt-in as well as a cron
  secret; interactive standalone webhooks require a separate opt-in and fail
  explicitly while disabled. The maintenance jobs remain disabled by default.
  Route and worker checks use stubbed delivery; review copied destinations
  before enabling either delivery path.
* No database realtime subscriptions were found in current code or the
  committed baseline. Hooks expose refresh paths but cross-session automatic
  updates are not guaranteed and need browser verification.

#### Full-exit rehearsal update (2026-11-03)

Production snapshot rehearsal (2026-12-01):

* Exported a single read-only, repeatable-read production snapshot and restored
  it to a new isolated local database after disconnecting from production.
  All 58 public tables matched by row count and content digest; constraints
  were validated. The existing production mirror was not changed.
* Independently restored the saved archive into a second local database and
  verified the same 58 table digests and constraints. The snapshot excludes
  Supabase login tables and omits the documented external auth-user foreign key.
* Copied the snapshot's one icon to local Garage using a separate working
  database. Object read-back, application service bytes, repeat import and
  anonymous-access denial passed. Storage was exported after the database
  snapshot, so this is not an atomic database-and-storage backup.
* The read-only application parity check passed for 23 profiles and one group.
  Permission-service parity remains unverified against this snapshot because
  it predates the standalone event permission columns. Signed browser/OAuth,
  operational rehearsals and a production cutover remain open.
* Baseline-adoption preflight found that the current production snapshot is
  newer than this standalone branch: it includes game-scoped guild banks and
  WoW character skills absent from the branch's Prisma model. Twelve characters
  have saved skills. The snapshot already has later SQL objects that the
  standalone migrations would attempt to create or replace. No baseline was
  marked applied and no migrations were run on the new working clone; reconcile
  the newer production features and migration history before browser testing.
* On this Windows host, `.backups` inherits broader local permissions; Unix
  file modes do not restrict its Windows ACL. The user chose to leave those
  permissions unchanged. Protect the backup location before use on a shared
  machine.

Runtime decoupling update (2026-11-15):

* Legacy browser authentication is lazy-loaded only for v1 operations. Removed
  unused direct-database auth helpers; public-events discovery now uses a server
  repository and never initializes the legacy client on PostgreSQL.
* Standalone Docker builds explicitly compile the browser auth selector as v2.
  The image build passed, and its emitted browser code was inspected to confirm
  the baked v2 selector. No application server was started.
* A new runtime-isolation gate covers 27 protected route operations with
  Supabase initialization configured to throw and all Supabase credentials
  absent. Every request returns 401 without remote or database access.
* Focused runtime regressions passed 84 tests across nine suites; the additional
  standalone API/hook batch passed 134 tests across 33 suites. These overlap
  and must not be reported as a combined unique-test total.
* Full ESLint, the production build and the full repository TypeScript check
  pass. All 89 previous test-file diagnostics were resolved without suppressing
  checks. The complete Jest run passes 151 suites and 877 tests in bounded
  batches; loot/bank ordering checks now run at the API layer.
* All 122 standalone checks pass with no skips, including real PostgreSQL
  service and migration tests in the disposable local
  `group_planner_rehearsal_validation` database, with outbound delivery stubbed.
  The expanded runner includes previously omitted migration, OAuth issuer and
  subscriber-parser checks. The icon migration skips already migrated relative
  URLs so partial copies can resume.
* Signed browser/OAuth, working-copy data/storage and operational rehearsals
  remain open. No app server, scheduler or production cutover was started.

* User confirmed the full Supabase exit, starting with local Docker Compose.
* Production authentication must not switch without a separate user approval.
* A read-only development snapshot was exported to a local archive, the source
  disconnected, then restored into a separate PostgreSQL 17 container.
* The initial development copy matched all 58 application tables by exact row
  counts and content digests; constraints were validated.
* A later user-approved read-only production snapshot was restored into the
  separate local `group_planner_production_mirror` database. All 58 tables matched
  the exported snapshot exactly; no production writes occurred. Production's
  `public.users` foreign key to `auth.users` was explicitly omitted and recorded,
  preserving account IDs without copying Supabase login tables or credentials.
* Migration 018 is integrated into the auth branch and carried forward as a new
  standalone migration without editing the existing baseline.
* Standalone profile updates, safe group discovery and permission identity
  resolution no longer require or fall back to Supabase credentials. Route and
  real PostgreSQL regression checks cover these services.
* Membership applications/approval, self/roster reads, character/profession
  CRUD and game configuration now have standalone PostgreSQL paths. Transactions
  enforce role overrides and group/owner scope, preserve a single main per
  account/game, synchronize ranks and identify audit actors. Local synthetic
  tests cover denials, concurrent writes and real database rollback.
* The v2 core hooks no longer fall back to remote Supabase after API failures.
  Ship overview reads and subscriber resync also fail explicitly without remote
  retries. Full browser/OAuth testing has not started.
* Standalone ship add/remove operations enforce the configured minimum role and
  saved permissions. Subscriber changes and monthly reconciliation are atomic;
  missing monthly data rejects changes without deleting existing perks.
* Build CRUD, copying, likes and threaded comments now use standalone PostgreSQL.
  Public/private visibility and the original Member/Officer/Admin group-build
  policy are enforced for reads and interactions. Local tests cover forged
  ownership, hidden sources, cross-build replies, idempotent/concurrent counters,
  database rollback and cascading deletion. The v2 library has no remote retry.
  Trials can create private/public builds and private copies, but cannot publish
  or browse other users' group-only builds.
* Wave 1 now routes event, membership, character, build, homepage and settings
  runtime calls through app APIs. V1 requests use validated Supabase bearer
  tokens; v2 requests use Auth.js sessions, with no cross-stack identity
  fallback. The ten Wave 1 target files have no direct `@/lib/supabase`
  imports.
* Permission reads now use the effective snapshot API for both auth stacks.
  The permissions endpoint uses the configured identity bridge and resolves
  linked legacy accounts only while the Supabase data backend is active.
  Focused hook and route coverage passes (50 tests across three suites).
* Achievement reads and progress updates now use the shared API client in
  both auth stacks. The endpoint supports legacy Supabase data and standalone
  PostgreSQL, validates group roles server-side, and resolves linked legacy
  account IDs for Auth.js identities when needed.
* Activity summaries, activity logging, and inactivity-alert acknowledgements
  now use the shared API client in both auth stacks. Legacy API reads restrict
  regular members to their own summaries; only Officers/Admins can view alerts
  or acknowledge them.
* Node-citizenship reads and mutations now use the shared API client in both
  auth stacks. Both backends enforce group membership, and mutations verify
  character ownership or Officer/Admin authority.
* Alliance reads and mutations now use the shared API client in both auth
  stacks, with server-side linked-identity, membership, leadership, and invite
  checks. Siege event and roster operations also use the API for both data
  backends; effective siege permissions and same-group character ownership are
  checked server-side.
* Freehold/building and caravan/escort/waypoint reads and mutations now use the
  shared API client in both auth stacks. Legacy API handlers enforce group
  membership, owner/creator and Officer/Admin management rights, and linked
  character ownership.
* Previous full validation passed all 148 Jest suites (969 tests) in bounded
  batches; the latest alliance, siege, freehold, and caravan slices also pass
  focused tests, lint and production build. Freehold/caravan coverage is 18
  tests across ten suites. The one-command full Jest run exceeds Node's default
  heap. `npx tsc --noEmit --pretty false` previously reported 186 diagnostics
  across 31 test files and none in runtime app/server files. The build also
  logs the existing missing `common.home` translation used by
  `src/app/events/page.tsx`.
* The isolated app+db Compose smoke used PostgreSQL 17 on configurable loopback
  port 55440 with dummy OAuth values and a fresh local database. All 11 Prisma
  migrations applied; `/` and `/api/auth/session` returned 200, while
  unauthenticated profile, group-list and permissions requests returned 401.
  Signed OAuth was not tested. The already-running PostgreSQL 17 rehearsal on
  port 55439 and its databases were left untouched; no production database
  writes occurred.
* Siege event and roster reads, signups, withdrawals and status updates use
  authenticated APIs for both data backends. Group scope, effective
  permissions, creator ownership and signup character ownership are enforced
  server-side.
* Activity summaries, activity logging and inactivity-alert acknowledgement now
  use signed PostgreSQL APIs. Members can read their own summary; Admins and
  Officers can read group activity and manage scoped alerts.
* Freehold and building reads/mutations use authenticated APIs for both data
  backends. Owners and group Officers/Admins can manage records; mutations
  validate group and owner-character scope.
* Caravan event, escort and waypoint reads/mutations use authenticated APIs
  for both data backends. Group membership, creator/Officer management and
  escort character ownership are validated server-side.
* Guild-bank reads and mutations and loot/DKP operations now use authenticated
  APIs for both data backends. Effective group permissions, configured bank
  minimum roles, and group-scoped character/siege checks are enforced
  server-side. PostgreSQL retains transactional balance, audit and bulk-award
  guarantees; the legacy Supabase path is mediated by these APIs.
* Party reads, creation, updates, deletion and roster changes now use the
  authenticated API for both data backends. Effective permissions, creator
  ownership and group-scoped character checks are enforced server-side.
* Character transfer export/import and Star Citizen subscriber-ship resync now
  use the shared authenticated API client for both auth stacks; v1 requests
  obtain their bearer token through `apiFetch`, and imports retain the
  administrator, archive, preview-token and explicit-confirmation checks.
  The combined party and character-focused validation passed 37 tests across
  11 suites.
* Node citizenship reads and owner/Officer mutations now use signed PostgreSQL
  APIs. Character/group scope, node types and stages are validated server-side.
* Alliance creation, settings, invitations, membership responses, permissions
  and departure now use signed PostgreSQL APIs with leader and group-role
  authorization plus transactional membership-capacity checks.
* A forward standalone migration moves loaner cleanup to AFTER DELETE, covering
  character/group cascades and shared loaners in real PostgreSQL tests.
  Ship maintenance is disabled by default and requires explicit enablement plus
  the cron secret. No workers or scheduler have been started.
* Main's permanent game deletion, recruitment game tagging and stale-write guards
  are integrated. New forward migrations preserve released SQL and existing
  standalone migration checksums. Standalone deletion uses the signed actor,
  archive/name confirmation and last-game protection. Local tests cover scope,
  rollback, retained untagged applications, single audit creation and races.
* Group-game reads, additions, archive changes and confirmed permanent deletion,
  FleetView and ShipsView ship overview/removal operations, and migration-banner
  admin checks now use the shared authenticated API client for both auth stacks.
  Group-game reads surface API failures instead of silently appearing
  unconfigured; both ship views validate overview data and display request
  failures without direct Supabase access. Migration status is admin-gated on
  both data backends.
* Recruitment, Discord and game-rank settings now use standalone PostgreSQL with
  field-level effective permissions. Role managers can configure ranks but
  cannot access webhooks without general settings permission. Application reviews
  use the signed reviewer and server time without creating memberships.
  V2 panels show read/write failures without remote retries or default saves.
  Local checks cover credential isolation, saved overrides, malformed input,
  atomic rollback and removed-game stale saves. Game webhook configuration
  remains on the legacy path.
* Events, announcements and member/guest RSVPs now have standalone PostgreSQL
  paths with effective permissions, scoped ownership and transactional writes.
  A dedicated RSVP-management permission defaults to Admins/Officers and is
  configurable through the standalone permission editor. Public rosters omit
  guest emails and private notes; allied registration verifies membership and
  alliance. Members and guests share an automatic FIFO eligible waitlist with
  attending-only capacity, null/zero limit handling and no eviction on reduction.
  Started/cancelled events allow withdrawal but reject other signup changes.
  Local migrations 010–011 affect only the synthetic validation database.
  The pristine mirror is unchanged; its checker reports unavailable
  current-schema permission parity explicitly rather than migrating it.
  Saved event/announcement Discord sends and delivery-log reads now use
  standalone PostgreSQL when selected. Local tests stub outbound requests; no
  app or workers have been started.
* Administrator character transfer now uses signed standalone PostgreSQL
  authorization and the preserved database preview/import transaction. Export
  size/row limits, owner mapping, stale previews, archived-game denial and
  atomic child reconciliation are covered by isolated validation tests.
* Achievement reads, derived sync and manual progress updates now use signed
  standalone APIs. Member visibility and Admin/Officer mutation permissions
  are checked server-side; existing achievement requirement types are computed
  from PostgreSQL application records.
* Site-wide and group admin-notification settings/history now use signed
  standalone APIs. Site access uses the Discord administrator allowlist; group
  access is Admin-only. Webhook URLs remain secret, and category-based queue
  skipping and notification audit records are retained. The delivery worker
  now claims from PostgreSQL with five-row `SKIP LOCKED` batches and preserves
  retry/uncertain-delivery behavior. Local worker integration tests stub all
  network delivery. Interactive webhook sends and metadata-only logs also use
  PostgreSQL in standalone mode; no cron or worker was started.
* The signed-in home page now loads approved group memberships from a signed
  PostgreSQL endpoint. Pending memberships remain excluded and creator/role
  metadata is preserved.
* Party reads and CRUD/roster mutations now use signed PostgreSQL APIs with
  effective permission checks and same-group character validation. Local tests
  cover ownership, explicit permission denials, invalid role requirements and
  roster operations.
* Rehearsed group-icon transfer from the read-only production Supabase Storage
  source using one legacy reference in the local production-mirror snapshot.
  A separate disposable database and local Garage received the 210,237-byte
  PNG; S3 and the application icon service returned matching bytes and content
  type. Repeat import confirmed idempotent resume, and anonymous object-store
  access returned HTTP 403. No production or mirror writes were issued; this
  single-object rehearsal is not a cutover migration.
* Prisma baseline migrations recreate application structures and isolated
  `authjs` session tables from scratch. Existing SQL policies, functions and
  triggers are retained explicitly rather than lost through ORM schema generation.
* Standalone services preserve existing application user IDs and custom names,
  serialize concurrent account creation, and enforce authoritative membership and
  overrides. Auth v2 rejects unresolved application identities instead of falling
  back to unrelated Auth.js UUIDs.
* Real PostgreSQL integration checks cover new/existing identities, permissions
  and immediate database-session revocation with Supabase credentials absent.
* **Still blocking app cutover:** remaining Supabase browser/server data paths,
  storage/asset migration, realtime subscriptions,
  other background workers, operational tooling and complete interactive
  OAuth/feature parity. The local foundation is not a working full-app Supabase
  replacement yet.

Wave 1 goal:

* Remove direct client Supabase imports from the highest-impact runtime surfaces first (auth/session entry points, core group hooks, events/settings/member mutation paths).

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

Wave 1 acceptance evidence:

* Direct import inventory snapshot captured on 2026-05-24:
  * Hooks: 15 direct `@/lib/supabase` imports
  * Settings components: 5 direct imports
  * App pages: 3 direct imports
  * View components: 5 direct imports
* For Wave 1 files, direct imports are removed or wrapped behind app-owned API clients.
* Parity checks pass for session/profile, group data, members, events, and settings mutation flows.
* Gates: `yarn lint`, `yarn test --runInBand --silent`.

### PR-06A: Runtime decoupling (priority hooks/surfaces)

Execution items:

1. Replace client auth/session reads with API session paths in priority surfaces.
2. Replace direct client data writes in settings/events/membership slices with API-only calls.
3. Remove obsolete direct `@/lib/supabase` imports in touched files.
4. Add or update integration tests for migrated endpoints and fallback behavior.

Acceptance gate:

* Priority surfaces no longer call `supabase.auth.*` on the client.
* Endpoint parity confirmed for migrated reads/writes.
* `yarn lint` and `yarn test --runInBand --silent` pass.

Rollback checkpoint:

* Keep `AUTH_STACK=v1|v2` fallback active.
* On regression, switch to `AUTH_STACK=v1`, redeploy, capture parity diff, and log remediation tasks.

### PR-06B: Containerized Postgres rehearsal

Execution items:

1. Validate `docker-compose.stack.yml` and `.env.stack.example` as the canonical local stack path.
2. Start app+db together and verify API smoke checks against the stack.
3. Record environment/bootstrap notes for repeatable onboarding.

Acceptance gate:

* App + DB run together via Compose with no manual patch steps.
* Smoke checks for auth/session/profile/permissions succeed.

Rollback checkpoint:

* If stack health is unstable, pause cutover work and keep runtime on current Supabase-backed paths.

### PR-06C: Data migration + naming compatibility layer

Execution items:

1. Execute file-based Supabase export/import into containerized Postgres.
2. Introduce canonical `group/groups` naming in migration target structures.
3. Add compatibility views/aliases for legacy `clan/guild` contracts used by existing app paths.
4. Validate parity with row counts, FK/unique integrity checks, and representative domain queries.

Acceptance gate:

* File-based migration runbook is repeatable end-to-end.
* Canonical names are available without breaking existing contract consumers.
* Validation checks pass for groups, members, events, permissions, and builds domains.

Rollback checkpoint:

* Rebuild target DB from prior dump snapshot.
* Keep compatibility layer active and defer canonical-only cutover until parity is restored.

### PR-06D: App cutover to canonical contracts

Execution items:

1. Migrate app reads to canonical `group` contracts first.
2. Migrate writes after read parity is stable.
3. Remove fallback usage only after staged dev burn-in succeeds.
4. Defer deletion of compatibility views/aliases to a follow-up PR after production stability window.

Acceptance gate:

* No direct `@/lib/supabase` usage remains in priority PR-06 buckets.
* `yarn build`, `yarn lint`, and `yarn test --runInBand --silent` all pass.
* Staged dev rollout shows no auth callback/session regressions and no sustained 401/403 spikes.

Rollback checkpoint:

* Re-enable compatibility contract reads/writes and `AUTH_STACK=v1` as needed.
* Record rollback trigger, failed criterion, and corrected re-entry plan before retry.

PR-06 completion criteria:

* No direct `@/lib/supabase` usage remains in priority PR-06 buckets.
* App + DB can run together in Compose for local migration/cutover rehearsal.
* Supabase data migration runbook to containerized Postgres is documented and repeatable.
* No auth callback/session regressions in staged dev rollout.
* Endpoint parity behavior documented for migrated surfaces.
