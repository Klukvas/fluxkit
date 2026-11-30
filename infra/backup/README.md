# Fluxkit backups

The host backs up the running Compose project. The timer runs daily at 03:30 UTC and catches up on missed runs.
Install the host tooling before relying on automatic pre-deploy backups. The deploy script runs the
executable at `FLUXKIT_DEPLOY_BACKUP` (default `/usr/local/sbin/fluxkit-backup`) before switching releases.
The local set gates the release. Local backups and restore drills share a lock in the backup directory.
Run them as root on the Linux host.

## Install or update

From a checkout or extracted release on the host:

```sh
install -d -m 0700 /var/backups/fluxkit
install -m 0755 infra/backup/fluxkit-backup infra/backup/fluxkit-restore-drill /usr/local/sbin/
install -m 0644 infra/backup/fluxkit-backup-common.sh infra/backup/fluxkit-backup-offhost.sh /usr/local/sbin/
install -m 0644 infra/backup/fluxkit-backup.service infra/backup/fluxkit-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now fluxkit-backup.timer
systemctl start fluxkit-backup.service
journalctl -u fluxkit-backup.service -n 20 --no-pager
```

Install the scripts and units again when they change, then restart the timer to pick up unit changes.
The restore drill uses OpenSSL to generate its password and per-run container label.
If replacing an older timer with a different name, disable the old one. Migrate older backups separately
according to your retention policy. The scripts recognize the timestamped sets they create.

| Host setting | Default |
|---|---|
| `FLUXKIT_ROOT` | `/opt/fluxkit`, with Compose at `current/infra/docker-compose.prod.yml` |
| `FLUXKIT_ENV_FILE` | `/etc/fluxkit/production.env` |
| `FLUXKIT_MEILI_ENV_FILE` | `/etc/fluxkit/meilisearch.env` |
| `FLUXKIT_BACKUP_DIR` | `/var/backups/fluxkit` |
| `FLUXKIT_BACKUP_KEEP_DAYS` | `14` days |
| `FLUXKIT_BACKUP_KEEP_MIN_SETS` | `3` newest published sets, regardless of age |
| `FLUXKIT_BACKUP_ENV_FILE` | `/etc/fluxkit/backup.env` |
| `FLUXKIT_BACKUP_OFFHOST` | `0` by default. Only the systemd service sets `1`; leave it unset or `0` in the deploy environment, or a deploy waits for the upload |
| `FLUXKIT_BACKUP_OFFHOST_REQUIRED` | `0` by default, `1` in `fluxkit-backup.service` |

Export overrides for manual runs and set the same overrides on the timer's service and the deploy command if you
change the host layout. Use a private backup directory per Compose project, owned by the backup user and
protected from group and world writes. The scripts refuse symlinks for the backup directory and lock.
Postgres and an API replica must be running. The backup streams a custom-format database dump, uses
`pg_restore --file=/dev/null` in the Postgres container to read the full archive, then selects a running
API container by ID and streams the media archive from its existing volume mount.
The archive contains only regular files at the API's sharded media-key paths. It excludes the
`MEDIA_DIR/.tmp` upload staging directory, where raw uploads wait for validation and metadata stripping.
The data files have mode 600. Publishing the checksum manifest last makes a set eligible for restore and retention.

## Off-host copy

Install the optional host tools with `apt install restic jq`. Restic encrypts the files client-side,
including the personal data in the backup, and supports both SFTP and S3, snapshot retention and repository checks.

1. Provision a dedicated target. For a Hetzner Storage Box, create a dedicated backup account or subaccount, register
   its SSH public key, verify and pin the server key in root's SSH configuration, and configure non-interactive login.
   For S3, create a bucket and a key limited to that bucket or repository prefix with list, read, write and delete
   access for backups and pruning.
2. Create `/etc/fluxkit/backup.env` as a root-owned mode-600 file using [the example](backup.env.example).
   Use Bash assignments and quote values with special characters. Make the password file root-owned mode 600.
3. Initialize the repository once as root using the same environment, then run the backup service and check its log.
   Keep the restic password and recovery access to the target outside the host, apart from `SECRETS_ENCRYPTION_KEY`.
   Record the repository location and snapshot host identity for recovery.

```sh
install -m 0600 infra/backup/backup.env.example /etc/fluxkit/backup.env  # first setup, before filling values
# After filling backup.env and creating the password file:
( set -a; . /etc/fluxkit/backup.env; exec restic init )
systemctl start fluxkit-backup.service
```

