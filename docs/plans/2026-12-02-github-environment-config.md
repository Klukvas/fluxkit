# Plan: runtime configuration from a GitHub Environment

Status: **approved by the owner 2026-12-02** ("Approve as written", with the recommended defaults of the open decisions). Red zone
(AGENTS.md section 14): it changes the deploy workflow, the host's forced command (`infra/deploy/fluxkit-deploy`) and where production
secrets live. The migration (section 7) and the first rendered deploy still need the owner's go-ahead, step by step.

## Goal

The owner, 2026-12-02 (translated): "I want us to set all env variables through the GitHub environment, not directly on the server."

Today `/etc/fluxkit/production.env` (root, 600) on the test server is edited by hand. After this change the deploy workflow renders that
file from a GitHub Environment (secrets plus variables) and ships it with every deploy. Adding or changing a value is a GitHub settings change
plus a redeploy. The Nova Post values, the Monobank test token and the cash-on-delivery switches were added to the host file by hand on
2026-12-02, before this path was live, and are migrated with the rest. No secret value appears in chat, logs, commits, command lines or
temporary files on the runner.

## Existing functionality found

- `.github/workflows/deploy.yml`: the `deploy` job already declares `environment: production` (the environment exists, no secrets, no
  variables, **no deployment branch policy**). `DEPLOY_SSH_KEY` and `DOCKERHUB_TOKEN` are repository secrets (deploy review D10 asked to move
  them into the environment, restricted to `main`; not done).
- `infra/deploy/fluxkit-deploy` + `fluxkit-deploy-lib.sh`: the forced command accepts only `deploy <full sha>` over SSH, runs `exec </dev/null`
  first, and the workflow calls `ssh -n`. The worker saves the live env as `production.env.pre-deploy` at the switch, rewrites
  `FLUXKIT_IMAGE_TAG` with `sed`, and restores the exact bytes on rollback and in `recover`. The release digest hashes the env bytes, so a
  changed env rolls API and storefront.
- Releases are staged from verified Git blobs under `infra/` only. A file under `infra/deploy/` therefore reaches the host from the verified
  commit, not from the runner.
- `infra/production.env.example` lists what a production host sets and marks secrets with `SECRET`; `.env.example` documents every name the code
  reads (`pnpm check:env`, `scripts/check-env-example.mjs`).
- Presence rules (`docs/contracts/config.md`): `SHIPPING_PROVIDERS_ENABLED` and `PAYMENT_PROVIDERS_ENABLED` present (even blank) select env
  mode; absent selects admin-stored keys.
- `scripts/deploy-smoke-rollout.sh` already runs the real host script as root against a local stack (`host_deploy`), and
  `infra/deploy/fluxkit-deploy.spec.sh` tests its argument handling offline. Both are extended, nothing new is needed for the harness.
- Other host files stay as they are: `/etc/fluxkit/meilisearch.env` (engine master key), `/etc/fluxkit/backup.env` (off-host backup
  credentials, needed to restore when GitHub is unavailable) and `/etc/fluxkit/deploy.conf`.

## Design

### 1. The GitHub Environment

- Keep the existing environment **`production`**: the deploy job already uses it and the docs name it. It means "the deploy target of this
  repository" (here the test server). A rename to `test` is possible later by changing one line; not worth it now (open decision 1).
- Add a deployment branch policy: only `main` (protected branches or the `main` rule). With every runtime secret in the environment this is
  what stops a workflow run from another branch from reading them.
- Move `DEPLOY_SSH_KEY` into the environment, set from `~/.ssh/fluxkit_deploy` (the deploy-only key), then delete the repository-level copy.
  `DOCKERHUB_TOKEN` stays repository-level for now (the `images` job has no environment); follow-up, not this change.
- No required reviewers on the test server (open decision 3).

### 2. One manifest: `infra/deploy/runtime-env.list`

A committed, line-based list of every name the rendered file may contain, with its source:

```text
# NAME                       KIND      REQUIRED
POSTGRES_PASSWORD            secret    required
ORDER_TOKEN_SECRET           secret    required
FLUXKIT_DOMAIN               variable  required
SHIPPING_PROVIDERS_ENABLED   variable  -
NOVA_POST_API_KEY            secret    -
FLUXKIT_IMAGE_PREFIX         derived   required    # DOCKERHUB_USERNAME + /fluxkit, set by the workflow
STOREFRONT_IMAGE_HOSTS       derived   -           # the repository variable the storefront image is built with
FLUXKIT_IMAGE_TAG            host      -           # written by the host script only; refused in the payload
```

