# Development Deployment

<!-- cspell:ignore libexec NOPASSWD NOSETENV groupplanner -->

The development deployment is **disabled by default** and is separate from
production and the existing synthetic staging project. The CI job publishes
`ghcr.io/pandamonium-gaming/group-planner:dev-<commit-sha>` after the checks
pass, with image metadata identifying it as a development build. It requests a
deployment when the repository variable `DEV_DEPLOY_ENABLED` is `true`, or for
a one-off rehearsal when `DEV_DEPLOY_REHEARSAL_SHA` equals the exact commit
SHA. Automated deployment is enabled after the successful rehearsal below.

The GitHub `Development` environment is restricted to `develop` and has a
dedicated restricted SSH key and pinned host key configured. The SSH key
rejected shell commands and remote forwarding in host tests. On 2026-12-11,
the restricted key also successfully requested the current deployment over
loopback SSH with a temporary registry login. On 2026-12-12, a SHA-specific
GitHub Actions rehearsal deployed successfully, followed by a successful
rerun through the normal automatic-deployment gate. The temporary root-only
key copies were removed; the restricted authorized key remains installed.
The root-owned Compose, Garage and deployment scripts and the restricted sudo
rule have been installed on the host.
An isolated development database and private Garage bucket have been
provisioned with separate credentials. On 2026-12-11, the image for
`af126d1e64552e97ab8a886721a6677c7ccf8d02` from the previous
`group-planner-development` package was deployed manually to those resources
with a temporary registry login, which was removed afterward. The old package
is public and remains in place until the replacement has been verified.
The replacement image for `8d5cf7d2dc612495450da1ab422a706dff9cb1a5` was
published to the public shared package, pulled anonymously and deployed
through the restricted key over loopback SSH. The first publication attempt
was denied by the registry; a retry succeeded, and the cause is unknown.
The standalone migrations and local and public anonymous session checks passed.
A synthetic icon was readable through the application while anonymous direct
bucket access was denied; the fixture was removed. The Discord authorization
redirect used the expected client and callback. The user reported successful
interactive sign-in, and an active development session was confirmed without
inspecting account details. Both GitHub deployment runs passed the local
session check, and the public homepage and anonymous session endpoint passed
afterward.
The dedicated development HTTPS proxy is running. On 2026-12-10, the origin
certificate verified and HTTP redirected to HTTPS. A separate disposable
loopback upstream returned HTTP 200 through both HTTPS paths. On 2026-12-11,
the deployed application's public homepage and anonymous session endpoint
also returned HTTP 200. Certificate renewal remains untested.
The installed Compose and Garage configuration passed a disposable synthetic
host rehearsal on 2026-12-10 using the earlier staging image. This did not
exercise GitHub image publishing, the deployment job or interactive OAuth.

## Preparation

1. Review and merge this work to `develop`. The host executes the published
   image from that branch, so write access to the branch and registry is part
   of the development deployment trust boundary. A SHA tag is not an
   independently verified image provenance assertion.
2. Provision `/opt/group-planner-dev` as a root-owned directory, not writable
   by group or other users. Install the reviewed
   [Compose file](../docker/development/compose.yml) there as `compose.yml`
   and [Garage configuration](../docker/garage/garage.toml) as `garage.toml`.
   Create `dev.env` from the [example](../docker/development/dev.env.example),
   owned by root with mode `600`. Generate a random hexadecimal database
   password, 64 hexadecimal characters for the Garage RPC secret and a
   separate random authentication secret. Use development-only Discord and
   Garage credentials. Never put real secrets in Git or chat.
3. Initialise the isolated Garage volume and create the private `group-icons`
   bucket and a development-only read/write key before the first deployment.
   Record that key only in the root-owned `dev.env`. The deployment refuses to
   continue if the bucket is absent. A fresh database receives the Prisma
   migrations; retaining existing development data requires a separately
   reviewed schema, identity and icon migration.
4. Make the new shared container package public and verify the host can pull
   the development image anonymously. A newly published package may initially
   be private; retain the old package until the replacement is verified.
   The image tag can be changed by registry writers; protect registry
   permissions. Production releases should use verified image digests.