| `backup.env` key | Value |
|---|---|
| `RESTIC_REPOSITORY` | Repository URL, for example `sftp:backup-box:fluxkit` (SSH alias) or `s3:https://s3.example.com/backup-bucket/fluxkit` |
| `RESTIC_PASSWORD_FILE` | Absolute path to the repository password file |
| Backend variables | Values restic reads directly, such as `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and, when required, `AWS_SESSION_TOKEN` |
| `FLUXKIT_RESTIC_HOST` | Snapshot identity, defaulting to the hostname. Use a distinct identity per shop and reuse it on a recovery host |
| `FLUXKIT_RESTIC_KEEP_DAILY`, `FLUXKIT_RESTIC_KEEP_WEEKLY`, `FLUXKIT_RESTIC_KEEP_MONTHLY` | Positive retention counts, defaulting to 14, 8 and 6 |
| `FLUXKIT_RESTIC_TIMEOUT` | Off-host time budget in seconds, including the lock wait. Defaults to 3600 |
| `FLUXKIT_RESTIC_PENDING_MAX_AGE_HOURS` | Forget this host's pending snapshots older than this many hours before upload. Defaults to 24 |
| `FLUXKIT_RESTIC_CHECK` | Set to `1` to force a repository check on each backup while set. Otherwise the first successful check in each UTC ISO week is recorded locally |

The systemd service opts in with `FLUXKIT_BACKUP_OFFHOST=1`. With both restic settings empty, it saves a local
set and logs a warning. A partial configuration or a restic failure leaves the completed local set available
and fails the service through `FLUXKIT_BACKUP_OFFHOST_REQUIRED=1`. Pre-deploy backups only use local storage.

The off-host step takes its own lock after the local lock is released. Each run collects complete published sets
from the backup directory, including any pre-deploy sets published since the previous run. Restic receives only
the dumps, media archives and manifests of those sets. If local retention prunes a set during upload, restic may
warn and exit 3. The pending snapshot stays unpromoted and the next run retries with the sets still available locally.

Each upload starts with a unique pending tag, then promotes the successful snapshot to `fluxkit-backup`.
On upload failure the script tries to forget that pending snapshot. The next run first forgets this host's
pending snapshots older than the configured age, including snapshots left by a timeout. The drill and retention
select the recovery tag. Retention groups by host and tags so timestamped filenames share the same policy.

## Restore drill

Run `/usr/local/sbin/fluxkit-restore-drill` for the newest complete local set, or add `--from-offhost` to
download the newest promoted snapshot for the configured identity into a private data directory and select
its newest set. Run both before
going live and repeat the off-host drill on a separate recovery host with representative data. For a direct comparison
on that host, give its live database the same migrated schema or a later one with the same migration history.
Allow disk space for the downloaded files and the scratch database.

The drill checks both SHA-256 digests, lists the media tarball without extracting it, and restores the dump into
`fluxkit_restore_drill` in a disposable container using the image of the running Postgres service. It uses
an isolated network namespace, a generated password and a 512 MiB memory limit. On exit, the drill verifies
the container's per-run label before stopping it, and Docker removes it. The container ID file sits outside
the restored data directory. Server logging to the Docker log driver is disabled. Live comparisons use read-only
queries. The log shows migration journal counts and newest `created_at`, plus per-table row counts.
A journal that is an exact prefix of the live history warns that live has run later migrations. Any other journal
difference fails. Core row counts are diagnostic because orders, carts and other live rows can change after a dump.

For a production recovery, restore the database and matching media archive together, then rebuild the search index.
An older dump can bring back customers and contact data erased after it was taken. Before replacing the live
database, preserve the newer privacy erasure records from it or recover them from a newer source. With the
shop still closed, list every erasure `privacy_request` the live database records as completed (keep its id,
`subject_customer_id` when present and the order numbers in `result`), not only those completed after the dump time:
an erasure can start before the dump's snapshot and commit after it. After the restore, every listed id that is
absent or not completed in the restored database identifies a subject to erase again through the admin privacy
workflow. For guest requests, use the recorded order numbers or the verified email from the original request to
locate the subject. Resolve any erasure
blockers and reconcile every recorded erasure before reopening the shop.
[What erasure cannot reach](../../docs/privacy/README.md#4-what-erasure-cannot-reach).

Keep matching `ORDER_TOKEN_SECRET` and all required `SECRETS_ENCRYPTION_KEY` versions in separate secured
configuration backups. See [Integration credentials](../../docs/deployment.md#integration-credentials-adr-0058)
for restoring the key ring and verifying access to historical payments. The scratch drill checks the database
archive and media files without starting an application against the restored data.
