# Changelog

## \[Unreleased]

### Added

* Prepared a disabled manual backup-secret provisioning workflow and installed its restricted SSH receiver and dedicated key. Production approval and branch protections are configured; real secret delivery remains untested.
* Added an operator cutover checklist for freeze, destination, recovery, OAuth, alert and rollback assertions. It does not independently verify them or authorize a cutover.
* Verified the production Next.js build and repository lint with no production credentials or database connection.
* Repeated the standalone application acceptance suite against disposable PostgreSQL 17: 140 tests passed across migrations, authentication sessions, permissions, events, inventory, transfers and administration.
* Added opt-in replay of reviewed database ownership, ACL entries and database/role settings during isolated logical recovery. Non-owner ACL grantors require a separate procedure; all database-specific settings are checked for unexpected entries.
* Recorded the source database owner, database ACL and database-specific role settings in new logical backup manifests for reviewed opt-in replay.
* Added guarded logical PostgreSQL recovery into a fresh, isolated local cluster, including global roles and explicit refusal of a non-pristine destination. Database ownership, database-level settings and role passwords require separate review.
* Added a guarded Linux PostgreSQL and Garage backup runner for a dedicated R2 Restic repository, with verified marker and isolated icon recovery, pair-aware retention commands, opt-in Discord alerts and inactive systemd scheduling templates. Production configuration and destination-specific validation remain outstanding.
* Extended the disposable daily backup rehearsal to publish and verify an encrypted repository marker, recover its exact snapshot without the local marker, and reject unsafe recovery attempts. Bounded icon reads reject objects over 5 MiB.
* Rehearsed separate backup data and marker snapshots across a 30-day pruning boundary, exposing an orphaned-marker failure in a naive time-window policy.
* Added fixture-only, pair-aware 30-day retention planning and pruning that preserves referenced data and the newest marker, with post-prune recovery; it does not configure a production policy.
* Added direct withdrawal of an available resource from its guild-bank inventory card.
* Added a pinned development HTTPS proxy configuration for the isolated standalone deployment.
* Added commit-tagged standalone development images and an opt-in, restricted SSH deployment path. Deployment remains disabled until its isolated server configuration, credentials and HTTPS are provisioned.
* Added a loopback-only Discord-format backup alert fixture and tested rejected and rate-limited notifications.
* Exercised shared daily backup logic directly against the R2 test bucket, including wrong-password rejection, off-site marker recovery and isolated PostgreSQL and Garage restore; tested a separate synthetic 30-day Restic retention window.
* Added an opt-in synthetic R2 backup and isolated recovery leg, including a tagged marker/data retention-and-prune rehearsal, a 64 MiB transfer measurement and wrong-password marker-publication failure injection; the daily runner remains local-only.
* Added backup freshness monitoring for a missing, invalid or stale verified snapshot, initially tested with a loopback alert sink.
* Added a disposable daily backup runner that exports PostgreSQL and icons, verifies a Restic upload and restored files, and publishes only the last verified snapshot.
* Added an optional disposable Restic-to-Garage backup and isolated recovery rehearsal, including read-only restore, snapshot history and corrupted-pack detection; a separate synthetic Cloudflare R2 smoke test verified backup and exact-snapshot restore, but production key recovery remains untested.
* Added a synthetic-only authenticated-encryption and private S3 upload/download rehearsal for online backups, with isolated recovery and tamper checks.
* Added a local-only online PostgreSQL and Garage backup rehearsal using a shared database snapshot, logical icon export and isolated restore while icons are changed.
* Added a local-only synthetic PostgreSQL and Garage recovery rehearsal covering role export, coordinated backups, integrity checks, isolated restore, schema adoption and icon migration.
* Added read-only backup freshness, integrity and filesystem capacity checks, plus authenticated Garage data and metadata capacity checks. Monitoring thresholds and alert delivery require operator configuration.
* Added a read-only storage readiness command for TLS and certificate expiry, authenticated object access and anonymous HEAD and GET denial.
* Added read-only schema evidence comparisons and a reviewed-destination icon importer with TLS, conditional-write, privacy-probe and collision checks.
* Added a separate Garage icon-import mode for an isolated, quiescent bucket, with a PostgreSQL advisory lock for competing importers, collision checks, privacy probes and retry verification. Other writers must be stopped independently.
* Preserved WoW skills in standalone character reads, edits and transfers, including compatibility with older exports that omit skills.
* Restored the standalone webhook-log game guard when an imported database is missing it.
* Corrected standalone migration status to report pending Prisma migrations instead of Supabase-only migrations.
* Reconciled game-scoped bank APIs and atomic legacy resource, currency and request fulfilment. Migration `028_server_atomic_bank_operations.sql` moves legacy bank writes to the authenticated server API and disables older direct-client write paths; coordinate its deployment with the API.
* Cleared repository-wide TypeScript readiness errors in test fixtures, mocks and route calls without suppressing checks. Moved loot and guild-bank ordering regression coverage to the API layer and included omitted migration, OAuth issuer and subscriber-parser tests in standalone validation.
* Fixed icon-migration restarts failing on relative app URLs from already migrated groups.
* Fixed initial server rendering using empty translations, which caused a spurious `common.home` warning and untranslated fallback text.
* Revoked legacy-role access to standalone database functions after later migrations had reintroduced grants, and added a regression check across all public functions.
* Restricted icon-migration object writes to local storage endpoints, matching its local-only database guard.
* Added a pinned Garage S3-compatible local storage option for standalone icon migration and uploads.
* Made standalone admin-notification delivery explicitly opt-in, preventing a shared cron secret from unintentionally enabling copied notification queues.
* Made standalone interactive Discord webhooks explicitly opt-in, preventing copied event, welcome and test destinations from sending during rehearsal.
* Corrected the example icon-migration source URL to match its selected development project and validation rules.
* Retained uploaded icons when a migration database update has an uncertain outcome, avoiding broken references after an interrupted connection.
* Added a checksummed, restart-safe group-icon transfer bundle and a disposable-database/local-Garage importer with end-to-end regression coverage.
* Added a dedicated local icon-transfer validation database target and verification through the application icon-serving service.
* Rehearsed a read-only production icon export into isolated local PostgreSQL and Garage, verifying private object access, application-served bytes and idempotent re-import.
* Added separate local production snapshot and icon-transfer database targets for rehearsal without overwriting the pristine production mirror.
* Rehearsed a consistent production database export, independent local recovery and icon transfer, with the remaining storage and permission-parity limitations recorded.
* Isolated legacy browser authentication behind lazy loading, removed unused direct-database auth helpers, and moved public-events group discovery behind a server repository. Standalone container builds now compile the browser Auth.js selector as v2 instead of relying on runtime-only public environment variables.
* Added standalone PostgreSQL events, announcements and member/guest signups with a shared automatic waitlist. Attending alone consumes capacity; eligible entries are promoted in signup order across role and total limits, while reductions never evict existing attendees. Started/cancelled events permit withdrawal but no new or changed signups.
* Added a separate, configurable RSVP-management permission, granted to Admins and Officers by default, plus standalone permission-editor reads and atomic writes. Event edit/delete permissions no longer grant v2 roster management. Public rosters omit private notes and guest emails; allied guest registration verifies the signed membership and alliance.
* Moved administrator character export and preview/confirmed import onto the standalone PostgreSQL path. The Auth.js identity, destination group/game and admin role are verified server-side; imports retain the transaction-backed stale-preview check and owner/child reconciliation without Supabase credentials.
* Moved achievement reads, officer/admin sync and manual progress updates to signed standalone PostgreSQL APIs. Achievement calculations use the application's member, profession, siege, bank, caravan, event and activity records; members can view progress, while only Admins/Officers can sync or edit it.
* Moved site-wide and group admin-notification settings, history and the authenticated delivery worker to standalone PostgreSQL. Queue claims remain capped at five with row-lock skipping, five-minute interrupted-claim uncertainty, category suppression, rate-limit retries and private webhook destinations; delivery is verified locally with outbound requests stubbed.
* Moved authenticated Discord webhook sends, saved event/announcement notifications and admin-only webhook-log reads to standalone PostgreSQL. Delivery audit records remain metadata-only; local tests stub every outbound Discord request.
* Added standalone PostgreSQL recruitment, Discord and game-rank settings with effective field-level permissions, validated atomic updates and signed application reviews. The v2 settings panels report API failures without Supabase retries; stale saves cannot restore deleted-game settings.
* Routed game-specific recruitment and rank settings plus achievement sync through shared authenticated APIs for both auth stacks.
* Routed group-game configuration and FleetView ship overview/add/remove operations through the shared authenticated API client for both auth stacks.
* Routed ShipsView ship reads/removals and the migration-banner admin check through authenticated APIs for both auth stacks; legacy migration status now requires an administrator membership.
* Moved the signed-in home page's approved-group listing to the standalone PostgreSQL API, preserving role/creator data and excluding pending memberships.
* Moved party creation, editing, deletion, roster assignment and confirmation to signed PostgreSQL APIs. Effective party permissions and same-group character checks are enforced server-side.
* Routed siege event and roster reads and mutations through authenticated APIs for both data backends. Effective permissions, creator ownership, and same-group character ownership are verified server-side; v1 requests retain validated Supabase bearer authentication.
* Moved activity summaries, inactivity alerts, activity logging and alert acknowledgements to signed PostgreSQL APIs. Members see only their own summaries; only Admins and Officers can view group activity and manage alerts.
* Routed freehold and building reads and mutations through authenticated APIs for both data backends. Owners and group Officers/Admins can manage records; group and character ownership are verified server-side.
* Routed caravan event, escort and waypoint reads and mutations through authenticated APIs for both data backends. Group access, creator/officer management and same-group escort-character ownership are enforced server-side.
* Moved node citizenship reads and mutations to signed standalone PostgreSQL APIs. Group membership controls reads; character ownership or Officer/Admin status is required to set or remove citizenships.
* Routed alliance reads and all alliance mutations through the authenticated API for both data backends. PostgreSQL operations retain transactional permission and capacity checks; Supabase requests resolve linked identities and enforce group, leader, invite, and membership permissions server-side.
* Routed guild bank reads, settings, inventory/gold transactions and resource requests through authenticated APIs for both data backends. Effective permissions and configured minimum roles are enforced server-side; PostgreSQL transactions keep inventory, gold, audit and request-fulfilment changes atomic.
* Routed loot-system reads, DKP balances, loot history and distribution through authenticated APIs for both data backends. Admin/Officer checks and group-scoped characters and siege events are enforced server-side; PostgreSQL transactions retain atomic DKP audit entries and all-or-nothing bulk awards.
* Routed party reads, management and roster operations through the shared authenticated API for both data backends. Effective party permissions, creator ownership, and same-group character checks are enforced server-side; v1 requests retain bearer-token authentication.
* Added standalone group-icon uploads backed by private MinIO/S3-compatible storage. Signed uploads enforce effective settings permissions and validate image type and size; public icon reads are served by the app without exposing object-store credentials. Both auth stacks now upload through an app API, with legacy storage permissions enforced server-side.
* Moved public group profile summaries and recruitment applications to standalone PostgreSQL. Public summaries expose only selected group fields and counts; application submissions validate content, public/recruitment state and enabled games. Both auth stacks now submit through the app API, which preserves these checks on PostgreSQL and Supabase backends.
* Routed group-specific public-event reads and public group searches through app APIs for both auth stacks and data backends.
* Routed game tracking and approved-group lookups through authenticated APIs for both auth stacks and data backends; endpoints derive the user from the authenticated request rather than accepting a client-supplied ID.
* Routed profile reads/updates and Discord notification clients through the shared authenticated API transport, removing direct browser Supabase session/profile access from those paths.
* Removed unreferenced Supabase-only character lookup and game-validation helpers.
* Prepared the local exit-rehearsal stack to use PostgreSQL, Auth.js sessions and private MinIO icon storage; local stack secrets are ignored by Git, and the production image includes Prisma migrations for stack bootstrap.
* Added a dry-run-first utility for copying legacy Supabase group icons into private S3-compatible storage on a local working database.
* Added opt-in standalone PostgreSQL support to the scheduled achievements sync, protected by an explicit enable flag and constant-time cron-secret validation.
* Moved group creation and creator-admin membership setup to an authenticated, transactional PostgreSQL API; group lookup and creation clients now use app APIs for both auth stacks.
* Restored membership-approval welcome notifications in standalone mode; delivery attempts use the PostgreSQL webhook audit log and cannot undo a completed approval.
* Added standalone PostgreSQL build creation, editing, deletion, copying, likes and threaded comments. Public/private visibility and the original Member/Officer/Admin group-build policy are enforced on every operation; likes and copy counts are transactional.
* Added standalone PostgreSQL ship overviews, authorized hangar add/remove operations and atomic subscriber tier/perk reconciliation. Missing monthly data rejects subscriber changes without partial saves; standalone ship maintenance is disabled by default and requires explicit enablement plus cron authentication.
* Added standalone PostgreSQL membership applications, approval and role management, character CRUD, profession ranks and game configuration, with signed-session authorization and transactional main-character/rank updates. Local integration tests cover role overrides, cross-group denial, rollback and concurrent mains; subscriber ship changes remain explicitly unavailable in standalone mode.
* Added an explicitly selected, read-only production application-data snapshot for isolated local PostgreSQL testing, with exact content validation and a recorded removal of the Supabase auth user foreign key. Production login credentials and sessions are not copied.
* Added a local-only standalone PostgreSQL rehearsal with read-only development export, separate restore, and exact table/content validation; introduced a Prisma baseline preserving application IDs and an isolated Auth.js schema. Full Supabase runtime removal remains in progress.
* Shared modal windows now trap Tab focus inside the open dialog and return focus to the control that opened them when they close; the dialog's Escape and focus handling no longer re-registers on every render.
* Added WoW Forever event role breakdowns and minimum/maximum requirements for Tank, Healer, Ranged DPS and Melee DPS, with optional combined DPS limits. Member and guest sign-ups and Discord notifications use Healer instead of separate Cleric and Bard roles; existing event storage is reused without a migration. Older WoW Cleric/Bard sign-ups count as healers, and guest role counts now respect Attending/Maybe/Declined consistently.
* Added independent WoW Cooking, First Aid and Fishing tracking, plus an extensible list of class, weapon, defence and riding skills. Each records its trained rank and current/maximum skill without inferring rank from points. Secondary professions appear in coverage and character filters; all skills appear on character cards and round-trip through JSON transfers. Apply migration `027_wow_character_skills.sql` before deploying; older imports preserve existing skills.
* Added money deposits and withdrawals to the Group Bank, with Gold / Silver / Copper inputs, balances and history for WoW Forever. Migration `026_wow_bank_currency.sql` converts existing WoW whole-gold balances and transactions to integer copper without changing Ashes units; money transfers now update the balance and audit history atomically.
* Included migration `025_atomic_bank_resource_transactions.sql` from main, providing atomic guild-bank resource transactions and the matching migration-history entry.
* Added small coloured guild-rank badges beside characters across member rosters, class and profession overviews, events, parties, fleets, siege rosters, caravans and loot views, with rank names in character selectors. Badges use the player's membership rank and each game's configured rank names and hierarchy; unranked players, guests and disabled ranks have no badge.
* Enabled Guild Bank for WoW Forever with a separate bank, inventory, history and starter WoW item catalogue per group and game. Apply migration 024 before deploying; existing bank balances and items remain with Ashes. WoW does not show Freeholds or Caravans, and deleting a game now removes its bank.
* Added a Classes overview for WoW Forever, Ashes of Creation and Return of Reckoning with class counts, percentages, main/alt filters and character lists. Ashes groups by primary archetype; characters without a recorded class remain visible.
* Recruitment applications are now tagged with the game they are for. The public Apply form has a required game picker (the group's non-archived games, pre-selected when there is only one; every game for legacy groups with no game rows) and its class list follows the chosen game (Star Citizen has no class list, so the field is hidden). Tagged applications are removed when that game is deleted; `/api/clan-public` now also returns the group's `groupGames`.
* Added permanent game deletion in Game Management. A group admin can delete an archived game's data for the group by typing the game name to confirm; this erases that game's members, events, game ship permissions and Discord webhook logs, and resets its per-game group settings. One `game_deleted` administration Discord alert is sent. New characters, events, game-tagged recruitment applications and game-tagged webhook logs are rejected for a game the group no longer has enabled (409 `game_not_enabled` from the API for characters, events and applications), so stale forms or delayed notifications cannot recreate its data; groups with no `group_games` rows still accept every game. Apply migrations 019 (notification kind), 020 (alert-suppression flag), 021 (`delete_group_game` function), 022 (loaner trigger fix, below) and 023 (`require_enabled_game` insert trigger) to Supabase before deploying.
* Game deletion keeps some data. Applications submitted before they were tagged with a game have no game and are kept, as are group-wide tables without a game tag (parties, announcements, siege events, loot/DKP and similar). A group's last remaining game cannot be deleted (`LAST_GAME` / `game_last`), because the home page treats a group with no `group_games` rows as having every game enabled (legacy groups were never backfilled) and would show the deleted game again; add another game first, or keep the last one archived.
* Added per-category administration notification switches and a separate site-administrator notification page with private webhook, role and history controls. Migration 017 preserves enabled defaults and skips queued unsent alerts when disabled; site access requires a server-configured Discord identity allowlist.
* Added private Discord administration alerts for new accounts, group creation/deletion, membership and role changes, permission overrides and webhook configuration changes. Migration 015 captures committed changes in a private delivery queue; group admins can configure a separate webhook and inspect delivery history. Site alerts use a server-only webhook and an authenticated, every-minute cron worker.
* Added event class composition and character rosters for WoW Forever, Ashes of Creation and Return of Reckoning, with separate Attending/Maybe totals, guest classes and WoW main specs.
* Added event reposts to Discord and administrator-only, paginated webhook logs for events, announcements, tests, reminders and member welcomes. Migration 013 stores delivery metadata only, never webhook credentials or message payloads.
* Added WoW-specific Dungeon, Levelling, World PvP, Battleground PvP and Arena PvP event choices while preserving other games and historical events.
* Added administrator-only JSON character export/import for the current group and game, with preview, explicit confirmation, Discord owner matching and atomic updates.
* Added WoW multi-select class/profession filters and visible owner display names on character and profession views.
* Added optional trained ranks for each WoW Forever profession, shown on character cards and the coverage overview without assuming skill levels.
* Added profession coverage cards for Ashes of Creation and WoW Forever, with main/alt filters and character lists.
* Added app-styled WoW class and faction icons and a saved faction choice for unrestricted Skyborne classes.

* Added WoW Forever game support with race/class compatibility, Skyborne Mage/Shaman faction restrictions, class specializations, two profession fields, main/alt roster display, and Characters, Events, Parties, Alliances, and Manage tabs.

* **PR-06A BC-safe runtime decoupling slice**
  * Added app-owned public-group listing route at `src/app/api/groups/public/route.ts`
  * Added app-owned group lookup by slug route at `src/app/api/groups/by-slug/route.ts`
  * Added app-owned public events route at `src/app/api/events/public/route.ts` and routed `PublicEventsView` through it
  * Added app-owned builds route at `src/app/api/group/builds/route.ts` for list, mutation, like, copy, and comment operations
  * Added app-owned recruitment overview read path in `src/app/api/group/settings/route.ts` and moved `RecruitmentSettings` v2 reads to it
  * Added app-owned allowed field-read view in `src/app/api/group/settings/route.ts` and moved `GameRecruitmentSettings` v2 reads to it
  * Added v2 app-owned read refreshes for `GroupDiscordSettings` and `ClanSettings` via `GET /api/group/settings?view=group_fields` with prop/v1 fallbacks preserved
  * Extended `src/app/api/group/members/route.ts` with character/profession mutation actions and moved `useGroupData` v2 character create/update/delete + profession rank writes through app-owned APIs with Supabase fallback retained
  * Added `sync_subscriber_tier` action to `src/app/api/group/members/route.ts` and moved `useGroupData` v2 Star Citizen subscriber ship sync/removal side-effects through app-owned APIs with fallback retained
  * Updated `CharacterForm` subscriber ship re-sync to use app-owned `sync_subscriber_tier` for both auth stacks (with force-resync support)
  * Routed character transfer export, preview and confirmed import through `apiFetch`, preserving v1 bearer authentication and v2 Auth.js sessions
  * Hardened settings v2 write paths (`RecruitmentSettings`, `GameRecruitmentSettings`, `GameRankSettings`, `GroupDiscordSettings`, `ClanSettings`) with fetch-availability guards to preserve Supabase fallback in test/non-browser contexts
  * Added PATCH support for profile updates in `src/app/api/me/profile/route.ts`
  * Routed homepage public-group loading and settings saves through API-backed paths while preserving v1 Supabase fallbacks
  * Added BC-safe membership list/mutation support to `src/app/api/group/members/route.ts` and moved `useGroupMembership` v2 reads/writes to the API
  * Updated `useGroupData` to resolve v2 group details and role checks via app-owned APIs with compatibility fallbacks
  * Updated `useBuilds` so v2 reads/writes flow through app-owned APIs while v1 Supabase fallback remains available

* **Production-like app + db compose overlay**
  * Added `docker-compose.prod.stack.yml` to combine the production app override with a local Postgres container for self-hosted prod-style validation
  * Added production stack command examples to `README.md`

### Changed

* Streamed fixture backup file checksums and icon archive writes to avoid retaining the complete database dump or all icons in memory during export.
* Streamed fixture icon archive reads during restore, validating all entries before storage requests and retaining one bounded record at a time.
* Allow a SHA-specific development deployment rehearsal without enabling automatic deployment.
* Publish development images in the shared `group-planner` package with `dev-<commit-sha>` tags and development-specific image metadata.
* Retained uploaded group-icon versions, including when a database update has an uncertain outcome, so in-progress backups can recover snapshot references.
* Added game-scoped standalone bank models and service operations, with isolated Ashes and WoW inventories and currency; fresh standalone databases require migration 013. Adoption has been rehearsed only for the inspected local production snapshot.
* Re-enabled game-scoped bank API requests and legacy bank mutations after reconciling authorization, game isolation and atomic transactions.
* Routed the priority event, member, character, and build hooks through API-only clients and added stack-specific request identity resolution, preserving v1 bearer-token rollback and v2 Auth.js sessions without client-side Supabase fallbacks.
* Routed permission reads through the effective-permissions API for both auth stacks. The endpoint now resolves identity through the configured stack and retains linked Supabase-account compatibility only for the Supabase data backend.
* Routed achievement reads and progress updates through the shared API client for both auth stacks. The API supports Supabase-backed and PostgreSQL-backed data while enforcing membership and leadership roles server-side.
* Routed activity summaries, activity logging, and inactivity-alert acknowledgements through the shared API client for both auth stacks. Legacy API reads limit regular members to their own summaries and reserve alerts/acknowledgements for Officers and Admins.
* Routed node-citizenship reads and mutations through the shared API client for both auth stacks. Both data backends enforce group membership, and citizenship changes verify character ownership or Officer/Admin authority.
* Aligned the local app+database Compose stack to PostgreSQL 17, matching the Prisma baseline migration requirements; added a loopback-only configurable database port and the local Auth.js callback URL to its environment example.
* Integrated released game deletion and stale-write guards into standalone PostgreSQL with forward-only migrations, preserving prior migration checksums. Standalone deletion now requires archive/name confirmation, keeps the last game, removes only game-tagged data and records the signed actor without enabling notification delivery.
* Removed direct Supabase fallbacks from v2 character operations, membership applications and game configuration. Pending applicants can check their own status without requesting private rosters, and character-save errors remain local to the operation instead of replacing the group page.
* Stabilized member roster ordering across Supabase and PostgreSQL with character and membership ID tie-breakers.
* Stabilized group-game configuration ordering across Supabase and PostgreSQL with an ID tie-breaker.
* Stabilized Star Citizen ship-overview character ordering across Supabase and PostgreSQL with an ID tie-breaker.
* Stabilized legacy member-management roster ordering to match the PostgreSQL role and ID order.
* Stabilized activity-summary and inactivity-alert ordering across Supabase and PostgreSQL.
* Stabilized siege-event ordering across Supabase and PostgreSQL with an ID tie-breaker.
* Stabilized the legacy group-character roster order to match the PostgreSQL main/name/ID order.
* Stabilized caravan and waypoint ordering across Supabase and PostgreSQL.
* Stabilized freehold ordering across Supabase and PostgreSQL with an ID tie-breaker.
* Stabilized achievement definition and group-progress ordering across Supabase and PostgreSQL.
* Stabilized guild-bank catalog, inventory, transaction, and request ordering across Supabase and PostgreSQL.
* Stabilized loot leaderboard and history ordering across Supabase and PostgreSQL.
* Stabilized event and announcement ordering across Supabase and PostgreSQL.
* Stabilized party ordering across Supabase and PostgreSQL.
* Stabilized build and comment ordering across Supabase and PostgreSQL.
* Stabilized alliance ordering across Supabase and PostgreSQL.
* Stabilized recruitment application ordering across Supabase and PostgreSQL.
* Routed standalone profile updates, group discovery and permission identity checks through local PostgreSQL services without Supabase fallbacks; group discovery returns an explicit credential-free field set. Carried migration 018 into the standalone migration history.
* Made WoW character cards easier to read with larger specs and supporting text, rank-coloured collapsed profession names, and matching expanded rows and rank badges for primary professions and skills.
* Improved profession coverage cards with wrapping character names and owner details, separate status and rank badges, and coloured profession ranks. Coverage now lists the highest trained profession ranks first, with mains and names breaking ties and unrecorded WoW ranks last.
* Show guild rank once in each character card header rather than repeating the badge in its main/alt relationship lines.
* Removed the home-page remove button for games; games are now archived and permanently deleted from Game Management.
* Changed `DELETE /api/group/games` to require `{ groupId, gameSlug, confirmName }`: the caller must be a group admin, the game must be archived and `confirmName` must match the game name. It now deletes the game's data instead of only the `group_games` row.

* Made administration notification settings failures specific: the site and group routes now return a stable `code` with a secret-free message (for example an invalid `ADMIN_DISCORD_ROLE_MENTIONS` or `SITE_ADMIN_DISCORD_IDS`, missing Supabase credentials or unapplied migrations 015–017), log the underlying cause server-side, and the settings page shows the matching localised guidance.
* Made Discord administration alerts readable with account names, friendly change labels, distinct colours and links to the relevant settings tabs. Group Settings now has linked tabs; migration 016 adds optional per-type group role mentions, with site-wide mentions configured separately through server environment settings.
* Updated application and development dependencies while keeping TypeScript on the compatible 6.0 release line and ESLint on version 9 for lint plugin compatibility.
* Separated strict application build type-checking from Jest test files; test compilation remains validated by the test runner.

* Integrated main's subscriber ship fixes into develop and prepared the 0.3.0 release.

### Fixed

* Preserved quoted and raw empty list-valued database and role settings during isolated recovery and restored the sanitized wrong-password diagnostic for the backup fixture.
* Preserved Request headers in the API client unless explicitly overridden.
* Honoured legacy Star Citizen game and ship-permission slugs during standalone ship and subscriber operations and maintenance.
* Bound the production-like validation database to loopback instead of all interfaces.
* Prevented isolated database recovery from granting default public database access before its source privileges are reviewed.
* Allowed the image optimizer to load versioned standalone group icons without allowing query strings on other local images, and included its configuration in the runtime image.
* Connected signed-in member RSVPs on public event pages to the event API without requiring roster-read permission or clearing existing character and note details.

* Restore Supabase group creation through a transactional server-only function; apply migration `029_atomic_group_creation.sql` before deploying this API to a Supabase-backed environment.
* Keep Supabase permission editing compatible with its existing columns and reject unsupported permission changes explicitly.
* Enforce the recruitment request size limit on streamed bodies and use verified Discord identity records for legacy API authentication.
* Use saved time zones for event and siege scheduling and display, prevent unchanged times shifting during edits, and reject ambiguous or nonexistent daylight-saving times. Anonymous visitors see their device time zone; signed-in users are warned if their saved time zone cannot be loaded.

* Normalized PostgreSQL manifest hashing to UTC so timestamp-with-time-zone rows produce the same digest across source and restore session time zones.
* Avoided duplicate guild-bank error alerts when merging the API-error display with the standalone loading state.
* Kept WoW healer roles compatible with standalone event waitlists and avoided selecting standalone-only waitlist columns from the legacy Supabase event API.
* Fixed standalone group-icon uploads being blocked by the legacy Supabase-session check; v2 now relies on the authenticated application user while v1 retains its Supabase session requirement.
* Fixed v2 build collections using legacy group IDs and treating every named creator as the current user. Build API failures now clear stale results without remote retries, and build creation/like/copy errors stay visible in the library.
* Fixed standalone character/group deletion failing when pledged ships and their loaners cascade together, using a forward migration that defers loaner cleanup until after pledge deletion. Removed v2 ship overview and subscriber resync fallbacks to remote Supabase.
* Made auth v2 reject unresolved application identities instead of falling back to an unrelated Auth.js user ID; standalone mode requires database sessions and a configured secret.
* Enforced the overall attendee limit for role sign-ups and ignored guest RSVP roles outside the supported role-count map.
* Character links in the Professions and Classes lists now scroll to the selected character card after loading, revealing it if existing filters would hide it.
* Failed or invalid authentication session checks now show a retry screen instead of treating players as logged out. Session responses explicitly disable caching, and Discord event and announcement links use the shared site URL, falling back to the configured authentication hostname before a deployment hostname.
* Removed the non-functional home link from the global authentication error screen; retry remains available.
* Made each guild-bank resource inventory update and audit entry atomic, so a failed audit insert cannot leave a deposit or withdrawal partially committed.
* Kept Ashes caravan creation restricted to group officers and admins when guild-bank permissions are customized.
* Fixed the `sc` alias reading Ashes rank settings instead of Star Citizen rank settings.
* Fixed the public group page crashing when it loaded: it read `group` from the public API response, which returns `clan`. The page now reads the right field, so the application form is reachable again.
* Fixed the `game_deleted` Discord alert showing the game name as an "Affected account"; the Delete permanently button is now shown to group admins only.
* Fixed deleting Star Citizen characters that own a pledged ship and its auto-granted loaner, including when a whole group is deleted: the loaner-removal trigger now fires AFTER DELETE instead of aborting with "tuple ... already modified". `add_loaner_ships_for_pledge` is now schema-qualified and search-path-safe. Also removed a stray `);` from `000_baseline.sql` that stopped the baseline applying to a fresh database. Apply migration 022 (`022_fix_loaner_trigger.sql`) to Supabase before deploying.
* Fixed Trial members being unable to save characters because the character read policy rejected newly inserted rows. Migration 018 aligns character visibility with approved roles; failed character saves now remain in the form instead of replacing the group page with a connection error.
* Fixed site administrator access with Supabase Discord login by matching the verified provider subject instead of Supabase's internal identity ID.
* Removed the duplicate Pending role selector from permission settings; Pending remains immutable.
* Aligned guest RSVP class storage with game registry IDs using migration 014; existing UUID values are preserved and displayed as unknown rather than incorrectly mapped to a class.

* Enforced saved-event authorization for every event notification path and honoured group permission overrides for Discord delivery and reposts.

* Fixed missing WoW and v2 event notifications by using authenticated server-side game webhook and role fallbacks. Notification failures now warn without treating saved events or announcements as unsaved.

### Removed

* Removed the SeaweedFS overlay, setup, certificate tooling and tests; Garage remains the self-hosted storage candidate.
* Removed the MinIO Compose stack, credentials example and policy because upstream container images are no longer published; no replacement is approved until it passes the storage and recovery checks.

### Security

* Before removal, a disposable SeaweedFS 4.56 advisory gate found sampled unauthenticated S3 Tables and STS requests denied and Iceberg/Lance listeners disabled; two upstream advisories remained unpatched, with image provenance and STS-enabled paths unproven.
* Enforced effective guild-bank deposit and withdrawal permissions for currency transfers in the database and blocked direct bank-balance writes.
* Pinned Next.js to patched version 16.4.6 and marked the app for the security upgrade.
* Restricted signed-in group lookup to the same explicit allowlist on both backends; service-role queries no longer return group webhook URLs or notification role IDs.
* Aligned recruitment-application reads across backends with an explicit field allowlist instead of returning every database column.
* Aligned permission-override reads across backends with an explicit shared projection, including the supported guild-bank management permission.
* Removed private RSVP notes and guest email addresses from legacy public-event reads to match the standalone public event contract.
* Removed guest email addresses from legacy member event rosters to match the standalone roster projection.
* Enforced build visibility and group membership checks on legacy service-role reads, including build comments.
* Aligned legacy group-settings reads with standalone field validation and effective per-field permissions.
* Reported public-group lookup and count failures explicitly instead of returning missing groups or fabricated zero counts.
* Aligned legacy ship-overview reads with standalone Star Citizen scope and pending-member access checks.
* Applied public-group search terms and result limits consistently across backends.
* Reported legacy group-game membership lookup failures instead of treating them as access denials.
* Aligned permission-override membership checks across backends, denying pending memberships and surfacing lookup failures.
* Aligned legacy event reads with effective event-read permissions and the standalone current-user response field.
* Rejected unsupported member-list views consistently across data backends.
* Applied the optional group filter consistently to public event reads.
* Stabilized event and announcement ordering across data backends with ID tie-breakers.
* Rejected malformed public event group filters consistently across data backends.
* Stabilized build-comment ordering across data backends with an ID tie-breaker.
* Stabilized recruitment application ordering across data backends with an ID tie-breaker.
* Normalized legacy event-read game aliases and rejected unsupported game filters.
* Rejected unsupported game filters in legacy member character reads.
* Stabilized public-group ordering with an ID tie-breaker across data backends.
* Restricted standalone ship overview characters to the legacy response projection.
* Kept Discord announcement links and webhook log references in the game from which they were posted.

* Prevented shared API session checks from invoking Auth.js on the legacy Supabase authentication stack, including group permission requests.

* Included WoW Forever in game-specific Discord settings links by using the game registry, with translated link labels.

* Added missing group bank management permission labels in all supported languages instead of displaying literal name and description placeholders.

* Fixed administrator character transfers on the legacy authentication stack invoking unconfigured Auth.js instead of validating the Supabase session token.

* Kept event form actions reachable with long save errors by allowing the whole form to scroll without truncating the error message.

* Made the event form keyboard-modal with focus restoration, visible error announcements, mobile keyboard-aware sizing and whole-form scrolling at extreme zoom.

* Fixed event forms being obscured by bottom navigation or extending beyond the viewport; fields now scroll independently of the header and action buttons.

* Fixed profession summary counts and faction restrictions showing untranslated interpolation placeholders.
* Fixed long WoW filter labels overflowing their panels at narrower screen widths.
* Added a localized hover tooltip and accessible label to the main-character star.

* Fixed Discord login callbacks being rejected when Discord includes its OAuth issuer.

* Made Vercel use the declared Yarn version and immutable dependency installation,
  preventing deployment dependency drift from local and CI builds.

* Made the pre-push build log work with separate Git working trees and preserved failed build exit codes.

## \[0.3.0] - 2026-11-02

### Fixed

* Reconciled subscriber ship parsing across main and develop, preserving explicit subscription tiers,
  database ship IDs, duplicate variant filtering, and the current ship database format.

## \[0.2.8] - 2026-03-09

### Fixed

* **Ship name parsing bug in subscriber ships fetcher** - Fixed duplicate ship matching
  * Parser was matching both "Ursa" and "Ursa Medivac" from the same text, causing incorrect ship IDs
  * Now skips sub-names of already-matched longer ship names
  * Example: if "Ursa Medivac" is matched, "Ursa" is skipped to prevent the plain ursa from being added

## \[0.2.7] - 2026-03-09

### Fixed

* **March 2026 subscriber ships** - Removed base Ursa from Imperator tier
  * Only Ursa Medivac should be in the March subscriber promotions
  * Corrected Imperator tier: apollo-medivac, ursa-medivac (removed plain ursa)

## \[0.2.6] - 2026-03-09

### Fixed

* **Subscriber ship sync duplication** - Fixed sync to remove old ships before adding new ones
  * Sync function now deletes existing subscriber ships before upserting new ones
  * Prevents February ships from lingering when syncing to different months
  * Added `needsSubscriberShipResync()` helper to detect if resync is needed
  * Ships are now correctly replaced on each sync instead of accumulating

## \[0.2.5] - 2026-03-09

* **Subscriber ships debugging** - Added diagnostic console logging
  * Logs the detected month key and available months to console
  * Logs which ships are loaded for each tier
  * Helps troubleshoot month detection issues

### Fixed

* **Subscriber ships automation** - Fixed script and ship ID mapping
  * Fetch script now loads actual ship database instead of using hardcoded names
  * Ship names are now correctly mapped to database IDs (e.g., 'Apollo Medivac' -> 'apollo-medivac')
  * Eliminates incorrect `rsi-` prefix that was being added to ship IDs
  * Updated March 2026 ships with correct IDs: apollo-medivac, ursa-medivac, ursa
  * Future automated updates will now use correct ship identifiers

## \[0.2.1] - 2026-03-09

### Added

* **Customizable game rank settings per group**
  * Added group-level rank settings storage columns and migration: `supabase/migrations/007_game_rank_settings.sql`
  * Added `GameRankSettings` to game settings pages for:
    * Enabling/disabling rank usage per game
    * Defining custom rank names and order (highest to lowest)
  * Updated game rank management to use group-configured rank definitions instead of only static game config
  * Updated character create/edit rank dropdowns to use group-configured game rank definitions and respect per-game rank enabled toggles
  * Added shared helpers in `src/lib/gameRankSettings.ts` for rank column mapping, normalization, and effective rank resolution

* **PR-03 profile read endpoint and repository seam**
  * Added app-owned profile endpoint `GET /api/me/profile` in `src/app/api/me/profile/route.ts`
  * Added v2 session-cookie auth path and v1 bearer-token fallback for authenticated profile reads
  * Implemented profile repository seam in `src/server/users/user-profile-repository.ts` with create-on-miss support for legacy users
  * Added route tests for authenticated/unauthenticated behavior across v1/v2 auth modes in `src/app/api/me/profile/__tests__/route.test.ts`

* **Discord profile fields now refresh on login**
  * Updated Auth.js Discord sign-in flow to sync `users.discord_username` and `users.discord_avatar` for existing linked users on each login
  * Keeps existing custom `display_name` intact unless it was previously empty

* **PR-04 group permissions read path**
  * Added app-owned endpoint `GET /api/groups/:groupId/permissions` in `src/app/api/groups/[groupId]/permissions/route.ts`
  * Implemented authoritative permissions service seam in `src/server/permissions/group-permissions-service.ts` to resolve membership role from `group_members` and compute effective permissions from role defaults plus `group_permission_overrides`
  * Added route coverage for unauthorized/non-member/member responses in `src/app/api/groups/__tests__/permissions-route.test.ts`
  * Added service parity coverage for `admin|officer|member|trial|pending` and override application in `src/server/permissions/__tests__/group-permissions-service.test.ts`

* **PR-05 first-slice client hook integration**
  * Updated `usePermissions` to call `GET /api/groups/:groupId/permissions` under `AUTH_STACK=v2` and consume authoritative `role + permissions` snapshots
  * Preserved `v1` fallback behavior in `usePermissions` by continuing to read `GET /api/group/permissions` overrides with bearer-token auth
  * Updated `useAuth` v2 profile hydration to call `GET /api/me/profile` with safe fallback to session-derived profile fields
  * Added v2 client-hook coverage in `src/hooks/__tests__/usePermissions.test.ts`

* **Lint gate compatibility fixes for PR-05 rollout**
  * Updated `usePermissions` and `FleetView` effect scheduling to avoid `react-hooks/set-state-in-effect` lint errors while preserving behavior
  * Restored `yarn lint` pass status required by the phase go/no-go gate

* **General Docker container scaffolding**
  * Added multi-stage production `Dockerfile` for Next.js build and runtime
  * Added `.dockerignore` to reduce build context and exclude local artifacts
  * Added root `docker-compose.yml` for general local/prod-like container runs
  * Added build/run documentation to `README.md`

* **Production compose override profile**
  * Added `docker-compose.prod.yml` to layer production env-file, healthcheck, and resource metadata
  * Added production compose command examples to `README.md`

* **Production env template for containers**
  * Added `.env.production.example` with required app, Supabase, and Auth.js variables for containerized production runs
  * Clarified in `README.md` that current compose profiles include the app container only and expect an external/managed database

* **PR-06 containerized migration baseline (app + db)**
  * Added `docker-compose.stack.yml` to run the app with a co-located Postgres container for Supabase-exit migration rehearsal
  * Added `.env.stack.example` for stack bootstrap variables
  * Updated `docs/SUPABASE_EXIT_PLAN.md` and `docs/PHASE1_CHECKLIST.md` with a mandatory containerized migration rule and a file-based Supabase -> containerized Postgres runbook
  * Updated `README.md` with stack start/stop commands for the new app + db profile

* **Dockerfile Yarn 4 compatibility for container builds**
  * Updated `Dockerfile` to force `node-modules` linker during container install/build so compose images can build reliably under Yarn 4

* **Comprehensive Test Coverage for Discord ID Functions**
  * New test file: `src/lib/__tests__/character-lookup.test.ts` (38 tests)
  * Test coverage for `getCharacterByDiscordId()` - Discord ID lookup with user\_id fallback
  * Test coverage for `getCharactersByDiscordId()` - Multi-character queries
  * Test coverage for `getCurrentUserMainCharacter()` - Main character resolution with dual-path access
  * Test coverage for `checkCharacterResilience()` - Validation for disaster recovery resilience
  * Added `syncDiscordIdToMembers()` tests in `auth.test.ts` (8 tests)
  * All edge cases covered: no auth, missing Discord ID, database errors, non-blocking behaviour
  * 32 new tests added (321 → 353 total tests)
  * All tests passing

* **Discord ID Migration for Disaster Recovery Resilience (2 Consolidated Migrations)**
  * Phase 1 & 2: Schema and data population in single migration
    * Migration: `005_discord_id_schema_and_population.sql` ✅
    * Adds `discord_id` column with indexes
    * Populates from Discord OAuth metadata (auth.users) with identities table fallback
    * Tested on production backup restore: 1 member synced, 12 pending auth linkage
  * Phase 3: App-side Discord sync on login (non-blocking, gradual population)
    * Implementation: `syncDiscordIdToMembers()` in `src/lib/auth.ts` ✅
    * Integrated: `src/app/auth/callback/page.tsx` calls sync after session established ✅
  * Phase 4: Resilient character lookup helpers with dual-path access
    * Created: `src/lib/character-lookup.ts` with Discord ID + user\_id fallback ✅
    * Functions: `getCharacterByDiscordId()`, `getCurrentUserMainCharacter()`, `checkCharacterResilience()`
  * Phase 5: RLS policies with Discord ID-based fallback access
    * Migration: `006_discord_id_rls_policies.sql` ✅
    * New functions: `user_has_clan_role_by_discord()` for Discord-based access checks
    * Updated policies: Members can view/manage via auth UUID or Discord ID
    * Tested: Discord ID fallback working, functions callable
  * Phase 6: Optional - Deprecate user\_id entirely (future work)
  * Impact: Characters remain accessible after database restore even if auth UUID changes

* **Machine-enforced Copilot command compliance system**
  * `.copilot-rules.json`: Declarative rules for OS context, file policies, and violations
  * `validate-copilot-compliance.js`: Pre-commit validation script
  * `.github/workflows/copilot-compliance.yml`: CI workflow running on Windows, Linux, macOS
  * Enforces: OS-appropriate commands, CHANGELOG updates, translation sync
  * Prevents Unix commands (`head`, `grep`) being committed in Windows context
  * Provides clear violation messages with fixes for developers
  * Stops repeating broken patterns across conversations by using external validation

### Changed

* **Node.js baseline upgraded to 24**
  * Updated Docker build/runtime stages in `Dockerfile` from `node:22-bookworm-slim` to `node:24-bookworm-slim`
  * Updated GitHub Actions workflows (`ci.yml`, `copilot-compliance.yml`, `update-subscriber-ships.yml`, `version-check.yml`) to run on Node 24
  * Added `engines.node: >=24.0.0` to `package.json` and updated the Node badge in `README.md`

* **Branding copy pass: Guild/Clan -> Group (safe text-only)**
  * Updated user-facing UI copy in `src/app/layout.tsx`, `src/components/landing/LandingHero.tsx`, `src/components/settings/GroupDiscordSettings.tsx`, `src/hooks/useGroupMembership.ts`, `src/components/characters/CharacterForm.tsx`, `src/app/[group]/[game]/settings/page.tsx`, and `src/lib/discord.ts`
  * Updated user-facing locale values in `public/locales/en-GB.json`, `public/locales/es.json`, and `public/locales/nl.json` (keys preserved)
  * Updated user-facing wording in docs (`docs/DEPLOYMENT.md`, `docs/MULTI_GAME_QUICK_START.md`, `docs/MULTI_GAME_SETUP.md`) without renaming API routes, database identifiers, or translation key namespaces

* **Phase 1 PR-01 auth seam scaffolding (non-breaking)**
  * Added `AUTH_STACK`/`NEXT_PUBLIC_AUTH_STACK` migration flags in `.env.example` (default `v1`)
  * Added runtime auth-stack selector helpers in `src/lib/authStack.ts`
  * Added server seam scaffolding modules for upcoming migration slices:
    * `src/server/auth/session-service.ts`
    * `src/server/users/user-profile-repository.ts`
    * `src/server/permissions/group-permissions-service.ts`
  * Added no-op `v2` feature-flag branches in `useAuth` and auth callback while preserving current `v1` behaviour
  * Updated migration trackers: marked PR-01 complete in `docs/PHASE1_CHECKLIST.md` and advanced next actions in `docs/SUPABASE_EXIT_PLAN.md`

* **Phase 1 PR-02 Auth.js Discord bootstrap (in progress)**
  * Added Auth.js configuration and Discord provider bootstrap in `src/auth.ts`
  * Added Auth.js route handlers in `src/app/api/auth/[...nextauth]/route.ts`
  * Added normalized session endpoint `GET /api/auth/session` in `src/app/api/auth/session/route.ts`
  * Implemented v2 session resolution in `src/server/auth/session-service.ts`
  * Added v2-gated sign-in/sign-out/session wiring in `src/hooks/useAuth.ts` while preserving default `v1` behavior
  * Added Auth.js environment variables to `.env.example`
  * Added Docker-first validation stack (`docker-compose.pr02-auth.yml`) with Postgres bootstrap schema (`docker/auth-db-init.sql`)
  * Added step-by-step local and Docker setup guidance in `docs/PR02_AUTHJS_VALIDATION.md`

* **Archived PR-02 Docker validation assets**
  * Moved PR-02 compose profile to `docker/archived/pr02/docker-compose.pr02-auth.yml`
  * Moved Auth.js DB bootstrap script to `docker/archived/pr02/auth-db-init.sql`
  * Updated runbook and README references to use archived paths

* **Package manager standardization on Yarn**
  * Added/confirmed Yarn package manager metadata in `package.json`
  * Added `.npmrc` with `package-lock=false` to prevent npm lockfile churn
  * Removed `package-lock.json` and standardized lockfile source on `yarn.lock`
  * Updated key contributor docs to use Yarn commands in `README.md` and `.github/copilot-instructions.md`
  * Converted remaining `npx` command examples and operational scripts to Yarn invocations (Supabase CLI, Husky checks, and CI snippets)

* **Brand naming consistency**
  * Updated remaining product name references from "Guild Planner" to "Group Planner" across metadata, Discord webhook text, service worker branding, and project documentation headers

* **Dependency and tooling package bumps**
  * Runtime updates: `next` 16.1.6 → 16.2.6, `react`/`react-dom` 19.2.4 → 19.2.6, `@supabase/supabase-js` 2.94.1 → 2.106.1, `@vercel/analytics` 1.6.1 → 2.0.1, `lucide-react` 0.563.0 → 1.16.0
  * Tooling updates: `typescript` 5.9.3 → 6.0.3, `eslint-config-next` 16.1.6 → 16.2.6, `tsx` 4.21.0 → 4.22.3, `supabase` CLI 2.75.3 → 2.100.1
  * Test and quality tooling updates: `jest` 30.2.0 → 30.4.2, `jest-environment-jsdom` 30.2.0 → 30.4.1, `ts-jest` 29.4.6 → 29.4.10, `cspell` 9.6.4 → 10.0.0, `markdownlint-cli2` 0.20.0 → 0.22.1
  * CI workflow updates: bumped GitHub Actions to latest major versions (`actions/checkout@v6`, `actions/setup-node@v6`, `codecov/codecov-action@v6`, `actions/github-script@v9`, `peter-evans/create-pull-request@v8`) and moved workflow Node runtime to 22

### Fixed

* **Literal-string and image lint issues in filters and header pages**
  * Replaced remaining hardcoded filter option text in `src/components/characters/CharacterFilters.tsx` with translated text
  * Resolved `no-img-element` and literal-string lint findings in `src/app/page.tsx` and `src/app/events/page.tsx` by using localized labels and `next/image`

* **PR-06 auth/session client decoupling slice**
  * Updated `src/hooks/useAuth.ts` to use shared auth helpers (`getSession`, `onAuthStateChange`) instead of direct `supabase.auth.*` calls
  * Updated `src/app/auth/callback/page.tsx` to use shared `getSession()` helper before Discord ID sync
  * Added `onAuthStateChange` helper in `src/lib/auth.ts` to centralize Supabase auth subscription handling

* **PR-06 high-impact hooks decoupling slice**
  * Updated `src/hooks/useGroupData.ts` to resolve current user via v2 session endpoint and v1 `getSession()` helper instead of direct `supabase.auth.getUser`
  * Updated `src/hooks/useBuilds.ts` to centralize identity resolution through API/session helper flow for fetch/create/copy/like/comment actions
  * Updated hook tests in `src/hooks/__tests__/useGroupData.test.ts` and `src/hooks/__tests__/useBuilds.test.ts` to align with session-based identity mocks

* **Auth.js session-mode env hardening for Vercel deployments**
  * Updated `src/auth.ts` to normalize `AUTH_SESSION_STRATEGY` values (trim + lowercase), so values like `JWT` or `jwt` with trailing whitespace no longer silently fall back to database mode
  * Removed implicit fallback from `AUTH_DATABASE_URL` to `DATABASE_URL`, preventing unrelated platform-level `DATABASE_URL` values from unexpectedly enabling the Postgres adapter
  * Helps avoid callback failures where runtime attempted DB adapter queries despite intended JWT-only mode

* **Build-time TypeScript guardrails for group events route**
  * Fixed strict typing mismatches that could fail `next build` in:
    * `src/app/api/group/events/route.ts`
    * `src/app/api/group/members/route.ts`
    * `src/app/api/group/settings/route.ts`
    * `src/app/api/group/ships-overview/route.ts`
    * `src/hooks/useGroupData.ts`
  * Added a local Husky pre-push gate (`.husky/pre-push`) to run `yarn build` before push, preventing source-level build regressions from slipping past test/lint-only local checks

* **v2 write-path bridge for events and announcements**
  * Extended `POST /api/group/events` with action-based mutations for events, RSVPs, and announcements
  * Added membership + permission enforcement on server-side event/announcement mutation paths
  * Updated `useEvents` to route all mutation operations through the API under `AUTH_STACK=v2` while preserving existing v1 Supabase flows

* **v2 write-path bridge for ship mutations**
  * Added `POST/DELETE /api/group/ships` for ship add/remove operations with session-based authorization and group ownership checks
  * Updated `FleetView` and `ShipsView` to use the ship mutation API under `AUTH_STACK=v2` while preserving v1 direct Supabase behavior

* **v2 write-path bridge for settings mutations**
  * Added `POST /api/group/settings` for controlled settings writes (`groups` fields + recruitment application review actions)
  * Enforced group membership and relevant permission checks (`recruitment_manage`, `settings_edit`, `settings_edit_roles`) on server-side settings mutations
  * Migrated recruitment and Discord settings save paths to use the settings API under `AUTH_STACK=v2`:
    * `RecruitmentSettings` (group recruitment config + application accept/reject)
    * `GameRecruitmentSettings` (game-scoped recruitment fields)
    * `GroupDiscordSettings` (guild-wide webhook and notification fields)
    * `ClanSettings` (game-scoped Discord webhook/role fields)

* **Restored direct reads for group games and members**
  * Rolled back the v2 API read bridge for `group_games` and `members` to restore the live game shell after 404s in `/api/group/games` and `/api/group/members`
  * Keeps the new v2 write bridges intact while returning these core reads to the known-working direct Supabase path

* **Disabled service worker caching in development**
  * Updated root layout to unregister existing service workers and clear caches when not running in production
  * Prevents stale client bundles from keeping old API calls alive after container restarts in local development

* **Restored v2 member read bridge with fallback**
  * Re-enabled `useGroupData` to load members through `GET /api/group/members` under `AUTH_STACK=v2`
  * Falls back to the direct Supabase query if the API path fails, so character data can recover instead of staying blank

* **Archive status no longer throws on missing game rows**
  * Switched `isGameArchived()` to `maybeSingle()` so groups without an explicit `group_games` row no longer emit 0-row errors during layout load

* **PR-02 Auth.js runtime compatibility with `next-auth` v4**
  * Replaced v5-style `handlers/auth` export usage with v4-compatible `authOptions` + `getServerSession` in `src/auth.ts`
  * Updated App Router auth route wiring in `src/app/api/auth/[...nextauth]/route.ts` to use `NextAuth(authOptions)` handler exports
  * Fixes local/Docker runtime `500` errors on `GET /api/auth/session` caused by incompatible Auth.js API shape

* **Discord auth loop in database-session mode**
  * Fixed a null-safety bug in `src/auth.ts` where the NextAuth `session` callback accessed `token.discordId` even when `token` is undefined for database sessions
  * Resolves recurring `[next-auth][error][SESSION_ERROR] Cannot read properties of undefined (reading 'discordId')` and subsequent re-auth loops after Discord login

* **Auth.js to legacy user reconciliation for role/membership checks**
  * Added Discord account resolution from Auth.js `accounts` table and legacy `users.id` lookup by `discord_id` in `src/auth.ts`
  * Session now exposes the reconciled legacy user id so existing group membership/admin authorization logic continues to recognize existing accounts
  * Configured NextAuth sign-in page override to use `/login` instead of the default provider page
  * Added auto-provisioning of legacy `users` rows for first-time Discord logins without an existing legacy user id (keyed by `discord_id`)

* **Group game visibility fallback for unconfigured groups**
  * Updated group and game layouts to show all available games when a group has no `group_games` rows yet
  * Prevents empty game lists in local/dev environments before explicit game configuration is added

* **v2 auth bridge for group game management**
  * Added `GET/POST/DELETE /api/group/games` backed by NextAuth session + service-role Supabase access for group membership authorization
  * Updated `src/lib/group-games.ts` to use the new API under `AUTH_STACK=v2`, avoiding client-side Supabase RLS failures during game add/remove/list operations

* **v2 auth bridge for character visibility**
  * Added `GET /api/group/members` backed by NextAuth session + service-role Supabase access with group membership checks
  * Updated `src/hooks/useGroupData.ts` to load characters via the API when `AUTH_STACK=v2`, resolving empty character lists caused by client-side Supabase RLS

* **v2 auth bridge expansion for ships, events, and permissions settings**
  * Updated `GET /api/group/ships-overview` and `GET/POST /api/group/permissions` to accept NextAuth session cookies (with bearer-token fallback for v1 compatibility)
  * Added `GET /api/group/events` for v2-safe event/announcement reads
  * Updated `usePermissions`, `PermissionsSettings`, `ShipsView`, and `useEvents` to use cookie-auth API paths under `AUTH_STACK=v2`

* **Ships overview now loads group-wide data in v2 bridge**
  * Updated `GET /api/group/ships-overview` to fetch members by `group_id` without restricting by current `game_slug`
  * Prevents empty ship views when the active game tab has no character rows but the group does have ships in other game-scoped member records

* **Hangar view now uses v2-safe ships bridge**
  * Updated `FleetView` (`/[group]/[game]/hangar`) to load ship data from `GET /api/group/ships-overview` under `AUTH_STACK=v2`
  * Preserves v1 bearer-token and direct-query fallback paths
  * Fixes empty hangar state caused by client-side Supabase reads under v2 auth

* **Hangar ownership matching hardened for v2 identity reconciliation**
  * Updated `FleetView` player-character filtering to support both legacy `members.user_id` matching and Discord ID fallback (`members.discord_id` vs session `discordId`)
  * Uses API-returned character list as fallback when layout-provided character context is empty/stale

* **Hangar ship mapping now uses API character source first**
  * Updated `FleetView` to prefer `characters` returned by `GET /api/group/ships-overview` when building per-character ship maps
  * Prevents false "No ships added yet" states when route/context character lists are narrower than ship overview scope

* **Hangar ownership now uses server-resolved character IDs**
  * Updated `GET /api/group/ships-overview` to include `discord_id` in character payload and return `ownCharacterIds`
  * Updated `FleetView` to prioritize `ownCharacterIds` when deciding which characters belong to the current user
  * Fixes cases where client-side ownership matching failed under v2 identity reconciliation

* **Hangar ownership reconciliation across linked legacy user IDs**
  * Enhanced `GET /api/group/ships-overview` to resolve all `users.id` values linked to the active session Discord account (`users.discord_id`)
  * `ownCharacterIds` now matches by both character `user_id` in the resolved linked-ID set and `members.discord_id` fallback
  * Addresses restored/legacy UUID mismatch scenarios where membership exists but character ownership used a sibling linked user ID

* **Hangar non-blank fallback for unresolved ownership sessions**
  * Updated `FleetView` to render ship-owning characters when personal ownership matching resolves no characters but ship data is present

* **Game settings writes now persist with linked v2 identities**
  * Updated `POST /api/group/settings` membership resolution to authorize against all legacy `users.id` records linked by `discord_id`, not only a single resolved user id
  * Prevents false `403 Forbidden` saves when Auth.js v2 sessions reconcile to a sibling legacy user id in restored/migrated environments

* **Game rank dropdown updates now persist under v2 auth**
  * Added `POST /api/group/members` action `update_rank` with server-side authorization and linked-identity membership resolution
  * Updated `useGroupMembership.updateRank` to use `/api/group/members` under `AUTH_STACK=v2` (cookie auth), keeping direct Supabase writes for v1
  * Fixed `RankManagement` self-edit guard to compare against `member.user_id` (not membership row id)

* **Admins can now edit their own game rank**
  * Updated `RankManagement` to allow self-rank changes when the current user role is `admin`
  * Updated `POST /api/group/members` rank mutation guard to permit self-rank updates for admins while continuing to block self-edits for non-admin roles
  * Updated `src/app/[group]/[game]/tabs/ManageTab.tsx` so rank editing follows the same admin self-edit rule and no longer depends on role-edit visibility

* **Game member lists now sort by rank hierarchy then name**
  * Updated game rank management and game manage-tab member sorting to use game rank hierarchy descending, with display name as the tie-breaker
  * Rank order now follows configured game ranks (for Star Citizen: Admiral > Vice Admiral > Captain > Enforcer > Pirate > Lowlife > No Rank)

* **Rank dropdown option order now matches rank weighting**
  * Updated character and rank-management dropdowns to render rank options highest-to-lowest by hierarchy (instead of lowest-to-highest)

* **v2 character edit/delete no longer fail with false login guard**
  * Updated `useGroupData` to resolve current user id from `GET /api/auth/session` when Supabase client auth is unavailable under Auth.js v2 cookie sessions
  * Fixes "You must be logged in to update a character" / delete guard errors in v2 mode while preserving v1 Supabase auth behavior

* **Character edit modal rank changes now persist across rank-management views**
  * Added members API action `update_user_rank` to update `group_members.guild_rank` by target user id with the same server-side permission enforcement
  * Updated `useGroupData.updateCharacter` to sync rank changes from character edit modal into `group_members.guild_rank` for admin/officer edits, keeping modal rank edits and rank-management ordering in sync
  * Fixed `update_user_rank` API update filter to use resolved target membership id instead of `payload.membership_id` (which is not present for that action), preventing `invalid input syntax for type uuid: "undefined"`
  * Added members API action `update_character_rank` and switched v2 character modal rank updates to this server path so rank changes persist even when client-side Supabase updates are restricted by RLS
  * Updated character card rank display to resolve rank labels from group-configured custom ranks (instead of static game config), preventing raw rank IDs from showing in the UI
  * Fixed game-rank fallback behavior for RoR so it no longer inherits AoC default ranks when no custom RoR ranks are configured
  * Hardened rank label fallback so unknown token-like rank values (e.g. legacy ids) render as empty (`—`) instead of raw values, while preserving readable legacy labels
  * Adds a visible warning banner so ownership reconciliation issues are explicit instead of showing a misleading empty state

* **Hangar data-load effect stabilized**
  * Updated `FleetView` to trigger ship loading from a stable character-ID dependency key instead of a zero-timeout effect tied to unstable array references
  * Prevents canceled/deferred loads that could leave hangar stuck on "No ships added yet" despite available ship data

* **Group page add-game CTA UX refinement**
  * Hid the top header Add Game button when no games are enabled to avoid duplicate CTAs with the empty-state button
  * Increased spacing between available-games copy and header-level Add Game action for clearer visual separation

* **CI lint blockers in filters and landing headers**
  * Replaced remaining hardcoded filter/header literals with i18n keys in `CharacterFilters`, home, and public events surfaces
  * Replaced flagged `<img>` usages with `next/image` in `src/app/page.tsx` and `src/app/events/page.tsx`
  * Added matching locale keys in `public/locales/en-GB.json`, `public/locales/es.json`, and `public/locales/nl.json`

* **Hook test-suite warning cleanup (no suppression)**
  * Stabilized async fetch behaviour in hooks by removing deferred timer-based initial fetches in `useBuilds`, `useGroupData`, and hardening session/cleanup flow in `usePermissions`
  * Fixed multiple hook test mock-chain mismatches that produced runtime warnings like `...is not a function` (Supabase fluent query mocks now match actual query shape in targeted tests)
  * Updated async hook tests to properly await lifecycle updates or wrap hook-mutating calls in `act(...)`, eliminating `not wrapped in act(...)` warnings in affected suites

* **Character lookup profession typing**
  * Fixed `member_professions` transformation in `character-lookup` by narrowing unknown rows to valid `MemberProfession` objects before assigning to `CharacterWithProfessions.professions`
  * Resolves `Type 'unknown[]' is not assignable to type 'MemberProfession[]'` at the character transformation step

* **Build-blocking game tracking relation typing**
  * Fixed `getUserGroupsForGame` mapping in `gameTracking` to handle Supabase relation shape safely when `clans` is returned as an array/object/null
  * Resolves TypeScript incompatibility during production build for group membership relation mapping

* **Subscriber ships auto-sync reliability**
  * Fixed Star Citizen subscriber tier change handling to compare against the pre-update tier value, ensuring add/remove sync logic runs correctly
  * Added a scheduled background sync endpoint (`/api/sync/subscriber-ships`) to apply current-month subscriber ships for all subscriber characters automatically
  * Added Star Citizen loaner reconciliation to the same sync cycle to check pledged-to-loaner mappings and repair missing/stale auto-managed loaner entries
  * Added Vercel cron schedule to run subscriber ship sync daily and update each character's `subscriber_ships_month`
  * Corrected May 2026 subscriber ship data from RSI post `21023-May-2026-Subscriber-Promotions` (Centurion: Dragonfly Black, Imperator: Cutlass Black + Dragonfly Black)
  * Improved subscriber fetch parser to support current RSI "Centurion Subscribers / Imperator Subscribers" text blocks and map ships to canonical app ship IDs
  * Updated sync skip logic to re-validate existing `subscriber` ownership rows before skipping, so stale May ship rows are repaired even when `subscriber_ships_month` is already current
  * Fixed loaner matrix refresh script to run in Node/tsx environments (removed `Bun.write` dependency), parse current RSI markdown table rows, and normalize ship names to canonical IDs
  * Changed loaner matrix updates to a direct data sync workflow (`npm run update-loaners`) that refreshes `sc_loaner_matrix` from RSI without creating new schema migrations
  * Added preview mode (`npm run update-loaners:preview`) and SQL snapshot output (`scripts/generated/refresh_sc_loaner_matrix.sql`) for auditing/manual fallback
  * Removed accidental generation of `supabase/migrations/070_populate_sc_loaner_matrix.sql`; historical 070 remains in `supabase/migrations_archive/` and baseline source comments only

* **Build type-check regressions after dependency update**
  * Fixed `group_members` insert payload typing in `applyToGroup()` by normalizing payload shape and using `approved_at: null` for pending memberships
  * Fixed `SubscriberTier` type import in `/api/sync/subscriber-ships` to import from `src/lib/subscriberShips.ts` (source of the exported type)
  * Resolved CI lint runtime crash (`react/display-name` / `contextOrFilename.getFilename`) by pinning `eslint` to a Next-compatible v9 release
  * Verified with full local install + production build (`npm install` and `npm run build`)
  * Fixed CI lint error in group landing page by changing `loadGroupGames` to a hoisted function declaration before first use (`react-hooks/immutability`)
  * Fixed additional declaration-order lint blockers in public and fleet views (`FleetView`, `PublicClanEventsView`, `PublicEventsView`) and removed their `Cannot access variable before it is declared` errors
  * Fixed a batch of `react-hooks/set-state-in-effect` lint blockers across settings and fleet components by deferring effect-triggered state hydration/fetch calls (`SettingsPage`, `BankTransactionForm`, `GuildIconUploader`, `ClanSettings`, `GameManagement`, `PermissionsSettings`, `RecruitmentSettings`, `ShipsView`)
  * Fixed remaining `react-hooks/set-state-in-effect` lint blockers across hooks by deferring effect-triggered resets and initial fetches (`useAchievements`, `useActivity`, `useAlliances`, `useBuilds`, `useCaravans`, `useEvents`, `useFreeholds`, `useGroupData`, `useGroupMembership`, `useGuildBank`, `useLootSystem`, `useNodeCitizenships`, `useSiegeEvents`)
  * Reduced warning noise with a low-risk cleanup pass: removed unused imports/variables, removed stale eslint-disable comments, tightened event typing in forms, and excluded generated `coverage/**` assets from linting
  * Reduced additional warning noise by scoping intentional static-copy exceptions to a handful of text-heavy UI pages/components (`GroupSettingsPage`, game settings, public events page, footer, game selector, migration banner)
  * Reduced type-warning noise by replacing several local `any` usages with concrete types in character filters, game switching, error handling, game tracking, and character lookup helpers
  * Rolled back the blanket literal-string suppressions and kept those warnings visible while fixing the TypeScript 6/Jest deprecation failure in CI

* Resolved 11 ESLint/TypeScript warnings across 4 files
  * **permissions/route.ts**: Replaced `(upsertError as any)` casting with proper `PostgrestErrorWithDetails` interface
  * **achievements/sync/route.ts**: Prefixed unused `gatheringSkills` variable with underscore
  * **ManageTab.tsx**: Replaced 2x `<img>` tags with Next.js `<Image>` component for improved LCP
  * **CharactersTab.tsx**: Replaced 4x `any` type annotations with proper types (`CharacterData`, `RankLevel`, `CharacterFilters`)
  * **CharactersTab.tsx**: Wrapped 2x hardcoded strings with i18n `t()` function, added translations for `characters.noCharactersFound` across all locales

* **Subscriber ships workflow** - Fixed PR creation and enhanced PR information
  * Organization-level policy updated to allow GitHub Actions to create and approve pull requests
  * Workflow now captures and displays subscriber post URL in PR for easy cross-referencing
  * Automated PR body now includes actual ship names (Centurion and Imperator tier lists)
  * Improved PR details with direct link to RSI source post

* Fixed route configuration and caching issues
  * Corrected Star Citizen route from `/sc/settings` to `/starcitizen/settings`
  * Added documentation that subscriber-ships.ts requires rebuild/redeploy to take effect (config cached at build time)
  * Added warning comment in config file explaining cache invalidation

## \[0.2.0] - 2026-03-09

### Added

* **Automated subscriber ship updates** - GitHub Action that runs monthly to auto-fetch Star Citizen subscriber promotions and create PRs
  * Scheduled workflow runs 1st of each month at 10 AM UTC
  * Scrapes RSI comm-link for current month's subscriber ships
  * Auto-creates PR if successful, or creates reminder issue if fetch fails
  * Significantly reduces manual effort for monthly updates
  * See `docs/STAR_CITIZEN_SUBSCRIBER_UPDATES.md` for details

## \[0.1.3] - 2026-02-13

### Fixed

* Fleet management now allows adding the same ship with different ownership types (e.g., both loaner and pledged MOLE)

## \[0.1.2] - 2026-02-13

### Added

* Version number and build date/time displayed in footer (auto-injected from package.json at build time)
* Version bump enforcement for PRs to main branch (CI check prevents merging without version bump)

### Changed

* Standardized footer across all pages using InlineFooter component (group settings, public group page)
* Ship scraper now filters out paint/skin variants (removed 12 duplicate entries like "Argo Mole Carbon Edition")
* Ships now sorted alphabetically by name instead of by manufacturer

### Fixed

* Markdown linting error (MD024) in CHANGELOG.md by configuring siblings\_only mode for duplicate headings

## \[0.1.1] - 2026-02-12

### Added

* Public groups list on the home page for groups marked public.
* Admin setting to require approval for new members.
* Configurable starting role (trial or member) for new group members.
* Separate Group Settings page accessible from group root (`/[group]/settings`).
* Settings button in group header for admins to access group-wide settings.
* **Automated version management system with changelog validation**
  * `check-changelog.js` script validates CHANGELOG.md is updated with significant code changes
  * `version-bump.js` script automates semver version bumping and CHANGELOG updates with `--commit` flag for one-command releases
  * Pre-commit hook enforces changelog updates for significant changes
  * CI pipeline validates changelog is maintained
  * npm scripts: `version:patch`, `version:minor`, `version:major` for releases
  * Comprehensive [.github/copilot-instructions.md](.github/copilot-instructions.md) for AI assistant workflow automation
* **Automated translation sync validation**
  * `check-translations.js` script ensures all language files (en-GB, es, nl) have matching keys
  * Pre-commit hook prevents commits with out-of-sync translations
  * CI pipeline validates translation consistency
  * npm script: `check:translations` for manual verification
* **Testing infrastructure with Jest and React Testing Library**
* **Phase 1 authentication and permission system test suite: 133 passing tests**
  * Permission system tests (30 tests, 100% coverage)
  * Utility function tests (9 tests, 100% coverage)
  * Game validation tests (8 tests)
  * Authentication system tests (42 tests) - OAuth flows, user profiles, group membership, role management
  * usePermissions hook tests (40 tests) - permission checking, role management, custom overrides, security
* Test patterns for mocking Supabase, React hooks, and async operations
* Testing documentation: TESTING.md, TESTING\_QUICK\_REFERENCE.md, TESTING\_ROADMAP.md
* npm test scripts (test, test:watch, test:coverage) with 50% coverage thresholds
* Missing `guild_bank_manage` permission definition

### Changed

* New joins auto-approve with group-configured role when approval is disabled.
* Manual approval now assigns the group-configured starting role.
* Split settings into Group Settings (recruitment, permissions, games, icon, membership) and Game Settings (game-specific rank management, webhooks).
* Moved member management (accepting/rejecting, role updates, removal) to Group Settings.
* Game-specific settings pages now only show rank management for that game's members.
* Game-specific settings pages now link to Group Settings for group-wide configuration.
* Added `approval_required` and `default_role` flags on groups.

### Fixed

* Restored role colors and creator-first member sorting in member management lists.
* Bug where `guild_bank_manage` permission was referenced but not defined in PERMISSIONS constant
