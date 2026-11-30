# Deploy review: production images, edge proxies and the deploy pipeline (2026-11-27)

- Status: review done; fix PRs 360, 362 to 365, 367 and 379 to 382 merged (2026-11-30), each with an independent QA pass; host changes for D1, D4, D7, D8 and D19 applied on the test server under the owner's grant (section 5). Owner items left: section 5, "Left for the owner".
- Source: `docs/HANDOFF.md` section 2 item 3 ("an independent review of the images, proxy and deploy workflow").
- Checked against `main` at `4ff58978` (2026-11-27). Line numbers refer to that commit.
- Scope: `Dockerfile`, `.dockerignore`, `infra/docker-compose.prod.yml`, `infra/proxy/` (nginx, Caddy), `infra/docker/stop-linger.sh`,
  `infra/deploy/fluxkit-deploy`, `.github/workflows/deploy.yml` (and the image jobs of `ci.yml`), `.github/dependabot.yml`,
  `scripts/deploy-smoke.sh`, `docs/deployment.md`, `docs/plans/2026-11-10-hetzner-first-deploy.md`, `docs/plans/2026-11-12-deploy-workflow.md`, ADR 0057.
- Method: three independent passes that did not see each other's findings: Codex `gpt-6.2-astra` (high effort, read-only), a Claude
  Sonnet subagent, and the orchestrator (Claude Opus). Findings below were merged and each one used for a fix was re-checked in the
  files. Read only from outside the host: public response headers of the test server and GitHub repository settings
  (`gh api`). Nothing on the test server was read or changed over SSH.

Severity: **critical** = a single leaked credential or one mistake gives host control or loses data; **high** = a likely failure
that loses data, breaks a deploy or leaks a secret; **medium** = real but needs an unusual condition; **low** = hardening.
Found by: C = Codex, S = Sonnet, O = orchestrator.

## 1. Findings

### Critical

| # | Finding | Evidence | Failure scenario | Proposed fix | Status |
|---|---|---|---|---|---|
| D1 | The deploy SSH key is root on the host: the client supplies the Compose file the host runs (C, S, O) | `infra/deploy/fluxkit-deploy:207-217` extracts `infra/` from stdin and only checks that `docker-compose.prod.yml` exists; `:48`, `:167`, `:224` run it with Docker as root; `deploy.yml:145` defaults `DEPLOY_USER` to root; `docs/plans/2026-11-12-deploy-workflow.md` ("The key can only start a deployment of a tag, not run a shell") and `docs/deployment.md:274` overstate the forced command | Whoever gets `DEPLOY_SSH_KEY` (a leaked repository secret, a compromised action in the deploy job) sends a tar whose Compose file mounts `/` into a privileged container: root on the host, all data and secrets | The host must not trust the archive: either keep the Compose file on the host and send only the sha, or verify the archive against the commit from a source the key holder cannot forge (for example fetch `infra/` from GitHub by full sha; a private fork needs a read token), or sign release manifests. Reject non-regular tar members. Plus: secrets behind the `production` environment with a required reviewer (D10) | Owner (host trust model, section 3) |

### High