5. Install the reviewed [deployment script](../docker/development/deploy.sh)
   as root-owned, non-writable `/usr/local/sbin/group-planner-dev-deploy` and
   the [SSH command](../docker/development/ssh-command.sh) as root-owned,
   non-writable `/usr/local/libexec/group-planner-dev-ssh`. Grant `deployer`
   password-free sudo **only** for the deployment script; do not grant Docker
   group membership, a general shell command or unrestricted sudo. Validate
   the sudoers entry with `visudo` before installing it:

   ```text
   deployer ALL=(root) NOPASSWD:NOSETENV: /usr/local/sbin/group-planner-dev-deploy *
   ```

   The script validates its sole argument, uses fixed paths and a cleared
   Docker environment, and checks that the requested SHA is the current
   `develop` tip after taking a lock. It fails closed if GitHub is unavailable.
6. Add a dedicated development deployment public key to the `deployer`
   account using an `authorized_keys` entry prefixed with
   `restrict,command="/usr/local/libexec/group-planner-dev-ssh"`. Confirm the
   account permits key-based SSH and that the forced command rejects shell
   access, port forwarding and malformed requests. Put the corresponding
   private key in the GitHub `Development` environment secret `DEV_SSH_KEY`,
   and the independently verified server host-key entry in
   `DEV_SSH_KNOWN_HOSTS`. Do not send either private key or application
   secrets through chat.
7. Configure and test HTTPS for `dev.groupplanner.app` with the pinned
   [proxy Compose file](../docker/development/proxy.compose.yml) and
   [Caddyfile](../docker/development/Caddyfile). Install both together in a
   root-owned directory, then run `docker compose --project-name
   group-planner-dev-proxy --file proxy.compose.yml up -d`. This Linux
   host-networked proxy binds host ports 80 and 443 and forwards only to
   `127.0.0.1:31958`. Caddy stores its certificate and account state in the
   dedicated Compose volumes; preserve them for renewal. The proxy has no
   administrative API. Check DNS, HTTP challenge access, the origin
   certificate and public HTTPS without changing production routing. Any
   future production service sharing these ports must be coordinated with
   this proxy. Configure the development Discord OAuth callback. PostgreSQL
   and Garage remain on an internal network and publish no host ports.
8. Rehearse the complete path with disposable data and verify the image,
   migration, private icon access, interactive OAuth and readiness response.
   To test the GitHub-to-host path without enabling automatic deployments,
   set the repository variable `DEV_DEPLOY_REHEARSAL_SHA` to the current
   `develop` SHA and rerun that commit's successful CI workflow. Remove the
   variable after the rehearsal. The server independently rejects stale SHAs.
   Only after the rehearsal succeeds set `DEV_DEPLOY_ENABLED` to `true`.

The runner serializes deployment requests and rejects stale branch SHAs. The
server applies database migrations before replacing the application, then
checks the anonymous v2 session endpoint. A failed health check fails the job
but does **not** undo a database migration or automatically roll back the
application. Review migrations for compatibility before merging. Development
backups are not configured.

## Temporary snapshot test

On 2026-12-12, `dev.groupplanner.app` was temporarily routed to a separate
disposable copy of the captured production public schema and icon, using the
development Discord OAuth client. This capture was not taken under a write
freeze. Changes made in the test do not affect production or the original
development database and may be discarded. The snapshot contains real data:
normal application access controls apply, and records designated public can
be visible without signing in. The proxy sends a `noindex` header; this is not
an access control.

The snapshot has its own PostgreSQL, Garage bucket and app, bound to loopback
port `31959`. Copied Discord webhook destinations were removed from the working
copy, and standalone notification delivery, achievement sync and ship
maintenance are disabled. The original development stack remains on port
`31958`; automatic development deployments continue to target that stack,
not the snapshot. Discord authorization redirect, public HTTPS, anonymous
session, icon bytes and private object access were checked. Interactive
Discord sign-in and selected application writes were tested by the user.
Second-account permission testing remains outstanding.

The original and snapshot proxy configurations and a root-only rollback
script are retained in `/opt/group-planner-snapshot-dev-20261212`. To return
the hostname to the original development stack, run on the host as root:

```bash
/opt/group-planner-snapshot-dev-20261212/snapshot-restore-development.sh
```

The script refuses to overwrite a proxy configuration changed since the
snapshot switch. Restoring the route does not delete the snapshot resources;
remove those separately only after testing is complete and their contents
are no longer needed.
