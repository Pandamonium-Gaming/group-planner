# Group Planner

[![CI](https://github.com/Pandamonium-Gaming/group-planner/actions/workflows/ci.yml/badge.svg?branch=develop)](https://github.com/Pandamonium-Gaming/group-planner/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/Pandamonium-Gaming/group-planner/branch/develop/graph/badge.svg?token=YourCodecovToken)](https://codecov.io/gh/Pandamonium-Gaming/group-planner)
[![Node.js](https://img.shields.io/badge/node-%3E%3D24.0.0-brightgreen)](https://nodejs.org)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

A comprehensive group management and planning tool supporting multiple MMOs.

> **Inspired by** the original [AoC Group Profession Planner](https://github.com/igonzalezespi/aoc-guild-profession-planner) by Iván González Espí

## Supported Games

* **Ashes of Creation** - Track all 22 professions (Gathering → Processing → Crafting)
* **Star Citizen** - Manage squadrons and ship hangars
* **Return of Reckoning** - Coordinate warband activities

## Features

* 🎮 Multi-game support with game-specific features
* 👥 Group/Squadron/Warband management with role-based permissions
* 📊 Group coverage matrix (AoC) and fleet overview (Star Citizen)
* 🛢️ Group bank, caravan, and economy tracking
* 📅 Event scheduling with RSVP system
* 🔐 Customizable role-based permissions per group
* ⚙️ Discord integration for notifications and recruitment
* ☁️ Cloud persistence - data syncs across all devices
* 🔗 URL-based routing - share group pages with easy access

## Quick Start

1. Clone the repository

2. Copy `.env.example` to `.env.local` and add your Supabase credentials

3. Run `yarn install`

4. Apply database migrations:

   ```bash
   # Login to Supabase
   yarn supabase login

   # Link to your Supabase project (migrations are in supabase/migrations/)
   yarn supabase link --project-ref your-project-ref

   # Apply all migrations to remote database
   yarn supabase db push
   ```

   If required at any point you can reset the database with:

   ```bash
   yarn supabase db reset --linked
   ```

5. Run `yarn dev`

6. Open `http://localhost:3000`

## Deployment

See [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) for full instructions.

### Discord delivery and webhook logs

Apply [migration 013](./supabase/migrations/013_add_discord_webhook_logs.sql)
before deploying the webhook logging feature, separately in each environment.
The server requires `SUPABASE_SERVICE_ROLE_KEY` to write delivery records.

Event notifications use the game's events webhook, then its general webhook,
then the group webhook. Both authentication stacks use the same server endpoint.
All event sends load the saved event for ownership and cancellation checks;
the generic webhook proxy does not accept event or repost requests.
Delivery permissions include the group's saved role overrides.
Saving an event or announcement still succeeds if Discord delivery fails;
the warning does not mean another copy should be created.
Event creators and members with permission to edit any event can use
**Repost to Discord**. Reposts respect the group's notification switch.

Group administrators can open **Group settings → Discord webhook logs** for
paginated delivery history across games, including events, reposts,
announcements, tests, reminders and member welcomes. Logging covers future
attempts only; it does not reconstruct past failures or schedule reminders.
Records contain delivery metadata, HTTP status and sanitised diagnostics,
never webhook URLs, tokens or message payloads. A pending record means the
final delivery status is unknown: check the channel before retrying.
If the log cannot be created, delivery is stopped rather than sent untracked.

### Private Discord administration alerts

Apply [migration 015](./supabase/migrations/015_admin_discord_notifications.sql)
before deploying this feature. Set these **server-only** environment variables
separately for each environment:

* `ADMIN_DISCORD_WEBHOOK_URL`: private site administration channel for newly
  created application accounts and group creation/deletion. Existing account
  logins and profile refreshes do not produce registration alerts.
* `CRON_SECRET`: a strong random secret. The delivery endpoint requires
  `Authorization: Bearer <CRON_SECRET>`; Vercel Cron supplies this automatically.

Group administrators configure a separate webhook in **Group Settings →
Private administration notifications**. This destination receives membership
requests, joins, departures/removals, role changes, permission override changes,
Discord configuration changes and group deletion. It never falls back to the
site, event, announcement or welcome channel. Use a private Discord channel.
Saving a new destination queues a configuration-change alert to that channel;
disabling it queues a final alert to the previous destination.

Database triggers capture changes from both authentication stacks and direct
database writes in the same transaction. Rolled-back writes produce no alerts.
Only changes after migration 015 are captured; there is no historical backfill.
Group/user deletion cannot erase queued notifications. A removal alert does not
distinguish voluntary departure, administrator removal or account deletion.
There is no new banning mechanism.

Messages use display names (falling back to Discord usernames) for actors and
affected accounts, without exposing account UUIDs in the message fields. Deleted
accounts retain their captured subject name where available; missing names are
labelled unavailable. The audit ID remains in the footer for investigation.
Every change type has a distinct colour. Links open the relevant Members,
Permissions, Discord or Admin alerts tab when the group still exists and
`NEXT_PUBLIC_SITE_URL` is configured. Deleted groups have no settings link.
Messages show readable role/permission before-and-after values.
Absent overrides are labelled as default, not as a guessed effective permission.
Actor IDs come from authenticated database requests where available; service-role
changes without that identity explicitly say the actor is unavailable. Admin
webhook saves identify the verified administrator. Messages use native Discord
timestamps. No emails or webhook URLs appear in alerts.
Webhook configuration alerts identify changed fields, never credential values.
Large permission diffs are truncated to Discord's field limit; the private queue
retains the complete change metadata.

The authenticated `/api/admin/notifications/deliver` worker claims up to five
queued deliveries per invocation using PostgreSQL row locks and `SKIP LOCKED`
when the standalone backend is selected; v1 retains its Supabase queue path.
Vercel Cron is configured to run it every minute on **production**; this requires
a Vercel plan supporting that frequency. For local, preview or development
deployments, use an external scheduler with the same authorization header.
Separate databases, secrets and channels prevent cross-environment delivery.

Rate-limited responses are rescheduled (at least one minute, at most five total
attempts). Timeouts, network errors, server errors and interrupted workers are
marked uncertain rather than blindly retried. Interrupted claims become uncertain
after five minutes. Check Discord before any manual recovery; exactly-once
delivery cannot be guaranteed by Discord webhooks. Missing destinations are
recorded as skipped and do not replay automatically after configuration.
The group settings panel shows paginated delivery status and sanitised errors.
Site-wide delivery history is stored service-role-only in
`admin_discord_notifications`; the site-administrator API exposes only sanitised
history to allowlisted site admins, never to group administrators by that role alone.

Admin destinations live in a separate service-role-only table, never in the
member-readable group record. Saved URLs are not returned to the browser.
Queued group deliveries retain their original destination even after replacement
or deletion. Destination versions and audit metadata are retained for service-side
investigation; administrators managing retention must preserve destinations still
referenced by queued deliveries. Delivery history contains no webhook credentials,
emails or complete Discord message payloads.

#### Category switches and site administration

Apply [migration 017](./supabase/migrations/017_admin_notification_categories.sql)
before deploying category controls. All categories default to enabled. Group
admins manage their categories and roles under **Group Settings → Admin alerts**.
Disabling a category skips pending deliveries and records new changes as skipped.
The worker rechecks category settings before sending a claimed alert. An already
started network request cannot be recalled. Re-enabling never replays skipped
alerts. Existing group webhook destinations and role snapshots are preserved.

Set `SITE_ADMIN_DISCORD_IDS` to a comma-separated allowlist of Discord **user**
IDs to grant access to `/admin/notifications`, linked from personal Settings.
An empty allowlist denies everyone; being a group administrator grants no site
access. Authorization uses the verified Discord OAuth identity, not editable
profile fields or request parameters. Site admins can configure category switches,
roles, a private site webhook and inspect paginated site delivery history.
Cron secrets and the administrator allowlist remain server-only configuration.

Until saved in the UI, the site webhook and roles use their existing environment
settings. A saved site webhook overrides the environment; disabling it explicitly
prevents fallback. Saving site preferences overrides the environment role map.
Webhook credentials remain write-only and service-role-protected. Site-wide
changes are audited; disabling configuration-change alerts can suppress their
Discord delivery but not the audit record. Current site preferences apply to
queued site alerts at delivery, while group roles retain their queue-time snapshot.

Settings links are constructed from `NEXT_PUBLIC_SITE_URL`, the group's saved
slug, and a section hash. They are never derived from an incoming request host or
a Discord webhook URL. Keep the site URL correct for each environment.

#### Optional administration role mentions

Apply [migration 016](./supabase/migrations/016_admin_notification_role_mentions.sql)
before deploying role mention configuration. Group Settings is organised into
General, Members, Permissions, Discord, Admin alerts, Recruitment and Games tabs.
Under **Admin alerts**, save one optional Discord role ID per notification type.
Blank means no mention. Enable Discord Developer Mode and use **Copy Role ID**;
do not paste a role name or a `<@&...>` mention. The webhook must be permitted to
mention that role. Saving role mentions is separate from changing the webhook.

Site operators can configure the server-only `ADMIN_DISCORD_ROLE_MENTIONS` variable
as a JSON object until preferences are saved on the site-administrator page, for example:

```json
{"account_registered":"123456789012345678","group_created":"234567890123456789","group_deleted":"345678901234567890"}
```

Only the selected role for that notification type is allowed to be mentioned;
user mentions, `@everyone` and `@here` stay suppressed. The default is `{}` (no
pings). Group role choices are captured when a change is queued, so later edits
do not alter queued notifications. Site role choices are read from the server
environment at delivery. Existing queued group alerts have no role mention.
Invalid role configuration fails explicitly rather than sending an unintended
ping. Site account/group-creation roles cannot be changed by group admins.

To run the migration regression against a development PostgreSQL database,
set `GP_MIGRATION_TEST_DATABASE_URL` and run:

```powershell
node --import tsx --test scripts\__tests__\admin-discord-migration.test.mts
```

The test uses an isolated schema and rolls back all changes. It never sends real
Discord messages.

### Trial character saves

Apply [migration 018](./supabase/migrations/018_trial_character_visibility.sql)
to allow Trial members to read characters as well as create them. Character
saves return the inserted row, so both the insert and read policies must permit
the role. Pending users and non-members remain excluded. Save failures stay in
the character form rather than replacing the group page with a connection error.

The regression runs automatically against disposable PostgreSQL in CI. To run
it locally, set `GP_MIGRATION_TEST_DATABASE_URL` to a loopback PostgreSQL database
named `group_planner_rehearsal_validation`, then run:

```powershell
node --import tsx --test scripts\__tests__\trial-character-migration.test.mts
```

It reproduces the failure before migration, checks approved roles afterward,
verifies pending and unrelated accounts remain denied, and rolls back its
isolated schema and test role.

### Event class composition

Expand a member-view event to see class totals and a roster with separate
Attending and Maybe sections. Supported games are WoW Forever, Ashes of
Creation and Return of Reckoning; Star Citizen has no class composition panel.
WoW characters include their main spec, and Ashes classes use the saved
primary/secondary archetype combination. These are current profile values,
not snapshots taken at signup. Guests count by their recorded class.
Apply [migration 014](./supabase/migrations/014_guest_rsvp_class_registry_ids.sql)
before deploying: guest class storage now accepts game registry IDs such as
`mage` and `ironbreaker` instead of UUIDs. Existing UUIDs are preserved but
remain unknown because no UUID-to-class registry exists. Blank guest classes
remain valid. This does not add a class selector to the existing guest forms.
Unlinked or deleted characters appear as unknown rather than being replaced
by the owner's main character. Declined signups are excluded.
The detailed class roster is not displayed on public event views.

The database regression test uses an isolated schema and rolls back all
changes. Run it against a development PostgreSQL database by supplying
`GP_MIGRATION_TEST_DATABASE_URL` and running:

```powershell
node --import tsx --test scripts\__tests__\guest-class-migration.test.mts
```

Vercel runs installation and builds through Corepack, using the Yarn version
declared in `package.json`. Installation is immutable so deployments use the
committed `yarn.lock` rather than resolving newer dependency versions.

Discord OAuth uses `https://discord.com` as its issuer so callbacks containing
the `iss` parameter can be validated. Run the offline issuer and state
validation regression test with:

```powershell
node --import tsx --test scripts\__tests__\discord-issuer.test.mts
```

## Container Deployment

This repo now includes a general container path for running the app outside Vercel:

* [Dockerfile](./Dockerfile)
* [docker-compose.yml](./docker-compose.yml)

### Build and run with Docker

```powershell
docker build -t guild-planner:latest .
docker run --rm -p 3000:3000 --env-file .env.local guild-planner:latest
```

### Run with Docker Compose

```powershell
docker compose up --build -d
docker compose ps
docker compose logs -f app
docker compose down
```

Notes:

* The app container expects runtime environment values from `.env.local` by default in compose.
* A production override is available in `docker-compose.prod.yml` and expects `.env.production`.
* Start from `.env.production.example` when creating `.env.production`.
* The provided compose files run the **app container only**. Database services are expected to be external/managed and configured via `AUTH_DATABASE_URL` / `DATABASE_URL`.

### Containerized app + db stack (PR-06 migration target)

For Supabase-exit migration rehearsal, use the stack profile that runs both app and Postgres together:

* [docker-compose.stack.yml](./docker-compose.stack.yml)
* [.env.stack.example](./.env.stack.example)

```powershell
Copy-Item .env.stack.example .env.stack
docker compose -f docker-compose.stack.yml up --build -d
docker compose -f docker-compose.stack.yml ps
docker compose -f docker-compose.stack.yml logs -f app
```

Stop stack:

```powershell
docker compose -f docker-compose.stack.yml down
```

Remove stack including database volume:

```powershell
docker compose -f docker-compose.stack.yml down -v
```

Use this profile when you are validating migration behavior, data export/import, or endpoint parity.
It keeps the app and Postgres local and is the right choice for PR-06 rehearsal work.

### Production-like Compose profile

```powershell
docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build -d
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs -f app
docker compose -f docker-compose.yml -f docker-compose.prod.yml down
```

This profile adds:

* container healthcheck
* production env-file (`.env.production`)
* resource limits/reservations metadata for orchestrated deployments

### Production-like app + db stack

Use this when you want the production app settings plus a local Postgres container:

```powershell
docker compose -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.prod.stack.yml up --build -d
docker compose -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.prod.stack.yml ps
docker compose -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.prod.stack.yml logs -f app
docker compose -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.prod.stack.yml down
```

This profile combines:

* production app settings from `docker-compose.prod.yml`
* local Postgres from `docker-compose.prod.stack.yml`
* the same app + db wiring used for migration rehearsal, but with prod compose metadata applied to the app container

Use this profile when you want to validate the production app settings against a local Postgres container.
If you are actively rehearsing Supabase exit migration steps, prefer the plain stack profile instead.

## PR-02 Auth.js Local Validation

For the in-progress Auth.js migration slice (`AUTH_STACK=v2`), use:

* [docs/PR02\_AUTHJS\_VALIDATION.md](./docs/PR02_AUTHJS_VALIDATION.md)

This includes both:

* Docker-first setup (`docker/archived/pr02/docker-compose.pr02-auth.yml`)
* Local-only setup (host app + local Postgres)

Important:

* PR-02 is an incremental migration stage, not full Supabase removal yet.
* Auth/session in `AUTH_STACK=v2` uses Auth.js + Postgres (adapter sessions).
* The app still reads domain data (groups, characters, settings, etc.) from Supabase until later phases.

## Cron Jobs and Manual Triggering

The app has two Vercel cron jobs configured in [vercel.json](./vercel.json):

| Job | Endpoint | Schedule (UTC) |
| --- | --- | --- |
| Achievements sync | `/api/sync/achievements` | `0 0 * * *` (daily at 00:00) |
| Subscriber + loaner sync | `/api/sync/subscriber-ships` | `10 0 * * *` (daily at 00:10) |

### Manual testing endpoints

Use your deployed site URL or local dev URL:

* `https://<your-domain>/api/sync/achievements`
* `https://<your-domain>/api/sync/subscriber-ships`

> There is currently **no separate loaners endpoint**. Loaner reconciliation runs as part of `/api/sync/subscriber-ships`.

Local development examples:

* `http://localhost:3000/api/sync/achievements`
* `http://localhost:3000/api/sync/subscriber-ships`

### Trigger examples (PowerShell)

```powershell
# GET (both endpoints)
Invoke-RestMethod -Method Get -Uri "http://localhost:3000/api/sync/achievements"
Invoke-RestMethod -Method Get -Uri "http://localhost:3000/api/sync/subscriber-ships"

# POST (subscriber sync endpoint also supports POST)
Invoke-RestMethod -Method Post -Uri "http://localhost:3000/api/sync/subscriber-ships"
```

### Expected responses

* `/api/sync/achievements` returns summary counts like `clans` and `achievementsUpdated`.
* `/api/sync/subscriber-ships` returns separate summaries for `subscribers` and `loaners`.

When `APP_DATA_BACKEND=postgres`, `/api/sync/achievements` uses standalone
PostgreSQL only when `STANDALONE_ACHIEVEMENT_SYNC_ENABLED=true` and `CRON_SECRET`
are configured. Requests must include `Authorization: Bearer <CRON_SECRET>`;
otherwise the endpoint remains disabled or returns unauthorized. The standalone
job processes each group's achievement updates transactionally.

## Development

### Standalone PostgreSQL rehearsal (work in progress)

The full Supabase exit is **not ready for application cutover**. Production keeps
its existing Supabase authentication and data paths. The current foundation
provides a verified data copy, Prisma models/migrations and standalone identity,
profile and permission services. Remaining API, browser, storage, realtime and
worker integrations still need conversion and parity testing.

The rehearsal is isolated from the older Compose stacks and existing volumes.
It binds PostgreSQL 17 to loopback port `55439` by default. It does not start
the app, cron jobs or Discord delivery.

```powershell
Copy-Item .env.rehearsal.example .env.rehearsal
# Edit the ignored file: set a unique password and the matching target URL.
docker compose --env-file .env.rehearsal -f docker-compose.rehearsal.yml up -d --wait db
corepack yarn db:rehearse
node --env-file=.env.rehearsal scripts\check-standalone.mts
```

`db:rehearse` reads the development `DATABASE_URL` from `.env.local`; it accepts
only the development Supabase project and a loopback database named
`group_planner_rehearsal`. Target URL parameters are rejected so they cannot
override the checked host or database. It exports the `public` schema and data from one
read-only snapshot into an ignored local archive, closes the source connection,
then restores to the empty local target. Existing targets are never overwritten.
Every table's row count and order-independent content digest must match; foreign
keys and check constraints are restored and validated. Preserve the archive and
manifests for verification; they contain private data and must not be shared.
Backups and local environment files are excluded from Docker builds.

The standalone check uses a **separate** local database named
`group_planner_rehearsal_validation`, provisions it using Prisma migrations and
tests identity preservation, concurrent signup, custom profile names, membership
and permission overrides, private RPC access and immediate session revocation.
It never copies source data into this fixture database. The same check runs in CI
against disposable PostgreSQL.

#### Local production snapshot

The same Docker database server can hold a **separate** database named
`group_planner_production_mirror`. It is a point-in-time application-data copy,
not ongoing replication. It does not replace the development rehearsal or the
validation database, and it never writes to production.

Create that empty database locally first (this fails rather than overwriting an
existing database):

```powershell
docker compose --env-file .env.rehearsal -f docker-compose.rehearsal.yml exec -T db psql -U postgres -d group_planner_rehearsal -c "CREATE DATABASE group_planner_production_mirror;"
```

Set
`REHEARSAL_PRODUCTION_DATABASE_URL` in the ignored `.env.rehearsal` file to its
loopback URL. Supply the production connection URL only through the temporary
server environment variable `REHEARSAL_SOURCE_DATABASE_URL`, then run:

```powershell
try {
    corepack yarn db:mirror-production
} finally {
    Remove-Item Env:\REHEARSAL_SOURCE_DATABASE_URL -ErrorAction SilentlyContinue
}
```

The source is read-only and disconnected before the local restore begins. Only
the production project is accepted in this explicit mode. Existing targets are
never overwritten. The untouched original archive and exact table manifests are
kept in an ignored, timestamped `.backups` directory.

Production's `public.users` foreign key to `auth.users` is deliberately omitted
from the standalone restore. This is recorded in `schema-adjustments.json` and
the archive restore list; application account IDs and table contents remain
unchanged. Unexpected external foreign keys stop the rehearsal. Supabase login
accounts, sessions, tokens and storage file contents are **not** copied.

To recheck the saved copy without connecting to production, pass its specific
snapshot directory:

```powershell
corepack yarn db:check-mirror .backups\<snapshot-directory>
```

The copy contains private profiles, audit history and saved webhook credentials.
Do not share it or start Discord workers, schedulers or an incompletely converted
application against it. Restoring data before audit triggers avoids historical
notification backfill; existing queue entries are preserved, not dispatched.
Keep this snapshot pristine until a separate working-copy/adoption rehearsal is
ready. Do not run `prisma migrate deploy` directly against an imported snapshot:
its application schema is populated but has no Prisma migration metadata.
The mirror check also reads every copied profile, group and membership through
the Prisma services, enforcing read-only database connections and removing
Supabase credentials from the check process.

The checked-in Prisma baseline contains schema only, including existing SQL
functions, triggers, constraints and RLS policies that Prisma cannot generate.
The `auth` helper schema is a temporary, local implementation of imported
actor/policy functions, not a Supabase service; no Supabase auth accounts or
sessions are copied. Browser/service roles have no standalone table or function
access. Auth.js tables live separately in `authjs`, never in application
`public.users`. Do not replace these migrations with schema push operations.

Standalone services are gated by server-only `APP_DATA_BACKEND=postgres` and
`APP_DATABASE_URL`. Their Auth.js adapter uses `AUTH_DATABASE_URL` with an
`authjs`-only search path and requires database sessions plus `AUTH_SECRET`.
Keep `APP_DATA_BACKEND` unset on current deployments. Do not start a mixed
standalone/Supabase application or switch production flags until all runtime
paths, storage migration and interactive OAuth validation have passed.

#### Standalone group icons (MinIO)

Standalone group-icon uploads use a private S3-compatible bucket, served back
through the app so browsers never receive object-store credentials. An optional
Compose overlay runs MinIO when the `standalone` profile is enabled:

```powershell
Copy-Item .env.minio.example .env.minio
# Replace all example credentials in .env.minio with unique, strong secrets.
# Set matching S3_ACCESS_KEY and S3_SECRET_KEY in .env.local.
# Set S3_ENDPOINT=http://minio:9000, S3_REGION=us-east-1,
# and S3_BUCKET=group-icons in .env.local.
docker compose -f docker-compose.yml -f docker-compose.minio.yml --profile standalone up -d --build
```

For the app to use standalone uploads, configure its local environment for the
standalone PostgreSQL/Auth.js path (`APP_DATA_BACKEND=postgres`,
`AUTH_STACK=v2` and `NEXT_PUBLIC_AUTH_STACK=v2`) as described above; do not
change those flags on current deployments.

The MinIO API and console are bound to loopback ports 9000 and 9001. MinIO data
persists in the `minio_data` volume. The one-shot initializer creates the
private `group-icons` bucket and a bucket-scoped application credential; the
application credential may read, write and delete objects only in that bucket.
For deployments with an externally managed MinIO/S3 service, configure
`S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY` and `S3_SECRET_KEY`
with a bucket-scoped account instead. Pin the MinIO and MinIO Client image
versions with `MINIO_IMAGE` and `MINIO_MC_IMAGE` in Compose's interpolation
environment (for example, the project `.env` file) when deploying.

Uploads are limited to 5 MB and JPEG, PNG, GIF or WebP content. Existing
`group_icon_url` values that still point to Supabase Storage remain unchanged;
copy existing objects to the standalone bucket before disabling the legacy
storage service.

The standalone profile GET/PATCH, public group listing, signed-in group lookup
and permission endpoint now use PostgreSQL services. Profile writes target only
the signed session's application account; group discovery excludes webhook
credentials.

The member API now supports standalone self/roster reads, applications,
approval/removal, role/rank changes and character/profession CRUD. Mutations
enforce effective role overrides, ownership, officer hierarchy and group/game
scope in the database transaction. Main-character replacement and character/member
rank updates are atomic; imported audit triggers receive the signed actor.
Game configuration reads and administrator add/archive/unarchive operations also
use PostgreSQL. Permanent removal follows the released Game Management workflow:
an administrator must archive the game and confirm its registry name; the last
game cannot be deleted. Deletion removes only that group's game-tagged data,
resets its game settings and queues one actor-attributed alert without delivering
it. Untagged recruitment applications and group-wide data are retained.
The released migrations 019–023 are carried forward as standalone migrations
005–009; applied baseline/auth/loaner migrations are unchanged. Database insert
guards reject stale writes for removed games, including writes racing deletion.
The v2 hooks do not retry failed operations against Supabase.
Pending applicants can read their own status without private roster access.

Recruitment, Discord and game-rank settings now use standalone PostgreSQL.
Effective `recruitment_manage` controls recruitment fields (including visibility
and WoW fields) and application reviews; `settings_edit_roles` controls game
rank configuration; `settings_edit` controls Discord webhooks and notification
switches. Role managers no longer gain webhook access through this endpoint.
Only explicitly requested, authorized fields are selected. Mixed-field updates
are atomic; unknown fields, invalid flags, untrusted webhook URLs, malformed
Discord role IDs and invalid/duplicate ranks are rejected. Text is limited to
10,000 characters, webhook URLs to 2,048 characters and custom ranks to 100
unique IDs/hierarchy levels with names/IDs up to 100 characters.
Reviews use the signed application account and server time, remain editable
after review, and do not create memberships. Removed-game settings reject stale
writes; archived-game and legacy group settings remain editable.
The v2 panels load authoritative settings, show failures and never retry against
Supabase or save defaults after a failed read. Authenticated webhook tests,
saved event/announcement notifications and admin-only delivery-log reads use
standalone PostgreSQL when selected; v1 continues to use the legacy path. The
admin-notification queue worker remains separate from these interactive sends.

Events, announcements and member/guest RSVPs now have standalone PostgreSQL
paths. Reads and mutations enforce effective permissions, signed ownership and
group/game/character scope. The separate `events_manage_rsvps` permission grants
on-behalf member changes and guest removal to Admins and Officers by default;
event edit/delete permissions do not grant roster management. The standalone
permission editor supports explicit role overrides and reports failed loads
without saving defaults. Admin and pending permissions remain immutable.

Members and guests share one automatic FIFO waitlist. Only Attending consumes
capacity; Maybe does not. Total, per-role, combined DPS and Return of Reckoning
category limits apply. Null limits are unlimited; zero limits queue everyone
for that slot. Promotion skips entries whose role cannot fit or whose member
or character is no longer eligible. Repeating the same queued role keeps its
place; changing role joins the back. Slot release, capacity increases and event
reopening promote eligible entries atomically. Capacity reductions never evict
confirmed attendees. Started/cancelled events reject new or changed signups but
allow withdrawal. Guest removal is organizer-managed; anonymous self-withdrawal
is not implemented. Public reads exclude RSVP notes and guest emails, and allied
registration verifies signed membership and a shared active alliance.

Standalone migrations 010–011 add the waitlist enum/queue timestamps and nullable
RSVP-management and guild-bank permission overrides. They have been applied only
to the synthetic validation database, not the pristine production mirror.
The mirror checker explicitly reports when its older schema cannot run the
current permission service; profile/discovery and exact snapshot checks still
run, with current permission behavior tested on the migrated synthetic database.
Event consumers show failures without remote retries. Discord notification
delivery remains separate, unconverted work; do not start the mixed runtime.

Administrator character export/import now also uses the standalone PostgreSQL
backend. Exports retain the 1,000-character and 2 MB limits. Imports validate the
versioned file, require an explicit `IMPORT` confirmation, resolve owners by
Discord ID only among approved members of the destination group, and warn when
an owner cannot be linked. The database preview token covers the imported data,
owner mapping and current destination roster; stale previews reject the import.
All character, profession and ship changes apply atomically. Only signed group
admins can export or import, and archived destination games cannot be imported
into. The legacy Supabase path remains only for the v1 compatibility branch.

Achievement definitions and group progress now use standalone PostgreSQL APIs.
Approved Admins, Officers and Members can read achievements; only Admins and
Officers can run derived progress sync or edit manual progress. The server
calculates the existing member, siege, bank deposit, completed caravan, event,
weekly activity and profession mastery requirements from canonical application
tables and saves sync results transactionally. Manual updates are bounded
non-negative integers and attribute first unlocks to the signed account. The v2
hook clears stale achievement data and reports failed reads; it does not retry
through Supabase.

Site-wide and group administrator-notification settings and history also use
signed PostgreSQL APIs. Site access is checked against the configured Discord
administrator allowlist, group settings remain Admin-only, webhook URLs are
never returned to clients, and preference changes retain their audit records
and disabled-category queue handling. The delivery worker uses PostgreSQL in
standalone mode; its cron was not started during local validation. Other
interactive webhook sends and metadata-only delivery-log reads also use
PostgreSQL in standalone mode; all Discord requests in local tests are stubbed.
The signed-in home page loads approved group memberships from the app-owned
`/api/groups/mine` endpoint in standalone mode; pending group requests are not
included.

Public group profile summaries and recruitment application submissions also
use standalone PostgreSQL. The public endpoint returns an explicit group
projection, configured games and summary counts without exposing private group
settings or credentials. Application submissions are size- and field-bounded
and recheck public/recruitment state and enabled games under a transaction lock;
v1 retains the existing Supabase implementation.
Group-specific public-events pages also resolve their group through PostgreSQL
in standalone mode; the legacy Supabase lookup remains for v1.
Alliance group search uses a bounded PostgreSQL search of public groups in
standalone mode and retains the Supabase search for v1.
The global migration banner checks admin membership and migration history
through authenticated PostgreSQL access in standalone mode.
Game selections are tracked through an authenticated PostgreSQL upsert in
standalone mode; user identity comes from the session, not the client request.

Party lists and party/roster mutations also use signed PostgreSQL APIs in
standalone mode. Effective party permissions are checked server-side; roster
assignments cannot attach characters from another group.

Siege event and roster reads and mutations use signed PostgreSQL APIs in
standalone mode. Event changes require creator ownership or the roster-edit
permission, and signups are restricted to the signed-in user's characters in
the same group.

Activity summaries and inactivity alerts also use signed PostgreSQL APIs.
Members can view their own summaries, while group activity and alert
acknowledgement are restricted to Admins and Officers. Activity entries and
character ownership are attributed to the signed-in account.

Freehold and building reads and mutations use signed PostgreSQL APIs as well.
Owners and group Officers/Admins can manage records; freehold and owner
character IDs are checked against the selected group.

Caravan events, escort signups and waypoint reads/mutations also use signed
PostgreSQL APIs. Group members can view caravans, while creators and
Officers/Admins can manage events and waypoints. Escort signups are restricted
to the signed-in user's characters in the same group.

Node citizenship distribution reads and owner/officer updates also use signed
PostgreSQL APIs. Citizenship changes are scoped to a character in the selected
group, with node type and stage validated on the server.

Alliance reads and management now use signed PostgreSQL APIs as well. Alliance
leaders manage settings and memberships; active members with invite permission
can invite groups, and only target-group Officers/Admins can respond to
invitations or leave. Membership capacity and group roles are checked server-side.

Guild bank reads, settings, inventory/gold transactions and resource requests
also use signed PostgreSQL APIs. Deposits and withdrawals enforce effective
permissions and the bank's configured minimum role; inventory changes and
transaction records are atomic, as are gold adjustments and request fulfilment.
Resource requests are limited to the caller's own group and characters, while
review and fulfilment require bank-management permission.

Loot-system settings, DKP balances and loot history also use signed PostgreSQL
APIs. Group Members can read the leaderboard and history; only Admins and
Officers can change settings, award/deduct points, record loot or distribute
drops. Character and siege references must belong to the same group, and DKP
balances, audit entries, loot awards and bulk point awards are transactional.

The build library now uses standalone PostgreSQL for reads, create/update/delete,
copying, likes and threaded comments. Public builds are readable anonymously;
private builds belong to their creator; group-only builds require Member,
Officer or Admin membership (Trials and pending applicants are excluded).
Only the creator can edit/delete a build. Copy/like/comment operations check
source visibility, and comment parents must belong to the same build.
Copies are private and require approved membership in any destination group.
Trials may create private/public group-associated builds and private copies,
but cannot publish or browse other users' group-only builds.
Like requests are idempotent, and like/copy counts update transactionally.
The v2 library uses signed identity and current group IDs for its collections,
shows mutation errors and never retries failed requests against Supabase.

Star Citizen ship overviews and add/remove operations now use PostgreSQL too.
Mutations require the configured minimum ship role (Member by default) **and**
the saved ship permissions. Officers cannot manage peer/administrator ships.
Subscriber tier changes reconcile perks and the saved month in the character
transaction; resync uses the saved tier, not a client-supplied entitlement.
Owned ships are preserved. Missing monthly promotion data rejects subscriber
changes/resync with HTTP 409 without saving partial changes; clearing a tier
still removes its perks, and unrelated edits remain available.

Standalone migration `20261103000400_loaner_delete_trigger` changes loaner cleanup
to run after pledge deletion so character/group cascades cannot delete the same
loaner twice. Existing shared-loaner behaviour remains covered by PostgreSQL
tests. Neither this migration nor any auth changes have been applied remotely.

The standalone `/api/sync/subscriber-ships` maintenance path is **disabled by
default**. It requires both `STANDALONE_SHIP_MAINTENANCE_ENABLED=true` and a
valid `Authorization: Bearer <CRON_SECRET>` header. Do not enable it against the
pristine production mirror. It reconciles loaners and subscriber ships in
per-character transactions, skips archived/disabled games and returns a failure
status if any character fails. No scheduler has been started.

These paths are exercised in the disposable validation database, never in the
pristine production mirror. Other feature routes, browser consumers, storage,
realtime, application-triggered webhook endpoints and operational tooling still
need conversion. Do not start the full app with copied production data yet.

Stop just this rehearsal without deleting its data:

```powershell
docker compose --env-file .env.rehearsal -f docker-compose.rehearsal.yml stop db
```

### Testing

We use **Jest** and **React Testing Library** for comprehensive test coverage.

```bash
# Run all tests
yarn test

# Run tests in watch mode (auto-rerun on changes)
yarn test:watch

# Generate coverage report
yarn test:coverage
```

**Documentation**:

* [TESTING.md](./docs/TESTING.md) - How to write and run tests
* [TESTING\_ROADMAP.md](./docs/TESTING_ROADMAP.md) - Testing improvement plan
* [TESTING\_QUICK\_REFERENCE.md](./docs/TESTING_QUICK_REFERENCE.md) - Quick checklist for developers

**Current Coverage**: 133 tests passing with 100% coverage on tested modules (permissions 30, utils 9, gameValidation 8, auth 42, usePermissions hook 40)

### For AI Agents & Contributors

* **[.github/copilot-instructions.md](./.github/copilot-instructions.md)** - Quick reference for code patterns, version management, and logging (start here!)
* **[.AI-INSTRUCTIONS.md](./.AI-INSTRUCTIONS.md)** - Comprehensive guide with lessons learned, security considerations, and troubleshooting

These documents cover critical lessons from development, including:

* Permission system specifics (common naming gotchas)
* Database migration best practices
* Role hierarchy and permission checks
* Changelog maintenance
* Common issues and solutions
* **PowerShell commands** (preferred over Unix-style commands)

### Development Environment

> This project uses **PowerShell** for command-line operations. Use PowerShell cmdlets instead of Unix commands (e.g., `Get-ChildItem` instead of `ls`, `Remove-Item` instead of `rm`).

## Tech Stack

* [Next.js 16](https://nextjs.org/) - React framework
* [Tailwind CSS](https://tailwindcss.com/) - Styling
* [Supabase](https://supabase.com/) - Database & real-time sync
* [Lucide React](https://lucide.dev/) - Icons
* [Vercel](https://vercel.com/) - Hosting

## License

MIT