| # | Finding | Evidence | Failure scenario | Proposed fix | Status |
|---|---|---|---|---|---|
| D2 | Real env files in the checkout enter the images (C, S) | `.dockerignore:15-20` excludes `.env`, `.env.*` (root only) and `infra/production.env`, not `infra/meilisearch.env` or copies such as `infra/production.env.bak`; `Dockerfile:38` `COPY . .`; `:77`, `:92` copy `/app` into both runtime images; `docs/deployment.md:49` tells operators to create `infra/meilisearch.env` before `build` (`:109`) | An operator follows the runbook and builds on the host or a laptop: the Meilisearch master key (and any env backup) sits in `/app/infra/` of the API and storefront images; a pushed image leaks it. The CI deploy path builds from a clean checkout and is not affected | Exclude every `*.env` and `*.env.*` (keep `*.env.example`) at any depth; `deploy-smoke` plants marker env files and fails if any image contains one | PR 362 |
| D3 | A deploy runs migrations without any backup when the backup command is missing (C, S, O) | `infra/deploy/fluxkit-deploy:227-232` logs "no backup taken" and continues to `start_release` (migrations) | A new or rebuilt host without `/usr/local/sbin/fluxkit-backup` applies an irreversible migration with no recovery point | Refuse to deploy without an executable backup command unless the operator sets `FLUXKIT_DEPLOY_ALLOW_NO_BACKUP=1` (the smoke test uses a stub backup) | PR 363 |
| D4 | The backup script is not in the repository; no off-host copy; restore only tested on an empty database (C, S, O) | Host-only `fluxkit-backup` (`docs/plans/2026-11-10-hetzner-first-deploy.md:76-79`, `:144`, `:155`); `docs/deployment.md:297` "A restore has never been tested" | Losing the disk loses the database, the media and every local backup together; a client fork has no backup tooling at all | Ship `infra/backup/` (dump + media, retention, an off-host hook) and a restore drill in the repository; the owner picks the off-host target and runs a restore of real data on another host | Owner (off-host target, drill); repository script: follow-up |
| D5 | A dropped SSH session kills the rollout mid-way and a rerun loses the rollback target (S, O) | `infra/deploy/fluxkit-deploy` sets no `trap` for HUP/PIPE and logs to the SSH channel (`:32`); `deploy.yml:149-152` (no `ServerAliveCountMax`, runner can be cancelled); env tag and `current` switched before health (`:234-236`); a rerun overwrites `.pre-deploy` (`:234`) and reads the new tag as `previous_tag` (`:203`) | Runner lost or job cancelled during `roll_service`: the next `log` hits a closed pipe, the script dies with new and old replicas mixed and no rollback; the next run treats the half-deployed tag as "previous" | The host script ignores HUP/PIPE and keeps writing to a host log file when the client is gone, so it always finishes or rolls back; the client only streams it | PR 365 |
| D6 | Automatic rollback cannot work after a migration, and a partial core/feature migration is possible (C, S) | `apps/api/src/database/migrate-command.ts:291-294` (core and each feature commit separately; a failing feature leaves core migrated); the old migrator refuses a newer database (`:247-258`); `fluxkit-deploy:246-255` | Core migrates, a feature migration fails: the rollback runs the previous release's migrator, which refuses, so rollback "fails" with old replicas still serving a changed schema; a restore of the pre-deploy dump loses orders taken since | Document "fix forward" as the default after a migration; record journal positions before and after `migrate` and report the real state; enforce additive (expand/contract) migrations by review checklist or lint | Follow-up (design) |
| D7 | Memory limits exceed the host (C, S, O) | `infra/docker-compose.prod.yml:74` (Meilisearch 1g), `:105` (Redis 256m), `:147` (API 1g), `:185` (storefront 1g) = 3.25 GiB; Postgres (`:38-56`), migrate and edge unlimited; a rollout adds one more 1g replica; host 1.9 GiB RAM + 4 GB swap (`docs/plans/2026-11-10-hetzner-first-deploy.md:18`, `:139`) | An image upload or reindex during a rollout swaps the host, health checks time out (failed deploy) or the OOM killer takes Postgres | Measure peak use on the host, then size limits that fit (with a Postgres limit and `oom_score_adj`), or a bigger host; check `MemAvailable` before staging a replica | Owner (needs host measurement) |
| D8 | The API connects as the Postgres superuser that owns every table (C, S, O) | `infra/docker-compose.prod.yml:27` (`DATABASE_URL` from `POSTGRES_USER`, the image's superuser), `:122`, `:138` (whole env file to `api`); `docs/deployment.md:201-229` describes the split as a manual step | An SQL injection or API compromise can disable the journal triggers, drop tables or run `COPY ... TO PROGRAM` inside the Postgres container | Create the runtime role (documented SQL), give `migrate` the owner URL and `api` only the runtime URL; then run e2e under that role | Owner (changes the live database) |

### Medium

| # | Finding | Evidence | Failure scenario | Proposed fix | Status |
|---|---|---|---|---|---|
| D9 | Images are deployed by a mutable tag, not by digest; CI smoke-tests different bytes (C, S, O) | `deploy.yml:80`, `:93`, `:109` push `<sha7>` tags; `fluxkit-deploy:224` pulls by tag; release digest covers Compose and env only (`:35-40`); `ci.yml:291-300` builds separately; Docker Hub token is read and write (`deploy.yml:11`) and the image repositories are public | Anyone with the Docker Hub token overwrites a tag; the next redeploy or rollback runs that image with production secrets | Pass the pushed digests to the host and pull `@sha256`; a write token for CI only, a read-only token (or none, if public) on the host; private repositories for client forks | Owner (changes the SSH protocol and tokens) |
| D10 | GitHub settings do not protect the deploy: secrets are repository-wide, the `production` environment has no rules, the ruleset lets admins bypass and does not block force-push (O; C, S as unverified) | `gh api`: environment `production` `protection_rules: []`; ruleset `main: require CI` with `bypass_actors` RepositoryRole 5 "always", rules = required checks only; `allowed_actions: all`, `sha_pinning_required: false`; `deploy.yml:116-131` | A push that bypasses CI or a force-push lands on main; a workflow on any branch can read `DEPLOY_SSH_KEY` | Move `DEPLOY_SSH_KEY` and `DOCKERHUB_TOKEN` to the `production` environment (deploy branch `main` only, optional reviewer); add non-fast-forward and deletion rules; consider requiring SHA pinning once D11 lands | Owner (repository settings) |
| D11 | Actions are pinned to moving major tags in the workflow that holds the deploy secrets (C, S, O) | `deploy.yml:51`, `:66`, `:67`, `:74`, `:87`, `:103`, `:126`; same in `ci.yml` | A compromised `docker/login-action` or `build-push-action` release reads `DOCKERHUB_TOKEN` or poisons the images | Pin every action to a full commit SHA with a version comment; Dependabot keeps bumping them | PR 367 |
| D12 | A manual deploy skips the "CI passed" check (C, S, O) | `deploy.yml:39-42` (`workflow_dispatch` short-circuits the CI conditions), `:59-63` checks only ancestry | A commit whose CI failed (pushed through the admin bypass, D10) is deployed by hand | On a manual run, require a successful `CI` run of the exact sha on `main` (GitHub API) before building | PR 364 |
| D13 | Infrastructure images float and are pulled on every deploy; Dependabot does not see them (C, S, O) | `infra/docker-compose.prod.yml:39` `postgres:17-alpine`, `:87` `redis:8-alpine` (Meilisearch `v1.55.0` exact but no digest); `fluxkit-deploy:224` pulls every service, `:167` recreates changed ones; `dependabot.yml:21-24` uses the `docker` ecosystem (Dockerfiles only) on `/infra` | An application release silently swaps the Postgres or Redis image, recreating the only database mid-deploy with an untested image | Pin the three images by tag and digest in the production example (the development stack too, for parity) and add a `docker-compose` Dependabot entry so updates arrive as reviewed PRs | PR 360 |
| D14 | Migrations that need all senders stopped cannot be honoured by the automatic rollout (C) | `docs/deployment.md:381`, `:400` (0016 and 0018 cutovers require every old API stopped); `fluxkit-deploy:167-181` migrates while old replicas serve | A future migration of that class runs while old senders still send: duplicate or lost mail state | Mark such releases (release notes or a marker file) and have the host script refuse an automatic rollout for them; run them in a maintenance path | Follow-up |
| D15 | Old and new storefront builds overlap during a rollout; a page from one can request assets only the other has (C) | `scripts/deploy-smoke.sh:108-114` (the "next release" reuses the same images), `infra/proxy/nginx/templates/fluxkit.conf.template:31` (`hash $request_uri`), `fluxkit-deploy:150-160` | During the overlap (at least 11 s per rolled service) a visitor gets HTML from the old build and a 404 for a chunk hashed to the new replica: a broken page until reload | Verify with two different builds; then keep old static assets available (Next `deploymentId`/skew protection, or a shared asset directory served by the edge) | Follow-up (verify first) |
| D16 | Failure output (migration errors with Postgres `detail`, 50 lines of API logs) goes to the public Actions log (C, S, O) | `fluxkit-deploy:170` (foreground migrate output), `:247` (`compose logs --tail 50 migrate api`); `migrate-command.ts:161-173` keeps `detail`, `hint`, `where`; repository is public | A unique-constraint failure prints `Key (email)=(customer@...)` into a public log | Keep detailed logs in a host file (mode 600) and send the client only status lines and the file path | PR 365 |
| D17 | No rate or connection limits at the edge (C, S, O) | `infra/proxy/nginx/templates/fluxkit.conf.template` has no `limit_req`/`limit_conn`; Caddyfile none | A burst of cold `/_next/image` or search requests saturates the one vCPU before any API window applies | Measure, then add per-address `limit_conn` and a `limit_req` for image optimisation and other expensive routes, with room for payment and email callbacks | Follow-up (needs measurement) |
| D18 | Rollback restores the env file as edited just before the deploy; the Meilisearch env has no saved copy (C) | `fluxkit-deploy:234`, `:248` copy the live env file; `:38` hashes the Meilisearch env but never saves it | An operator enables a feature or a wrong provider key, deploys; the "previous" release restarts with the same bad env and fails too | Keep the env files of the last successful release (`.last-good`) and restore those | Follow-up |
| D19 | Host hardening not done: password SSH, no host firewall (S) | `docs/plans/2026-11-10-hetzner-first-deploy.md:160` (`PasswordAuthentication yes`, ufw inactive; Hetzner Cloud Firewall unchecked); current state unverified | Password guessing against root SSH | Key-only SSH, a firewall allowing 22/80/443, a non-root deploy user in the `docker` group | Owner (host) |
| D20 | Disk: release directories and failed releases accumulate; the low-space warning reaches only the journal (C, S) | `fluxkit-deploy:207-217`, `:240-242`; `docs/deployment.md:319-324`; plan `:199-208` | Full disk stops Postgres and the backup that would rescue it | Preflight free space before pull and backup; expire old release directories; send the alert somewhere a person reads | Follow-up |
| D21 | Migrations run without `lock_timeout` against the live database (S) | `apps/api/src/database/migrate-command.ts` sets none (only a spec does); `fluxkit-deploy:170` (600 s) | A migration waiting for an `ACCESS EXCLUSIVE` lock blocks every query behind it; old replicas fail health and restart | Set `lock_timeout` (and a `statement_timeout`) in the migrator session; long index builds `CONCURRENTLY` outside the transaction | Follow-up (touches the migrator) |

### Low and info

| # | Finding | Evidence | Proposed fix | Status |
|---|---|---|---|---|
| D22 | The edge container is recreated on every release: a few seconds of refused connections (C, S) | ADR 0057 "edge remains one container"; `infra/docker-compose.prod.yml:191` | Accepted in ADR 0057; a reload-only edge or a second listener later | Accepted |
| D23 | Success is declared (and images pruned) before the public check; storefront health accepts any status below 500 (C, S) | `fluxkit-deploy:238-243`; `deploy.yml:153-160`; `Dockerfile:101-102` | Check `/store/config` and a storefront page through the edge on the host before success and pruning | Follow-up |
| D24 | Workflow timeout (60 min) is shorter than the documented worst-case deploy plus rollback (C) | `deploy.yml:121`; `docs/deployment.md:260` | Covered by D5 (the host finishes on its own); raise the client timeout or reconnect to the host log | Partly by the D5 fix |
| D25 | No `X-Content-Type-Options` on API and `/media` answers at the edge (S, O) | `curl -I https://fluxkitcore.com/store/config` (2026-11-27): only HSTS; `proxy-to-api.conf` | Add `nosniff` at the edge for API locations (repeat HSTS: a location `add_header` stops inheritance) or in the API | Follow-up |
| D26 | Caddy routes `/store` and `/media` without a body limit (O) | `infra/proxy/caddy/Caddyfile:65-68` (nginx default 1 MiB) | `request_body { max_size 1MB }` on that handle | Follow-up |
| D27 | CDN instructions do not require closing the origin to direct traffic (C) | `docs/deployment.md:72`, `:89`; ports published on all interfaces (`docker-compose.prod.yml:198-200`) | With `TRUST_PROXY=2`, require an origin allowlist (CDN ranges only) | Follow-up (docs) |
| D28 | "Database first, then media" backup order has an exception: job 4 deletes abandoned upload files (C) | `docs/deployment.md:294`; `apps/api/src/jobs/delete-abandoned-uploads.job.ts:35-68` | Document; tolerate missing unattached files in the restore drill | Follow-up (docs) |
| D29 | Redis password on the command line (visible in `docker inspect`); Postgres container not read-only or capability-limited; `env_value` parsing takes duplicates and CR literally; Corepack fetches pnpm without a hash; any `Host` header is served (C, S) | `infra/docker-compose.prod.yml:90-93`, `:38-56`; `fluxkit-deploy:55`; `Dockerfile:29`; template `:74` | Hardening when touched | Info |

## 2. Fixes in this round (non-red-zone, one PR each)

Changes to `infra/deploy/fluxkit-deploy` reach the test server only when the owner reinstalls it
(`install -m 0755 infra/deploy/fluxkit-deploy /usr/local/sbin/fluxkit-deploy`); until then the host runs its current copy.
Image and Compose changes deploy automatically on merge, like every merge to `main`.

Roles: Developer Codex `gpt-6.2-sol` (D2, D3, D5/D16, D12) or the orchestrator (D11, D13, mechanical); QA Codex `gpt-6.2-astra`
(a different model). QA findings fixed before CI: env editor backups (`*.env~`), an absolute backup path, locking before the
upload, refusing an archive cut at a member boundary, log writes that cannot block a rollback, multi-line SSH commands,
private log modes checked by the smoke test, and a docs note that the manual-deploy check relies on D10. Not taken (stated in
the PRs): a race in the smoke test's marker cleanup, lock-file truncation, job-wide `actions: read`.

| Finding | PR | Branch | Regression check |
|---|---|---|---|
| D13 | 360 | `chore/pin-infra-images` | `compose` and `deploy-smoke` CI jobs start the pinned images (CI green) |
| D2 | 362 | `fix/dockerignore-env-files` | `deploy-smoke` plants marker env files before the build and fails if any image contains one |
| D3 | 363 | `fix/deploy-requires-backup` | `infra/deploy/fluxkit-deploy.spec.sh`; `deploy-smoke` uses a stub backup and checks it ran |
| D5, D16 | 365 (on 363) | `fix/deploy-survives-disconnect` | spec (summary isolation, log retention, truncated archive); `deploy-smoke` cuts a client off mid-deploy, checks completion, private log modes and no container output on the client |
| D12 | 364 | `fix/manual-deploy-needs-ci` | `actionlint`; not run for real (a manual run deploys) |
| D11 | 367 (on 364) | `chore/pin-actions-sha` | `actionlint`; CI runs with the pinned actions |
| D4 | 379 | `feat/backup-scripts` | `infra/backup/fluxkit-backup.spec.sh` (fake Docker and restic); `deploy-smoke` runs a backup and restore drill after a release |
| D7 | 380 | `chore/configurable-memory-limits` | `deploy-smoke` starts the stack with the new limits |
| D8 | 381 | `feat/api-database-role` | `deploy-smoke` provisions the login, checks refusals and the API's login after a rollout |
| D1 | 382 | `fix/deploy-verify-release` | `infra/deploy/fluxkit-deploy.spec.sh` (19 groups); `deploy-smoke` refusals, restage and a failed first rollout from a restaged legacy release (ADR 0061) |

## 3. For the owner (red zone or host changes)

0. Merge the fix PRs in this order once CI is green: 360, 362, 363, 365, 364, 367 (each merge deploys to the test server; 363 and 365 change only the host script copy in the repository, 362 and 360 change images and Compose).
1. D1: choose the host trust model for the release archive (host-side Compose file, GitHub-fetched archive by full sha, or signed manifests). Then reinstall the host script.
2. D10: repository settings: move `DEPLOY_SSH_KEY` and `DOCKERHUB_TOKEN` into the `production` environment (deployment branch `main`); add "block force pushes" and "restrict deletions" to the `main` ruleset; decide whether admins keep the bypass.
3. D9: Docker Hub token scope (write for CI, read-only or none on the host); private image repositories for client forks; later, deploy by digest.
4. D4: the off-host backup target (Hetzner Storage Box, another server, or a pull to the owner's machine) and a restore drill of real data on a scratch host.
5. D7: measure memory on the test server (rollout overlap, upload, reindex), then set limits or resize the host.
6. D8: create the runtime database role on the test server and switch the API to it (`docs/deployment.md`, "Database roles").
7. D19: host hardening (key-only SSH, firewall, non-root deploy user).
8. Reinstall `/usr/local/sbin/fluxkit-deploy` after the D3 and D5 fixes merge; the test server already has `fluxkit-backup`, so D3 changes nothing there.

## 4. Done well (keep)

- Node and nginx base images pinned by digest; runtime images drop npm/Corepack; API and storefront run as uid 1000, the edge as uid 101.
- `read_only`, `cap_drop: ALL`, `no-new-privileges`, `init`, tmpfs and log rotation on every application container; only the edge publishes ports.
- The Meilisearch master key is in its own file and never reaches the API (`deploy-smoke` checks it).
- nginx: `server_tokens off`, TLS 1.2/1.3 without session tickets, HSTS in one place, `X-Forwarded-For` replaced (not appended), per-route body limits, redirect target from `FLUXKIT_DOMAIN`, health check on loopback, admin CSP; `/docs`, `/docs-json`, `/health` not routed (checked publicly 2026-11-27: 404).
- Rollout: flock, images pulled before any change, a failing backup aborts before the switch, migrations to completion before any API replacement, one unready replica at a time, digest labels, DNS-aware drain; `deploy-smoke` runs the real host script under traffic.
- Workflow: `contents: read`, the `workflow_run` trust checks, the ancestor-of-main check, pinned host key with strict checking, forced command with `restrict`, hex-only input.

## 5. Test server changes (2026-11-30)

Done as root over SSH under the owner's grant, each file backed up first (`*.bak-2026-11-30*`), the shop checked after each step
(`/store/config`, `/uk`, `/en/catalog`, `/admin-ui/` answered 200 throughout; rollouts had no downtime). No secret was printed or committed.

| Item | Change on the host | Verified |
|---|---|---|
| D19 | sshd drop-in `/etc/ssh/sshd_config.d/10-fluxkit-hardening.conf` (key-only); ufw active, default deny incoming, 22/80/443 open | HTTPS 200, HTTP 301, 5432 closed, outbound works |
| D3, D5 | `/usr/local/sbin/fluxkit-deploy` from `main` (PRs 363, 365) | same-tag deploy over the restricted key exited 0; private logs in `/var/log/fluxkit-deploy` |
| D7 | `/etc/fluxkit/production.env`: API 768m, storefront 512m, Redis 192m, edge 64m; Postgres and Meilisearch keep 1g | measured use 4 to 100 MB per container on a 1.9 GB host with 4 GB swap; limits active after a rolling deploy |
| D4 | `infra/backup` scripts and units installed, timer at 03:30 UTC; 47 old-format sets moved to `/var/backups/fluxkit-legacy` (kept, not pruned by the new script) | installed backup and restore drill passed (row counts matched, no drill container or volume left); off-host disabled until `backup.env` exists |
| D8 | login `fluxkit_app` provisioned with `fluxkit-db-app-role`, credentials added to `production.env`, running SHA rolled | `--check` passed; remote Postgres sessions are `fluxkit_app` only; the API environment has no owner password |
| D1 | key disabled, deploys drained, new script and library, bare source `/var/lib/fluxkit/source.git`, `restage-current` of `7a44eaf`, key restored | the old client is refused before any change; a full-SHA deploy before the merge stopped at the image pull with nothing changed; the first real full-SHA deploy (`3d620ec4`) rolled from the restaged release and ran the backup |

The deploy key secret `DEPLOY_SSH_KEY` is the restricted `fluxkit-deploy` key: the workflow's SSH logins match its fingerprint in the host's SSH log.

Left for the owner:
- D4: the off-host target (Hetzner Storage Box or S3-compatible storage), `restic` on the host and `/etc/fluxkit/backup.env`; then a run with `--from-offhost` of the drill. Delete `/var/backups/fluxkit-legacy` once the new sets cover 14 days.
- D9: Docker Hub token scope (write for CI only; none on the host).
- D10: move `DEPLOY_SSH_KEY` and `DOCKERHUB_TOKEN` into the `production` environment limited to `main`; add "block force pushes" and "restrict deletions" to the `main` ruleset.
- D19: a non-root deploy user (the forced-command key still logs in as root); fail2ban is optional with key-only SSH.
- Stopped containers of another project (`autoflow-*`) remain on the host; not touched.
- Follow-up: the deploy script reports an OOM-killed migrator as a timeout (D7 QA); check `State.OOMKilled` before cleanup.