- **secret**: `POSTGRES_PASSWORD`, `POSTGRES_APP_PASSWORD`, `REDIS_PASSWORD`, `REDIS_URL` (embeds the password), `ORDER_TOKEN_SECRET`,
  `SECRETS_ENCRYPTION_KEY`, `SECRETS_ENCRYPTION_KEY_PREVIOUS`, `MEILI_API_KEY`, `NOVA_POST_API_KEY`, `MONOBANK_TOKEN`, `LIQPAY_PUBLIC_KEY`,
  `LIQPAY_PRIVATE_KEY`, `WAYFORPAY_MERCHANT_ACCOUNT`, `WAYFORPAY_SECRET_KEY`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `BREVO_API_KEY`,
  `BREVO_WEBHOOK_SECRET`. Rule: credentials and anything that embeds one; when in doubt, secret.
- **variable**: every other runtime name of `infra/production.env.example` and the provider/shop settings of `.env.example` a production host
  may set (`FLUXKIT_DOMAIN`, `FLUXKIT_CERTS_DIR`, ports, replicas, memory limits, `POSTGRES_USER`, `POSTGRES_DB`, `POSTGRES_APP_USER`,
  `TRUST_PROXY`, `RATE_LIMIT_STORE`, `SEARCH_ENABLED`, `MEILI_INDEX_PREFIX`, shop settings, `FEATURES_ENABLED`, `*_PROVIDERS_ENABLED`,
  `NOVA_POST_ENVIRONMENT`, `EMAIL_*`, `PAYMENT_COD_*`, `STOREFRONT_FORWARD_CLIENT_ADDRESS`, `STOREFRONT_DEMO_NOTICE`, ...). The exact list is
  fixed in the PR from both example files.
- **Never listed**: names the Compose file fixes (`NODE_ENV`, `PORT`, `DATABASE_URL`, `MEDIA_*`, `MEILI_URL`, `STOREFRONT_PUBLIC_URL`,
  `API_INTERNAL_URL`), build-time-only names (`FLUXKIT_CLIENT`, `STOREFRONT_REQUIRE_LEGAL_TEXT`), dev/test/E2E names (`FAKE_*`, `E2E_*`,
  `VISUAL_*`, ...), host deploy settings (`FLUXKIT_DEPLOY_*`, `FLUXKIT_ENV_FILE`) and `MEILI_MASTER_KEY` (its own file).
- `pnpm check:env` gains a check: every manifest name is documented in `.env.example` or `infra/production.env.example`; every runtime name
  of `infra/production.env.example` is in the manifest; the workflow's render step lists exactly the manifest's secrets as
  `${{ secrets.NAME }}` and its variables as `${{ vars.NAME }}` (same names, right kind, nothing else).

Because every documented name is already in the manifest, adding the Nova Post or Monobank values needs no code change. A new name the code
starts reading still needs a PR (it must be added to `.env.example` anyway).

### 3. Rendering on the runner

- The deploy job checks out the release SHA (sparse: `infra/deploy/`) so the manifest and renderer match the code being deployed.
- One step, values only in that step's environment:
  `bash infra/deploy/render-runtime-env.sh | ssh ... "$DEPLOY_USER@$DEPLOY_HOST" "deploy-env $RELEASE_SHA"`.
  The step's `env:` block maps each manifest name explicitly (`NOVA_POST_API_KEY: ${{ secrets.NOVA_POST_API_KEY }}`). Never `toJSON(secrets)`
  or `toJSON(vars)`. Secrets are masked by Actions; variable values may appear in the step's log header, which is why only non-secret names
  are variables. The rendered text goes through a pipe only: no file on the runner, nothing in process arguments (the SSH command line is
  `deploy-env <sha>`).
- The renderer sources the shared validator from `fluxkit-deploy-lib.sh`, reads the manifest, and writes in manifest order (deterministic
  bytes, so an unchanged configuration produces an unchanged release digest and no needless restart):
  - a header `# fluxkit runtime env v1 (rendered by .github/workflows/deploy.yml; edit the GitHub Environment, not this file)`;
  - `NAME=value` for every name with a nonempty value;
  - `NAME=` for every name listed in the variable `DEPLOY_ENV_BLANK` (section 4);
  - a trailer `# end lines=<n> sha256=<hash of the preceding bytes>`, so a truncated stream is refused.
- It fails before SSH, naming names only, when: a `required` name is empty; a name in `DEPLOY_ENV_BLANK` is unknown, `required`, or also has
  a value; a value breaks the value rules (below).
