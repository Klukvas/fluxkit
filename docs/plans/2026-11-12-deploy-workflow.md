# Plan: automatic deployment with GitHub Actions and Docker Hub (2026-11-12)

Owner request 2026-11-12: "давай через экшены и докер хаб". Today the test server (`docs/plans/2026-11-10-hetzner-first-deploy.md`)
runs `7349a1b`, built on the host by hand; nothing deploys `main`.

## Goal

A commit on `main` whose CI run passed is built into the three production images on a GitHub runner, pushed to Docker Hub and
started on one host, with a backup before and an automatic return to the previous release when the new one does not become healthy.
The template stays clean: no host, user or domain in the repository; with the repository variable `DEPLOY_HOST` unset the
workflow is skipped (forks and the template itself see a skipped run, not a failure).

## Existing pieces reused

- `Dockerfile` targets `api`, `storefront`, `edge`; `infra/docker-compose.prod.yml` already reads `FLUXKIT_IMAGE_PREFIX` and
  `FLUXKIT_IMAGE_TAG` (images as `<prefix>-api:<tag>`), so Compose needs no change.
- Host scripts of the test server: `fluxkit-backup` (section 8), `fluxkit-prune-images` (section 15), the `fk` wrapper.
- The shape of the owner's other projects (Docker Hub login with `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`, an SSH step).

## Design

| Decision | Choice | Why |
|---|---|---|
| Trigger | `workflow_run` of `CI` on `main`, conclusion `success`, event `push`; plus a manual run with a commit on `main` | Deploys only what passed every CI job; the manual run redeploys or rolls forward/back |
| Build | One job, Buildx, `linux/amd64`, three targets, GitHub Actions cache | The host (1 vCPU, 2 GB) no longer builds; the runner is amd64 like the host |
| Image names | `<DOCKERHUB_USERNAME>/fluxkit-{api,storefront,edge}:<full SHA>` | Binds each new image tag to the full Git commit |
| Storefront build arguments | `STOREFRONT_IMAGE_HOSTS`, `STOREFRONT_REQUIRE_LEGAL_TEXT` from repository variables | Both are build-time values (Dockerfile) |
| Transport | SSH with a dedicated key whose `authorized_keys` line forces `/usr/local/sbin/fluxkit-deploy` (`restrict`) | The key can deploy any commit on `main` by sending its full SHA |
| Release files on the host | The host fetches `main` from a configured bare Git source, verifies ancestry, then stages the commit's `infra/` under `/opt/fluxkit/releases/<sha7>/` | Compose and proxy files follow the verified commit. Private forks use a separate read-only source key ([ADR 0061](../adr/0061-deploy-host-trust-model.md)) |
| Host key | Pinned in the variable `DEPLOY_KNOWN_HOSTS` (`StrictHostKeyChecking=yes`) | No trust on first use in CI |
| Order on the host | lock, fetch and verify the candidate and rollback commits, stage files privately, pull, back up, publish, switch tag and `current`, roll out | A failed fetch, verification, pull or backup leaves the running release untouched |
| Failure | Restore the env file and `current`, start the previous release, exit 1 | Works when the new release ran no migration; after a migration the old API refuses a newer database (documented) |
| Cleanup | `fluxkit-prune-images` after success when installed | Keeps the running and the previous tag |
| Check | `GET /store/config` and `GET /` through the public URL | Proves the edge, API and storefront answer |

## Files

- `.github/workflows/deploy.yml` (new), `infra/deploy/fluxkit-deploy` and `infra/deploy/fluxkit-deploy-lib.sh` (installed together on the host).
- Docs: `docs/deployment.md` ("Automatic deployment"), `docs/files/workspace.md`, `docs/dependencies.md` (Docker Hub, the Docker
  actions), `CHANGELOG.md`, `docs/HANDOFF.md`; results on the test server in `docs/plans/2026-11-10-hetzner-first-deploy.md`.

No application code, API, schema, configuration variable of the apps, token or package dependency changes.

## Risks

- Images on Docker Hub are public unless the repository is made private (the GitHub repository is public; a client fork should use
  private repositories or another registry).
- Push access to `main` grants control of the host. The deploy key can redeploy old commits on `main`.
  A Docker Hub write token can replace image tags until the host verifies their signatures.
- A short `502` while the single API restarts (no zero-downtime rollout, `docs/deployment.md`).
- An automatic return to the previous release cannot undo a migration.

## Verification

`actionlint` and `shellcheck`; the script exercised locally against a fake `docker` (argument checks, order, failure path); then
the first real run on the test server after the owner sets the secrets; `docs/plans/2026-11-10-hetzner-first-deploy.md` records it.
