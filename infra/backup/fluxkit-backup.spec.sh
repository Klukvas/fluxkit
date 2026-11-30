#!/usr/bin/env bash
# Host-script control flow. Docker and restic are always fakes.
set -euo pipefail
umask 077
export LC_ALL=C

here=$(cd "$(dirname -- "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/bin" "$work/media" "$work/offhost"
key=3f2a0000000000000000000000000000.png
published="3f/2a/$key"
mkdir -p "$work/media/3f/2a" "$work/media/aa/bb" "$work/media/.tmp"
printf '%s' 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4ioAAAAASUVORK5CYII=' |
  openssl base64 -d -A >"$work/media/$published"
printf '%s\n' 'staged raw upload' >"$work/media/.tmp/$key"
printf '%s\n' 'wrong shard' >"$work/media/aa/bb/$key"
touch "$work/media/.probe" "$work/media/3f/2a/notes.txt"
ln -s "$work/media/.tmp/$key" "$work/media/3f/2a/3f2a0000000000000000000000000001.png"

# Production runs on Linux. Use GNU tools by their Homebrew names on macOS.
if command -v gdate >/dev/null; then ln -s "$(command -v gdate)" "$work/bin/date"; fi
if command -v gstat >/dev/null; then ln -s "$(command -v gstat)" "$work/bin/stat"; fi
BACKUP_SPEC_TIMEOUT=$(command -v timeout || command -v gtimeout)
export BACKUP_SPEC_TIMEOUT
cat >"$work/bin/timeout" <<'SH'
#!/usr/bin/env bash
[[ ! -e /dev/fd/9 ]] || exit 99
exec "$BACKUP_SPEC_TIMEOUT" "$@"
SH
chmod +x "$work/bin/timeout"
if ! command -v flock >/dev/null; then
  cat >"$work/bin/flock" <<'SH'
#!/usr/bin/env bash
[[ "$*" == '-x 9' && -e /dev/fd/9 ]]
SH
  chmod +x "$work/bin/flock"
fi

export PATH="$work/bin:$PATH" FIXTURE_DIR="$work"
export FLUXKIT_ROOT="$work/host" FLUXKIT_ENV_FILE="$work/production.env" FLUXKIT_MEILI_ENV_FILE="$work/meilisearch.env"
export FLUXKIT_BACKUP_DIR="$work/backups" FLUXKIT_BACKUP_ENV_FILE="$work/backup.env"
export FLUXKIT_BACKUP_KEEP_DAYS=14 EXPECTED_PUBLISHED=0
unset FLUXKIT_BACKUP_KEEP_MIN_SETS FLUXKIT_BACKUP_OFFHOST FLUXKIT_BACKUP_OFFHOST_REQUIRED
unset FLUXKIT_RESTIC_TIMEOUT FLUXKIT_RESTIC_PENDING_MAX_AGE_HOURS FLUXKIT_RESTIC_CHECK
export LIVE_ID DRILL_ID IMAGE_ID API_ID
printf -v LIVE_ID '%064d' 1
printf -v DRILL_ID '%064d' 2
printf -v IMAGE_ID 'sha256:%064d' 3
printf -v API_ID '%064d' 4

cp -- "$here/spec/docker.sh" "$work/bin/docker"
cp -- "$here/spec/restic.sh" "$work/bin/restic"
chmod +x "$work/bin/docker" "$work/bin/restic"

fail() { printf 'FAIL: %s\n' "$*" >&2; cat "$work/output" >&2; exit 1; }
pass() { printf 'ok - %s\n' "$*"; }
backup() { bash "$here/fluxkit-backup" >"$work/output" 2>&1; }
drill() { bash "$here/fluxkit-restore-drill" "$@" >"$work/output" 2>&1; }
assert_count() {
  # shellcheck disable=SC2206 # Expand the supplied fixture glob.
  local files=("$FLUXKIT_BACKUP_DIR"/$1)
  [[ "${#files[@]}" == "$2" ]] || fail "expected $2 files matching $1"
}
assert_safe_diagnostic() {
  grep -Fq -- "$1" "$work/output" || fail "missing diagnostic: $1"
  if grep -q 'fixture sensitive diagnostic' "$work/output"; then fail "raw diagnostics were logged"; fi
}
assert_stopped() {
  [[ -f "$work/stopped" && ! -e "$work/drill" ]] || fail "isolated container remains or was never stopped"
  rm -- "$work/stopped"
  assert_count '.restore-*' 0
}
shopt -s nullglob

backup || fail "local backup failed"
for pattern in 'db-*.dump' 'media-*.tar.gz' 'SHA256SUMS-*'; do assert_count "$pattern" 1; done
for file in "$FLUXKIT_BACKUP_DIR"/{db-*.dump,media-*.tar.gz,SHA256SUMS-*}; do
  [[ "$(stat -c '%a' "$file")" == 600 ]] || fail "backup file is not mode 600"
done
[[ "$(tar -tzf "$FLUXKIT_BACKUP_DIR"/media-*.tar.gz)" == "./$published" ]] ||
  fail "media archive should contain only the published regular file"
[[ ! -e "$work/restic.log" ]] || fail "local-only backup called restic"
pass "local backup validates the dump and saves only published media when API replica index 1 is absent"

export EXPECTED_PUBLISHED=1
for step in dump truncated no-api; do
  if FAKE_FAILURE="$step" backup; then fail "$step failure returned success"; fi
  case "$step" in
    dump) assert_safe_diagnostic 'pg_dump for postgres failed (exit 7). Check docker compose ps postgres' ;;
    truncated) assert_safe_diagnostic 'pg_restore archive validation for postgres failed (exit 2). Check docker compose ps postgres' ;;
    no-api) assert_safe_diagnostic 'no running container). Check docker compose ps api' ;;
  esac
  assert_count 'db-*.dump' 1
  assert_count 'SHA256SUMS-*' 1
  assert_count '.backup-*' 0