- Value rules (Compose reads env files with interpolation, and the host script reads some names with `sed`): no control characters (newline,
  CR, NUL), no `$`, no leading or trailing whitespace, no leading `"` or `'`, no whitespace followed by `#`. UTF-8 is fine. Current values
  (hex, base64, tokens, host names, comma lists) fit.
- Mode switch: the workflow uses this path only when the variable `DEPLOY_ENV_SOURCE` is `github`. Without it the job runs `ssh -n ...
  deploy <sha>` exactly as today, so the template, forks and this repository before the migration keep working.

### 4. Blank versus absent

GitHub cannot store an empty secret or variable, so "unset in GitHub" means **absent** from the file. "Present but blank" is explicit: the
variable `DEPLOY_ENV_BLANK` (comma-separated names) makes the renderer write `NAME=`. Examples:

- `SHIPPING_PROVIDERS_ENABLED` unset and not in `DEPLOY_ENV_BLANK` → absent → admin-stored keys (managed mode).
- `SHIPPING_PROVIDERS_ENABLED` in `DEPLOY_ENV_BLANK` → `SHIPPING_PROVIDERS_ENABLED=` → env mode, no provider.
- `SHIPPING_PROVIDERS_ENABLED=nova_post` (variable) + `NOVA_POST_API_KEY` (secret) + `NOVA_POST_ENVIRONMENT=production` (variable) → env mode
  with Nova Post.

The migration (section 7) copies every blank line of today's file into `DEPLOY_ENV_BLANK`, so meanings stay exactly as they are.

### 5. The host: forced command

The `authorized_keys` line stays as it is (`command="/usr/local/sbin/fluxkit-deploy",restrict`). The script accepts two new commands, over
SSH and as root locally:

- `deploy-env <full sha>`: deploy with the env file from stdin.
- `diff-env <full sha>`: read and validate the payload, compare it with the live file, print **names only** (`added`, `removed`, `changed`),
  exit 0. Nothing is deployed or written. Used for the migration check and before risky changes (workflow input `env_check: true`, which skips
  the image build).

Flow of `deploy-env` (changes to the current flow in bold):

1. **Before `exec </dev/null`, move stdin to a private descriptor.** After locking, read at most 64 KiB with a 30 s timeout into
   `mktemp "$ENV_FILE.candidate-XXXXXX"` (umask 077, root, 600, same directory as the live file so the later rename is atomic), `sync` it.
   The relay passes the path to the worker as a fourth argument; the worker accepts only a path matching that pattern, root-owned, mode 600.
2. Stage the candidate release as today. **Validate the candidate env against `infra/deploy/runtime-env.list` of the staged, Git-verified
   release** (not anything the runner sent): header and trailer present, line count and hash match, every line `NAME=value` with a listed
   name, no duplicates, no `host` name (`FLUXKIT_IMAGE_TAG`), value rules, every `required` name present. Errors name the line number or
   the name, never a value.
3. **Drift guard**: the rendered file carries `# rendered sha256=<hash>` of its own lines without `FLUXKIT_IMAGE_TAG`. If the live file has
   that marker and its lines no longer match it, someone edited the host by hand since the last rendered deploy: refuse (pre-switch) with
   "move the change into the GitHub Environment, or delete the marker line to accept the overwrite". A live file without a marker (today's
   hand-written one) is adopted once.
4. **Append `FLUXKIT_IMAGE_TAG=<sha>` to the candidate** and read `FLUXKIT_IMAGE_PREFIX`, replica counts and `RATE_LIMIT_STORE` from it
   instead of the live file. **Run `docker compose --env-file <candidate> -f <staged compose> config --quiet`**: a missing `:?` variable or a
   partial `POSTGRES_APP_*` pair fails here. Pull with the candidate env. All of this is pre-switch: the running release is untouched.
