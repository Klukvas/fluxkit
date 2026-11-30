# shellcheck shell=bash
# shellcheck disable=SC2034 # Settings and set names are also used by both callers.
# Shared host settings for fluxkit-backup and fluxkit-restore-drill.

export LC_ALL=C
umask 077

ENV_FILE=${FLUXKIT_ENV_FILE:-/etc/fluxkit/production.env}
MEILI_ENV_FILE=${FLUXKIT_MEILI_ENV_FILE:-/etc/fluxkit/meilisearch.env}
FLUXKIT_ROOT=${FLUXKIT_ROOT:-/opt/fluxkit}
BACKUP_DIR=${FLUXKIT_BACKUP_DIR:-/var/backups/fluxkit}
BACKUP_ENV_FILE=${FLUXKIT_BACKUP_ENV_FILE:-/etc/fluxkit/backup.env}
STAMP_PATTERN='^[0-9]{8}T[0-9]{15}Z$'
RESTIC_TAG=fluxkit-backup

log() { printf '%s: %s\n' "${0##*/}" "$*"; }
fail() { log "$*" >&2; exit 1; }
command_error() { log "$1 for $2 failed (exit $3). Check $4." >&2; }
command_failed() { command_error "$@"; exit 1; }

lock_backups() {
  local mode
  while [[ "$BACKUP_DIR" != / ]]; do
    case "$BACKUP_DIR" in
      */) BACKUP_DIR=${BACKUP_DIR%/} ;;
      */.) BACKUP_DIR=${BACKUP_DIR%/.}; BACKUP_DIR=${BACKUP_DIR:-/} ;;
      *) break ;;
    esac
  done
  [[ ! -L "$BACKUP_DIR" ]] || fail "backup directory must not be a symlink; check FLUXKIT_BACKUP_DIR"
  mkdir -p -- "$BACKUP_DIR" 2>/dev/null ||
    command_failed "create backup directory" "local storage" "$?" "FLUXKIT_BACKUP_DIR permissions"
  mode=$(stat -c '%a' -- "$BACKUP_DIR" 2>/dev/null) ||
    command_failed "inspect backup directory" "local storage" "$?" "FLUXKIT_BACKUP_DIR permissions"
  [[ -d "$BACKUP_DIR" && ! -L "$BACKUP_DIR" && -O "$BACKUP_DIR" && "$mode" =~ [0145][0145]$ ]] ||
    fail "backup directory must be owned by the running user and must not be group or world writable; check FLUXKIT_BACKUP_DIR permissions"
  BACKUP_DIR=$(CDPATH='' cd -- "$BACKUP_DIR" 2>/dev/null && pwd -P) ||
    command_failed "resolve backup directory" "local storage" "$?" "FLUXKIT_BACKUP_DIR permissions"
  # Share the lock with the drill so retention cannot remove the set it is reading.
  lock_backup_file "$BACKUP_DIR/.backup.lock"
}

lock_backup_file() {
  local lock=$1
  [[ ! -L "$lock" ]] || fail "backup lock must not be a symlink; check ${lock##*/} in FLUXKIT_BACKUP_DIR"
  if [[ ! -e "$lock" ]]; then
    # Two invocations may race to create the lock. Only one can create the file.
    (set -o noclobber; : >"$lock") 2>/dev/null || [[ -f "$lock" ]] ||
      fail "could not create backup lock; check FLUXKIT_BACKUP_DIR permissions"
  fi
  [[ -f "$lock" && ! -L "$lock" && -O "$lock" ]] || fail "backup lock must be a regular file owned by the running user"
  { exec 9<"$lock"; } 2>/dev/null ||
    command_failed "open backup lock" "local storage" "$?" "FLUXKIT_BACKUP_DIR permissions"
  flock -x 9 2>/dev/null || command_failed "acquire backup lock" "local storage" "$?" "the backup directory filesystem"
}

compose() {
  FLUXKIT_ENV_FILE="$ENV_FILE" FLUXKIT_MEILI_ENV_FILE="$MEILI_ENV_FILE" \
    docker compose --env-file "$ENV_FILE" -f "$FLUXKIT_ROOT/current/infra/docker-compose.prod.yml" "$@" 2>/dev/null
}

postgres() {
  # Expand credentials only in the container. Discard raw diagnostics, which can include row data.
  # shellcheck disable=SC2016
  compose exec -T postgres sh -ec '
    export PGPASSWORD="$POSTGRES_PASSWORD" PGUSER="$POSTGRES_USER" PGDATABASE="$POSTGRES_DB"
    export PGHOST=/var/run/postgresql
    exec "$@"
  ' sh "$@"
}

newest_manifest() {
  local manifest stamp newest=
  # With LC_ALL=C, the glob is in timestamp order.
  for manifest in "$1"/SHA256SUMS-*; do
    [[ -f "$manifest" && ! -L "$manifest" ]] || continue
    stamp=${manifest##*/SHA256SUMS-}
    [[ "$stamp" =~ $STAMP_PATTERN ]] && newest=$manifest
  done
  [[ -n "$newest" ]] || return 1
  printf '%s\n' "$newest"
}

set_names() {
  dump="db-$1.dump"
  media="media-$1.tar.gz"
  sums="SHA256SUMS-$1"
}

set_checksums() (
  cd -- "$1" || exit
  sha256sum -- "$dump" "$media"
)

require_private_file() {
  [[ -f "$1" && ! -L "$1" && "$(stat -c '%u:%a' -- "$1" 2>/dev/null)" == "$EUID:600" ]] ||
    fail "$2 must be a regular file owned by the backup user with mode 600"
}

load_restic_config() {
  # Only the dedicated host file opts in, even if the caller has restic credentials.
  unset RESTIC_REPOSITORY RESTIC_PASSWORD_FILE
  if [[ -e "$BACKUP_ENV_FILE" || -L "$BACKUP_ENV_FILE" ]]; then
    require_private_file "$BACKUP_ENV_FILE" "backup.env"
    set -a
    # shellcheck source=/dev/null
    source "$BACKUP_ENV_FILE" >/dev/null 2>&1 || fail "could not read backup.env"
    set +a
  fi
  if [[ -n "${RESTIC_REPOSITORY:-}${RESTIC_PASSWORD_FILE:-}" ]]; then
    [[ -n "${RESTIC_REPOSITORY:-}" && -n "${RESTIC_PASSWORD_FILE:-}" ]] ||
      fail "off-host backup requires RESTIC_REPOSITORY and RESTIC_PASSWORD_FILE"
    require_private_file "$RESTIC_PASSWORD_FILE" "restic password file"
    restic_host=${FLUXKIT_RESTIC_HOST:-$(hostname)}
  fi
}

run_restic() {
  # Backend errors can include a repository URL or credentials.
  restic "$@" >/dev/null 2>&1
}
