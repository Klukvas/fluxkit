#!/usr/bin/env bash
# Invoked by fluxkit-backup under a deadline, after it closes the local backup lock.
set -euo pipefail
set +x
# shellcheck source=infra/backup/fluxkit-backup-common.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/fluxkit-backup-common.sh"

BACKUP_DIR=$1
restic_host=$2
pending_tag="fluxkit-backup-pending-$3"
restic_check="the restic installation, repository access and backup.env"
daily=${FLUXKIT_RESTIC_KEEP_DAILY:-14}
weekly=${FLUXKIT_RESTIC_KEEP_WEEKLY:-8}
monthly=${FLUXKIT_RESTIC_KEEP_MONTHLY:-6}
pending_max_age=${FLUXKIT_RESTIC_PENDING_MAX_AGE_HOURS:-24}
check_now=${FLUXKIT_RESTIC_CHECK:-0}
for count in "$daily" "$weekly" "$monthly" "$pending_max_age"; do
  [[ "$count" =~ ^[1-9][0-9]{0,8}$ ]] || fail "restic retention counts and pending max age must be positive integers"
done
[[ "$check_now" == 0 || "$check_now" == 1 ]] || fail "FLUXKIT_RESTIC_CHECK must be 0 or 1"
command -v jq >/dev/null || fail "off-host backup requires jq"
lock_backup_file "$BACKUP_DIR/.offhost.lock"

forget_stale_pending() {
  local now cutoff snapshots snapshot time created
  now=$(date -u +%s 2>/dev/null) ||
    command_failed "determine the pending snapshot cutoff" "local host" "$?" "the GNU date installation"
  cutoff=$((now - pending_max_age * 3600))
  snapshots=$(restic snapshots --json --host "$restic_host" 2>/dev/null | jq -r --arg recovery "$RESTIC_TAG" '
    .[] | select(any(.tags[]?; test("^fluxkit-backup-pending-[0-9]{8}T[0-9]{15}Z$")))
    | select((.tags | index($recovery)) == null)
    | if (.id | test("^[0-9a-f]{64}$")) and
         (.time | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[^[:space:]]+$"))
      then [.id, .time] | @tsv else error("invalid snapshot metadata") end
  ' 2>/dev/null) || command_failed "list pending snapshots" "restic" "$?" "$restic_check"
  [[ -n "$snapshots" ]] || return 0
  while IFS=$'\t' read -r snapshot time; do
    created=$(date -u -d "$time" +%s 2>/dev/null) ||
      command_failed "read a pending snapshot time" "restic" "$?" "$restic_check"
    if [[ "$created" -lt "$cutoff" ]]; then
      run_restic forget "$snapshot" || command_failed "forget stale pending snapshot" "restic" "$?" "$restic_check"
    fi
  done <<<"$snapshots"
}
forget_stale_pending

pending_snapshot() {
  restic snapshots --json --host "$restic_host" --tag "$pending_tag" 2>/dev/null |
    jq -er 'if length == 1 then .[0].id | select(test("^[0-9a-f]{64}$")) else empty end' 2>/dev/null
}

pending_failed() {
  local snapshot
  if snapshot=$(pending_snapshot); then
    run_restic forget "$snapshot" || command_error "forget pending snapshot" "restic" "$?" "$restic_check"
  fi
  command_failed "$1" "restic" "$2" "$restic_check"
}

staging=$(mktemp -d "$BACKUP_DIR/.offhost-XXXXXX" 2>/dev/null) ||
  command_failed "create off-host staging directory" "local storage" "$?" "backup directory permissions and free space"
trap 'rm -rf -- "$staging"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

published_paths() {
  local manifest stamp name
  for manifest in "$BACKUP_DIR"/SHA256SUMS-*; do
    [[ -f "$manifest" && ! -L "$manifest" ]] || continue
    stamp=${manifest##*/SHA256SUMS-}
    [[ "$stamp" =~ $STAMP_PATTERN ]] || continue
    set_names "$stamp"
    for name in "$dump" "$media" "$sums"; do
      [[ -f "$BACKUP_DIR/$name" && ! -L "$BACKUP_DIR/$name" ]] || return 1
      printf '%s\0' "$BACKUP_DIR/$name" || return 1
    done
  done
}
published_paths >"$staging/paths" ||
  fail "could not list complete published backup sets; the next run will retry"
[[ -s "$staging/paths" ]] || fail "no published backup sets for off-host backup"
run_restic backup --host "$restic_host" --tag "$pending_tag" --files-from-raw "$staging/paths" ||
  pending_failed "back up pending snapshot" "$?"
# Restic can skip a target that disappears before its scan. Check the input paths again before promoting.
while IFS= read -r -d '' path; do
  [[ -f "$path" && ! -L "$path" ]] || pending_failed "verify pending snapshot paths" 3
done <"$staging/paths"
snapshot=$(pending_snapshot) || pending_failed "identify pending snapshot" "$?"
run_restic tag --add "$RESTIC_TAG" --remove "$pending_tag" "$snapshot" ||
  pending_failed "promote pending snapshot" "$?"

# Group by shop and tag so retention works across timestamped paths.
run_restic forget --prune --host "$restic_host" --tag "$RESTIC_TAG" --group-by host,tags \
  --keep-daily "$daily" --keep-weekly "$weekly" --keep-monthly "$monthly" ||
  command_failed "apply snapshot retention" "restic" "$?" "$restic_check"
week=$(date -u +%G-W%V 2>/dev/null) ||
  command_failed "determine the restic check week" "local host" "$?" "the GNU date installation"
last_check=
if [[ -f "$BACKUP_DIR/.restic-check-week" ]]; then
  last_check=$(cat "$BACKUP_DIR/.restic-check-week" 2>/dev/null) || fail "could not read the restic check marker"
fi
if [[ "$check_now" == 1 || "$last_check" != "$week" ]]; then
  run_restic check || command_failed "check repository" "restic" "$?" "$restic_check"
  { printf '%s\n' "$week" >"$staging/check-week" &&
    mv -- "$staging/check-week" "$BACKUP_DIR/.restic-check-week"; } 2>/dev/null ||
    command_failed "save restic check marker" "local storage" "$?" "backup directory permissions and free space"
  log "restic check passed"
fi
log "off-host copy saved"
