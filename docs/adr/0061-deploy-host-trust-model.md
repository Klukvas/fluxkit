# 0061. Host-verified deployment source

Status: accepted for deploy review D1 (2026-11-30, both architects selected option B). Updates the release source in ADR 0057.

## Context

The SSH deploy key invoked a forced command, but the host unpacked the client's `infra/` archive and ran its Compose file
as root. Anyone with the key could supply release files independently of the commit that the workflow built.
The host needs a trust decision that it can enforce even when the caller bypasses GitHub Actions.

## Options

| Option | Approach | Trade-off |
|---|---|---|
| A | Keep the Compose and proxy files on the host and send only the commit SHA | Operators must separately update those files and keep them compatible with each deployable release |
| B | The host fetches its configured branch and stages the requested commit locally | Needs read access to the canonical repository on each deploy and keeps the existing release directory layout |
| C | Sign release manifests that cover the release files and verify them on the host | Requires a trusted signing identity and verifier before the host can use uploaded files |

## Decision

Choose B to keep Compose and proxy changes tied to each Git release using the existing repository trust. The SSH caller
selects a full commit SHA. Before staging, the host must successfully fetch the configured branch
from its bare source repository and verify that the commit is on that branch. Fetching the named branch and checking ancestry
also excludes commits outside it even if their objects exist locally. The host enumerates the `infra/` tree and writes each
regular file from its raw Git blob with the committed executable mode. This bypasses Git export and checkout attributes.
Symlinks, submodules and unsafe paths fail staging. The active rollback target requires a valid full `.source-sha` and
a matching Git tree before pull or backup. Only the local root command `fluxkit-deploy restage-current` can replace a
legacy release. A seven-character tag must identify a unique commit on the fetched branch.

CI publishes all three images using the full SHA. Release directory names keep the seven-character prefix, and a published
directory can be reused only for its verified full SHA and matching tree. The switch publishes a new candidate by atomic
rename after pull and backup. Old seven-character image tags remain valid rollback tags when those images are available
locally. Deploys refuse leftover switch artifacts or a mismatch between the env tag and `current`. The local root
command `fluxkit-deploy recover` uses the deploy lock to restore the saved env and matching verified release.

The SSH entry clears the inherited environment and reads only allowlisted overrides from root-owned `/etc/fluxkit/deploy.conf`.
It requires a root-owned regular library file and root-owned containing directory, both without group or world write access.
The account shell starts before the script, so sshd `AcceptEnv` must stay limited to locale and terminal names and
`PermitUserEnvironment` must be `no` for the deploy account.

During cutover, use an independent operator session to comment out the deploy key's `authorized_keys` line and
disconnect existing SSH connections, including idle ControlMaster connections. Terminate the forced-command relays
and wait for detached deploys with `flock /run/lock/fluxkit-deploy.lock true` before installing any file.
Check the deploy account's effective environment settings with
`sshd -T -C user=root,host=x,addr=127.0.0.1 | grep -i acceptenv` and verify `permituserenvironment no` in the same effective
configuration. Use the actual connection values where they affect sshd matching. Install the script, library and
`deploy.conf` overrides, set up the bare repo, then run `/usr/local/sbin/fluxkit-deploy restage-current "$ACTIVE_SHA"` as root.
Uncomment the key line after verification succeeds and the workflow uses full-SHA tags.
See [Automatic deployment](../deployment.md#automatic-deployment-github-actions-and-docker-hub).

## Consequences

- Push access to `main` grants control of the host. A deploy key can redeploy any old commit still reachable from `main`.
- The source must be reachable on each deploy. A private repository uses a separate read-only key on the host.
- A Docker Hub write token can still replace image tags until D9 pins pulls to image digests. The follow-up is Cosign keyless
  verification of image signatures on the host.