done
pass "dump failure, truncated archive and absent API leave the published set intact"

mkdir "$work/unsafe"
ln -s "$work/unsafe" "$work/link"
if FLUXKIT_BACKUP_DIR="$work/link/" backup; then fail "accepted a symlinked backup directory"; fi
assert_safe_diagnostic 'backup directory must not be a symlink'
chmod 0770 "$work/unsafe"
if FLUXKIT_BACKUP_DIR="$work/unsafe" backup; then fail "accepted a group-writable backup directory"; fi
chmod 0702 "$work/unsafe"
if FLUXKIT_BACKUP_DIR="$work/unsafe" backup; then fail "accepted a world-writable backup directory"; fi
chmod 0700 "$work/unsafe"
printf '%s' untouched >"$work/target"
ln -s "$work/target" "$work/unsafe/.backup.lock"
if FLUXKIT_BACKUP_DIR="$work/unsafe" backup; then fail "accepted a symlinked lock"; fi
assert_safe_diagnostic 'backup lock must not be a symlink'
[[ "$(cat "$work/target")" == untouched ]] || fail "lock truncated the symlink target"
pass "backup rejects unsafe directory modes and symlinks without touching the lock target"

for year in 1999 2000 2001 2002; do
  stamp="${year}0101T000000000000000Z"
  for file in "SHA256SUMS-$stamp" "db-$stamp.dump" "media-$stamp.tar.gz"; do
    touch "$FLUXKIT_BACKUP_DIR/$file"
    if [[ "$year" != 1999 ]]; then touch -t 200001010000 "$FLUXKIT_BACKUP_DIR/$file"; fi
  done
done
export EXPECTED_PUBLISHED=5
backup || fail "backup with retention failed"
assert_count 'db-*.dump' 4
assert_count 'SHA256SUMS-*' 4
assert_count '*200[01]0101T*' 0
assert_count '*20020101T*' 3
assert_count '*19990101T*' 3
pass "retention applies both the day window and the minimum of three newest sets"

