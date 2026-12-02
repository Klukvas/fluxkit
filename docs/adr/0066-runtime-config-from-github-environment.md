# 0066. Runtime configuration from a GitHub Environment

Accepted 2026-12-02. Supplements [ADR 0061](0061-deploy-host-trust-model.md).

## Context

Operators maintain the runtime settings of a single shop in a root-only Compose env file. Provider configuration depends on whether a name is absent, blank or set. The owner wants GitHub settings changes to reach the shop through its existing release and rollback process.

## Decision

- A repository opts in with `DEPLOY_ENV_SOURCE=github`. The deploy job reads explicitly mapped secrets and variables from the `production` environment, restricted to `main`. The manifest at the release SHA identifies the build-derived storefront image hosts and four host-owned settings.
- The forced command refuses payload assignments for `FLUXKIT_IMAGE_PREFIX`, `FLUXKIT_CERTS_DIR`, `COMPOSE_PROJECT_NAME` and `FLUXKIT_IMAGE_TAG`. The host copies the first three from its live file (project name optional) and writes the verified release SHA as the tag. This revises the plan’s classification of the certificate directory as a GitHub variable and the image prefix as derived from the registry username.
- The runner sends deterministic bytes over SSH. `DEPLOY_ENV_BLANK` preserves explicit empty assignments. The host validates the stream against the manifest in its own verified release and checks the live assignments for hand edits.
- The worker checks Compose and pulls using the candidate, backs up using the live credentials, then snapshots the live env and atomically installs the candidate. The existing release digest, rollout, rollback and recovery apply. A preview compares names under the same lock.
- The engine master key, backup credentials and host deploy configuration stay on the host. The SSH key belongs to the environment. The image job still uses a repository-level registry token.

## Consequences

- Possession of the deploy key allows changes to GitHub-managed settings on the deployed shop. Protect the key as carefully as the runtime secrets themselves. Only a host administrator can change the pinned image source, TLS bind mount or Compose project identity through configuration.
- GitHub and the approved runner hold the runtime secrets. Repository administrators and workflows allowed by the branch policy have access. Code merged to `main` already executes with the application's credentials. Client production can add required reviewers.
- GitHub variables appear in workflow logs. Credentials and credential-bearing URLs require secret mappings. CI checks the mapping against the manifest.
- A hand edit to a GitHub-managed setting blocks the next rendered deploy until reconciled. The first render changes the env bytes and rolls API and storefront once. Subsequent identical renders preserve their digest.
- A database login change requires provisioning and checking the role before deploying the matching GitHub settings. Operators can return to host-managed configuration by removing the opt-in variable. See the [deployment runbook](../deployment.md#github-managed-runtime-configuration).