5. Backup with the **live** env (the running database's credentials), as today.
6. Switch: `production.env.pre-deploy` = byte copy of the live file (as today); **`chown root:root`, `chmod 600`, `mv -T` the candidate over the
   live file** instead of the `sed` rewrite. Then rollout as today.
7. Rollback and `recover` are unchanged: they restore the exact `.pre-deploy` bytes, so the previous release gets its previous env and
   digest. **Stale `production.env.candidate-*` files are pre-switch leftovers: the next run and `recover` delete them.**

`deploy <sha>` keeps its current behaviour (the live file, `sed` for the tag). It stays for manual root use and for repositories without
`DEPLOY_ENV_SOURCE=github`.

Nothing in the new code prints a value: the detailed log under `/var/log/fluxkit-deploy` and the streamed summary carry names, counts and
hashes only. Compose `config` errors name variables, not values (checked in the smoke test, below).

### 6. Failure behaviour

| Case | Where it stops | Effect |
|---|---|---|
| Required secret or variable missing | Renderer on the runner | Job fails before SSH; names listed |
| Bad value, unknown blank name | Renderer | Same |
| Truncated or oversized payload, unknown or duplicate name | Host, pre-switch | "the running release was not changed" |
| Compose rejects the candidate env | Host, pre-switch | Same |
| Hand edit on the host since the last render | Host, pre-switch | Same, with the drift message |
| New release unhealthy | Host, rollout | Existing rollback: `.pre-deploy` env and `current` restored, previous release started |

### 7. Migration of the test server (only with the owner's go-ahead, step by step)

Every root command is stated with its effect before it runs. Values never leave the pipe between `ssh` and `gh`; only names are printed.

1. Merge the PR. Its automatic deploy still runs `deploy <sha>` (no `DEPLOY_ENV_SOURCE` yet): no behaviour change.
2. Add the `main` branch policy to the `production` environment (`gh api`).
3. Inventory (root, read-only): names in `/etc/fluxkit/production.env` with `set`/`blank` flags, duplicates, names missing from the manifest,
   names whose values break the value rules (all printed as names only). Anything unexpected stops the migration and goes into the PR first.
   Expected among them since 2026-12-02 14:48 (added by the owner, API redeployed): `SHIPPING_PROVIDERS_ENABLED` (`nova_post`) and
   `NOVA_POST_ENVIRONMENT` (`production`) as variables, `NOVA_POST_API_KEY` as a secret; and, added the same way the same day,
   `PAYMENT_PROVIDERS_ENABLED` (`monobank`) as a variable and `MONOBANK_TOKEN` (a Monobank test token) as a secret; and, after manual COD
   (PR 412) went live, `PAYMENT_COD_ENABLED` (`true`) and `PAYMENT_COD_MAX_AMOUNT` (`500000`) as variables. The inventory must show all
   seven as `set`.
4. Import with the new local helper `infra/deploy/import-host-env.sh` (dry run first: it prints each name and the kind it would be set as).
   For each name with a value: `ssh root@host "<print that one value without a newline>" | gh secret set NAME --env production` (or
   `gh variable set` for a variable). No echo, no temporary file, no shell history entry of a value. Blank names are collected into
   `DEPLOY_ENV_BLANK`. `FLUXKIT_IMAGE_TAG` is skipped (host-owned); `FLUXKIT_IMAGE_PREFIX` and `STOREFRONT_IMAGE_HOSTS` are only checked to
   equal their derived values.
5. `gh secret set DEPLOY_SSH_KEY --env production < ~/.ssh/fluxkit_deploy`.
6. Host (root): keep the hand-written file as `/etc/fluxkit/production.env.hand-2026-12-02` (`cp -p`, root 600), then install the new
   `fluxkit-deploy` and library from the merged commit by the documented procedure (pause deploys, wait for the lock).
7. Set `DEPLOY_ENV_SOURCE=github`. Run Deploy with `env_check: true` for the running SHA: `diff-env` must report no added, removed or changed
   names. Any difference is fixed in GitHub and checked again.
8. Run Deploy for the running SHA: API and storefront roll once (the file bytes change to the rendered form). Check the public site, the
   `.pre-deploy` file is gone, the live file has the marker and mode 600. Delete the repository-level `DEPLOY_SSH_KEY`.
9. Check that Nova Post and Monobank still work after step 8: their five names were imported in step 4 and `diff-env` matched in step 7.
10. From then on every new or changed value is added by the owner in the GitHub UI, followed by a redeploy. Values are never typed into this
    chat or a terminal.

The hand-written copy from step 6 is removed once the owner confirms two rendered deploys (it holds the same secrets as the live file, same
permissions).

### 8. Rollback of the change itself

- Per deploy: automatic (section 6).
- Back to hand-editing: delete `DEPLOY_ENV_SOURCE`. Deploys send `deploy <sha>` again and use the last rendered file as it is; edit it on the
  host as before (the drift marker is ignored by `deploy`).
- Back to the original file: `cp -p production.env.hand-2026-12-02 production.env` as root, then redeploy the running SHA without
  `DEPLOY_ENV_SOURCE`.
- Host script: reinstall `fluxkit-deploy` and its library from the previous commit (`deploy <sha>` behaves the same in both versions).

## Scope and owned paths

Core deploy tooling, no feature flag, no application code, no migration, no new dependency (bash, awk, `sha256sum`, `gh` already used).

| Path | Change |
|---|---|
| `infra/deploy/runtime-env.list` | New manifest |
| `infra/deploy/render-runtime-env.sh` | New renderer (runner) |
| `infra/deploy/import-host-env.sh` | New migration helper (operator's machine), dry run by default |
| `infra/deploy/fluxkit-deploy`, `fluxkit-deploy-lib.sh` | `deploy-env`, `diff-env`, validator, drift marker, candidate env |
| `infra/deploy/fluxkit-deploy.spec.sh` | Offline cases (below) |
| `.github/workflows/deploy.yml` | Checkout, render step, `DEPLOY_ENV_SOURCE`, `env_check` input, header comment |
| `scripts/check-env-example.mjs` | Manifest and workflow consistency (part of `pnpm check:env`) |
| `scripts/deploy-smoke-rollout.sh` | `deploy-env` end to end against the smoke stack |
| Docs | Listed below |

Developer and QA: Codex, per the working agreements; QA is a different agent from the developer.

## Verification

- `bash infra/deploy/fluxkit-deploy.spec.sh` (offline): payload parsing (header, trailer, hash, line count, 64 KiB cap), refused names
  (unknown, duplicate, `FLUXKIT_IMAGE_TAG`), each value rule, required names, drift marker (adopt, match, refuse), stale candidate cleanup,
  worker path argument checks, `diff-env` output contains names only.
- Renderer cases in the same spec: deterministic output, `DEPLOY_ENV_BLANK` (unknown, required, conflict), required missing, value rules.
- `scripts/deploy-smoke-rollout.sh` (CI `deploy-smoke`): render from generated test values, `deploy-env` the running SHA as root and check the
  live file (root, 600, marker, tag appended), the API and storefront rolled once and not again on an identical second render; refusals
  leave the live env byte-identical and the release unchanged (missing required name, truncated payload, hand edit); a failing rollout
  restores the exact `.pre-deploy` bytes; a random marker secret never appears in the deploy log, the summary, the renderer's stderr or
  `diff-env` output.
- `pnpm check:env` (manifest and workflow consistency), `pnpm lint`, `pnpm format:check`, shellcheck through the existing spec setup.
- On the test server (migration steps 7 and 8): `diff-env` reports no difference; one rendered deploy succeeds and the site answers.

## Docs to update

- `docs/deployment.md`: "Automatic deployment" (the environment, `DEPLOY_ENV_SOURCE`, `DEPLOY_ENV_BLANK`, `deploy-env`, `diff-env`, drift
  guard, set-up table), "Configuration" and "Optional features" (on a rendered host: change the GitHub Environment, then redeploy),
  "Database roles" (the `POSTGRES_APP_*` cutover with a rendered env).
- `infra/production.env.example` header: rendered hosts edit the GitHub Environment.
- New ADR (next free number; 0065 is the latest today), "Runtime configuration from a GitHub Environment" (supplements ADR 0061's trust model: the runner
  now holds runtime secrets; push to `main` already implied control of them, since any merged code runs with that env).
- `docs/files/infra.md` (or the file that lists `infra/deploy/`), `CHANGELOG.md`, `docs/HANDOFF.md`.

## Risks

- **GitHub becomes a holder of every runtime secret.** Exposure is to repository admins and to workflows on `main` (branch policy). Code
  merged to `main` could already read them inside the API container, so the trust boundary does not widen; the storage location does.
- **A secret set as a variable by mistake is visible** in the settings UI and the run log. The renderer reads secret-kind names only from
  `secrets`, so such a value is ignored and the required check fails; docs say which kind each name is.
- **Hand edits on the host are overwritten** unless the drift guard catches them; the guard refuses instead of overwriting.
- **The first rendered deploy restarts API and storefront once** (byte change), with the existing rolling replacement.
- **`POSTGRES_APP_*` cutover** (`fluxkit-db-app-role`) uses a hand-made candidate file today; on a rendered host it needs a short documented
  sequence (provision with a candidate file, then set the values in GitHub, then deploy). Documented, not automated.

## Decisions (owner, 2026-12-02: the bold recommendations)

1. Environment name: **keep `production`** / rename to `test`.
2. `MEILI_MASTER_KEY` (`meilisearch.env`) and `backup.env`: **stay on the host** (the master key is used once and can mint keys; backup
   credentials must work without GitHub) / move to GitHub as well.
3. Required reviewers on the environment: **none for the test server**, recommended for a client's real production.