printf '%s\n' 'fixture password' >"$work/restic-password"
cat >"$FLUXKIT_BACKUP_ENV_FILE" <<ENV
RESTIC_REPOSITORY=fake-repository
RESTIC_PASSWORD_FILE='$work/restic-password'
AWS_ACCESS_KEY_ID=fake-access-key
FLUXKIT_RESTIC_HOST=fixture-shop
FLUXKIT_RESTIC_KEEP_DAILY=3
FLUXKIT_RESTIC_KEEP_WEEKLY=2
FLUXKIT_RESTIC_KEEP_MONTHLY=1
ENV
export EXPECTED_PUBLISHED=4
FLUXKIT_BACKUP_OFFHOST_REQUIRED=1 backup || fail "local backup with configured restic failed"
[[ ! -e "$work/restic.log" ]] || fail "backup with configured restic uploaded without opt-in"
manifests=("$FLUXKIT_BACKUP_DIR"/SHA256SUMS-*)
deploy_manifest=${manifests[${#manifests[@]}-1]##*/}
touch "$FLUXKIT_BACKUP_DIR"/media-29990101T000000000000000Z.tar.gz
mkdir "$FLUXKIT_BACKUP_DIR"/.backup-orphan
touch "$FLUXKIT_BACKUP_DIR"/.backup-orphan/SHA256SUMS-29990101T000000000000001Z
export EXPECTED_PUBLISHED=4
FLUXKIT_BACKUP_OFFHOST=1 backup || fail "off-host backup failed"
grep -Eq '^backup --host fixture-shop --tag fluxkit-backup-pending-[^ ]+ --files-from-raw ' "$work/restic.log" ||
  fail "restic backup did not receive the published paths with a pending tag"
manifests=("$FLUXKIT_BACKUP_DIR"/SHA256SUMS-*)
good_manifest=${manifests[${#manifests[@]}-1]##*/}
for manifest in "${manifests[@]}"; do
  stamp=${manifest##*/SHA256SUMS-}
  printf '%s\n' "db-$stamp.dump" "media-$stamp.tar.gz" "SHA256SUMS-$stamp"
done >"$work/expected-upload"
cmp "$work/expected-upload" "$work/uploaded-paths" || fail "upload paths differ from the complete published sets"
grep -Fxq "$deploy_manifest" "$work/uploaded-paths" || fail "the timer missed a pre-deploy set"
grep -qx 'forget --prune --host fixture-shop --tag fluxkit-backup --group-by host,tags --keep-daily 3 --keep-weekly 2 --keep-monthly 1' "$work/restic.log"
grep -qx check "$work/restic.log"
good=("$work"/offhost/*/"$good_manifest")
[[ "${#good[@]}" == 1 && "$(cat "${good[0]%/*}/tag")" == fluxkit-backup ]] || fail "successful snapshot was not promoted"
pass "off-host opt-in uploads all published sets, including the pre-deploy backup"

export EXPECTED_PUBLISHED=5
FAKE_FAILURE=restic-partial FAKE_FORGET_FAIL=1 FLUXKIT_BACKUP_OFFHOST=1 backup || fail "off-host failure blocked a local backup"
assert_safe_diagnostic 'back up pending snapshot for restic failed (exit 3)'
assert_safe_diagnostic 'forget pending snapshot for restic failed (exit 4)'
assert_count 'SHA256SUMS-*' 6
FLUXKIT_BACKUP_DIR="$work/recovery" drill --from-offhost || fail "off-host drill did not recover the previous good snapshot"
assert_safe_diagnostic "$good_manifest"
FLUXKIT_BACKUP_DIR="$work/recovery" assert_stopped
export EXPECTED_PUBLISHED=6
if FAKE_FAILURE=restic-partial FLUXKIT_BACKUP_OFFHOST=1 FLUXKIT_BACKUP_OFFHOST_REQUIRED=1 backup; then
  fail "required off-host failure returned success"
fi
assert_safe_diagnostic 'back up pending snapshot for restic failed (exit 3)'
assert_count 'SHA256SUMS-*' 7
snapshots=("$work"/offhost/*/tag)
[[ "${#snapshots[@]}" == 2 ]] || fail "strict run did not forget its pending snapshot"
for tag in "${snapshots[@]}"; do
  if [[ "$(cat "$tag")" == fluxkit-backup-pending-* ]]; then stale=${tag%/tag}; fi
done
recent="$work/offhost/$(printf '%064d' 6)"
cp -R -- "$stale" "$recent"
printf '%s\n' fluxkit-backup-pending-20000101T000000000000000Z >"$recent/tag"
date -u -d '25 hours ago' +%Y-%m-%dT%H:%M:%SZ >"$stale/time"
other_host="$work/offhost/$(printf '%064d' 5)"
cp -R -- "$stale" "$other_host"
printf '%s\n' another-shop >"$other_host/host"
: >"$work/restic.log"
export EXPECTED_PUBLISHED=7
FLUXKIT_BACKUP_OFFHOST=1 backup || fail "off-host retry failed"
[[ ! -e "$stale" && -e "$other_host/tag" && -e "$recent/tag" && -e "${good[0]}" ]] ||
  fail "retry should forget only this host's stale pending snapshot and preserve the last good set"
[[ "$(sed -n '2p' "$work/restic.log")" == "forget ${stale##*/}" ]] ||
  fail "the retry did not clear stale pending snapshots before uploading"
manifests=("$FLUXKIT_BACKUP_DIR"/SHA256SUMS-*)
FLUXKIT_BACKUP_DIR="$work/recovery" drill --from-offhost || fail "off-host drill failed after retry"
assert_safe_diagnostic "${manifests[${#manifests[@]}-1]##*/}"
FLUXKIT_BACKUP_DIR="$work/recovery" assert_stopped
pass "exit 3 preserves recovery; the next run forgets stale pending snapshots and restores the newest promoted set"

export EXPECTED_PUBLISHED=8
if FAKE_FAILURE=restic-timeout FLUXKIT_BACKUP_OFFHOST=1 FLUXKIT_BACKUP_OFFHOST_REQUIRED=1 \
  FLUXKIT_RESTIC_PENDING_MAX_AGE_HOURS=2 FLUXKIT_RESTIC_TIMEOUT=1 backup; then
  fail "required off-host timeout returned success"
fi
assert_safe_diagnostic 'complete off-host backup (timeout 1s) for restic failed (exit 124)'
assert_count 'SHA256SUMS-*' 9
assert_count '.offhost-*' 0
[[ ! -e "$recent" && -e "$other_host/tag" ]] || fail "the pending age override did not apply"
pass "the off-host deadline leaves the local backup published"

export EXPECTED_PUBLISHED=9
if FAKE_FAILURE=restic-skipped FLUXKIT_BACKUP_OFFHOST=1 FLUXKIT_BACKUP_OFFHOST_REQUIRED=1 backup; then
  fail "restic silently skipping a pruned set returned success"
fi
assert_safe_diagnostic 'verify pending snapshot paths for restic failed (exit 3)'
assert_count '*19990101T*' 0
assert_count 'SHA256SUMS-*' 9
snapshots=("$work"/offhost/*/tag)
[[ "${#snapshots[@]}" == 3 ]] || fail "a snapshot missing a pruned set was kept"
pass "a set pruned during upload prevents promotion even when restic returns success"

if FAKE_FAILURE=restore drill; then fail "failed restore returned success"; fi
assert_safe_diagnostic 'failed (exit 8). Check docker ps'
assert_stopped
drill || fail "local drill failed"
grep -qx 'product|1|1' "$work/output" || fail "missing core table counts"
assert_stopped
FAKE_JOURNAL=newer drill || fail "exact migration prefix was rejected"
assert_safe_diagnostic 'warning: the live database has migrations newer'
assert_stopped
if FAKE_JOURNAL=divergent drill; then fail "divergent migration journal returned success"; fi
assert_stopped
if FAKE_FAILURE=foreign-container drill; then fail "drill accepted altered container ownership"; fi
assert_safe_diagnostic 'could not verify restore container ownership'
[[ -e "$work/drill" && ! -e "$work/stopped" ]] || fail "the drill tried to stop a foreign container"
rm -- "$work/drill"
assert_count '.restore-*' 0
labels=$(sort -u "$work/drill-labels" | wc -l)
[[ "$labels" -eq "$(wc -l <"$work/drill-labels")" ]] || fail "the drill reused a container label"
manifests=("$FLUXKIT_BACKUP_DIR"/SHA256SUMS-*)
printf '%s\n' tampered >>"${manifests[${#manifests[@]}-1]}"
if drill; then fail "bad checksums returned success"; fi
assert_safe_diagnostic 'checksum mismatch'
pass "local drill verifies checksums, compares the read-only live journal and stops only its own container"
