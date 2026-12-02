#!/bin/bash
# Shared host deployment helpers. Source from the installed entry point or the offline spec.

release_digest() {
  # Hash ordered file contents, not paths: rollback restores the exact .pre-deploy bytes. Never print env contents.
  local file
  for file in "$1/infra/docker-compose.prod.yml" "$ENV_FILE" "$MEILI_ENV_FILE"; do
    sha256sum < "$file" || return 1
  done | sha256sum | cut -d ' ' -f 1
}

# A plain rename cannot overwrite a nonempty directory. Exchange both names in one filesystem operation so readers
# of current always see a complete directory. The Darwin equivalent lets the spec exercise the exchange locally.
exchange_release_dirs() {
  python3 -I - "$1" "$2" <<'PY'
import ctypes
import os
import sys

libc = ctypes.CDLL(None, use_errno=True)
new, old = map(os.fsencode, sys.argv[1:])
if sys.platform == "darwin":
    result = libc.renamex_np(new, old, 2)  # RENAME_SWAP
else:
    at_fdcwd = -100
    result = libc.renameat2(at_fdcwd, new, at_fdcwd, old, 2)  # RENAME_EXCHANGE
if result != 0:
    errno = ctypes.get_errno()
    raise OSError(errno, os.strerror(errno))
PY
}

check_backup_command() {
  # The check and the call must name the same file: a relative name would be checked here and looked up in PATH later.
  case "$BACKUP_COMMAND" in
    /*) ;;
    *) fail "FLUXKIT_DEPLOY_BACKUP must be an absolute path, got $BACKUP_COMMAND" ;;
  esac
  if [ -f "$BACKUP_COMMAND" ] && [ -x "$BACKUP_COMMAND" ]; then
    backup_enabled=true
  elif [ "${FLUXKIT_DEPLOY_ALLOW_NO_BACKUP:-0}" = 1 ]; then
    log "WARNING: no executable backup command at $BACKUP_COMMAND. Deploying without a backup (FLUXKIT_DEPLOY_ALLOW_NO_BACKUP=1)." >&2
    # shellcheck disable=SC2034 # The entry point reads this result.
    backup_enabled=false
  else
    fail "no executable backup command at $BACKUP_COMMAND. Install it or set FLUXKIT_DEPLOY_ALLOW_NO_BACKUP=1 on a throwaway host."
  fi
}

compose() {
  local release_dir=$1
  shift
  local digest
  digest=$(release_digest "$release_dir") || return 1
  set -- docker compose --env-file "$ENV_FILE" -f "$release_dir/infra/docker-compose.prod.yml" "$@"
  if [ -n "${COMPOSE_TIMEOUT_SECONDS:-}" ]; then
    set -- timeout --kill-after=10s "$COMPOSE_TIMEOUT_SECONDS" "$@"
  fi
  # Compose plugins and credential helpers must not retain the deploy lock.
  FLUXKIT_RELEASE_DIGEST="$digest" FLUXKIT_ENV_FILE="$ENV_FILE" FLUXKIT_MEILI_ENV_FILE="$MEILI_ENV_FILE" "$@" 9>&-
}

env_value() { sed -n "s/^$1=//p" "${2:-$ENV_FILE}"; }

replica_count() {
  local value
  value=$(env_value "$1" "${2:-$ENV_FILE}")
  value=${value:-1}
  [[ "$value" =~ ^[1-9][0-9]*$ ]] || fail "$1 must be a positive integer in ${2:-$ENV_FILE}"
  echo "$value"
}

remove_replicas() {
  local id
  for id in $1; do
    docker stop "$id" >/dev/null || return 1
    docker rm "$id" >/dev/null || return 1
    # One disappearing address at a time, on success and on failure, while both edges refresh Docker DNS.
    sleep 11
  done
}

wait_healthy() {
  local ids=$1 deadline=$((SECONDS + WAIT_SECONDS)) id state pending
  while true; do
    pending=false
    for id in $ids; do
      state=$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id") || return 1
      case "$state" in
        "running healthy") ;;
        "running starting"|"created "*) pending=true ;;
        *) log "replica $id failed health: $state"; return 1 ;;
      esac
    done
    [ "$pending" = true ] || return 0
    [ "$SECONDS" -lt "$deadline" ] || { log "replicas did not become healthy within ${WAIT_SECONDS}s"; return 1; }
    sleep 1
  done
}

roll_service() {
  local release=$1 service=$2 count=$3 old_ids='' old_count=0 expected_digest id actual_digest running
  local unchanged=true new_ids='' all_ids start_ok step new_count
  all_ids=$(compose "$release" ps -a -q "$service" | tr '\n' ' ') || return 1
  for id in $all_ids; do
    running=$(docker inspect -f '{{.State.Running}}' "$id") || return 1
    if [ "$running" = true ]; then
      old_ids="$old_ids $id"
    else
      # A stopped container serves nothing; leaving it lets Compose restart it instead of creating a replacement.
      log "$service: removing non-running container $id before staging"
      docker rm "$id" >/dev/null || return 1
    fi
  done
  # A release from before this script wrote the label (its Compose file does not declare it) creates containers with an
  # empty label: expect that, so a rollback to it keeps its untouched replicas and accepts its replacements.
  if grep -q 'com.fluxkit.release-digest' "$release/infra/docker-compose.prod.yml"; then
    expected_digest=$(release_digest "$release") || return 1
    [ -n "$expected_digest" ] || return 1
  else
    expected_digest=''
  fi
  for id in $old_ids; do
    old_count=$((old_count + 1))
    actual_digest=$(docker inspect -f '{{index .Config.Labels "com.fluxkit.release-digest"}}' "$id") || return 1
    [ "$actual_digest" = "$expected_digest" ] || unchanged=false
  done
  if [ "$unchanged" = true ] && [ "$old_count" -eq "$count" ]; then
    log "$service: $count replicas already use this release digest"
    return 0
  fi

  # Docker DNS publishes starting containers too. Admit at most one unready address at a time so two edge tries suffice.
  for ((step = 1; step <= count; step++)); do
    log "$service: starting replacement $step/$count alongside $old_count old replicas"
    start_ok=true
    compose "$release" up -d --no-build --no-deps --no-recreate --scale "$service=$((old_count + step))" "$service" || start_ok=false
    all_ids=$(compose "$release" ps -a -q "$service" | tr '\n' ' ') || return 1
    new_count=0
    for id in $all_ids; do
      case " $old_ids " in
        *" $id "*) ;;
        *)
          new_count=$((new_count + 1))
          case " $new_ids " in
            *" $id "*) ;;
            # Newest first: if this stage fails, withdraw its unready address before healthy staged replicas.
            *) new_ids="$id $new_ids" ;;
          esac
          actual_digest=$(docker inspect -f '{{index .Config.Labels "com.fluxkit.release-digest"}}' "$id") || start_ok=false
          if [ "$actual_digest" != "$expected_digest" ]; then
            log "$service: replacement $id has the wrong release digest"
            start_ok=false
          fi
          ;;
      esac
    done
    if [ "$start_ok" != true ] || [ "$new_count" -ne "$step" ] || ! wait_healthy "$new_ids"; then
      log "$service: replacements failed; removing only the new replicas, keeping the old ones"
      remove_replicas "$new_ids" || return 1
      return 1
    fi
  done
  # Both edges refresh Docker DNS within about 2 s (nginx valid=1s, Caddy refresh 1s); 11 s is a wide margin.
  # Discover new addresses before removing any old one.
  log "$service: replacements healthy; waiting for edge DNS refresh"
  sleep 11
  log "$service: draining and removing $old_count old replicas"
  remove_replicas "$old_ids" || return 1
  log "$service: $count replacements serving"
}

start_release() {
  local release=$1 api_count=$2 storefront_count=$3 migrate_status=0
  log "starting infrastructure"
  compose "$release" up -d --wait --wait-timeout "$WAIT_SECONDS" --no-build postgres meilisearch redis || return 1
  log "running migrations to completion"
  # Foreground completion, including the exit code: an unhealthy or failed migration never starts new API replicas.
  COMPOSE_TIMEOUT_SECONDS="$MIGRATE_WAIT_SECONDS" compose "$release" up --no-build --no-deps --force-recreate --exit-code-from migrate migrate || migrate_status=$?
  if [ "$migrate_status" -ne 0 ]; then
    if [ "$migrate_status" -eq 124 ] || [ "$migrate_status" -eq 137 ]; then
      log "migrations exceeded ${MIGRATE_WAIT_SECONDS}s; killing and removing migrate"
      # Postgres rolls back an interrupted migration transaction; a non-transactional migration file needs the backup.
      compose "$release" kill migrate || true
      compose "$release" rm -f migrate || true
    fi
    return 1
  fi
  roll_service "$release" api "$api_count" || return 1
  roll_service "$release" storefront "$storefront_count" || return 1
  log "starting edge and remaining services"
  # Application configuration already matches. Compose restarts the exited migrate container (nothing pending), then edge/rest.
  compose "$release" up -d --wait --wait-timeout "$WAIT_SECONDS" --no-build || return 1
}

prune_deploy_logs() {
  local LC_ALL=C current_log=$1 file
  # Keep this run and the 19 newest prior logs, in UTC timestamp order.
  set --
  for file in "$LOG_DIR"/fluxkit-deploy-*.log; do
    [[ "$file" != "$current_log" && -f "$file" && ! -L "$file" ]] || continue
    [[ "${file##*/}" =~ ^fluxkit-deploy-[0-9]{8}T[0-9]{15}Z-([0-9a-f]{7}|[0-9a-f]{40})-[a-zA-Z0-9]{6}\.log$ ]] || continue
    set -- "$@" "$file"
  done
  while [ "$#" -gt 19 ]; do
    rm -f -- "$1" "$1.summary" "$1.status"
    shift
  done
}

read_deploy_config() {
  local LC_ALL=C config=$1 line key value line_number=0
  [[ -e "$config" || -L "$config" ]] || return 0
  trusted_path "$config" file || fail "deploy configuration must be a root-owned regular file without group/world write access"
  # Bash read can discard NUL bytes. Compare against a NUL-stripped stream before parsing.
  # shellcheck disable=SC2094 # Both commands only read the configuration.
  LC_ALL=C tr -d '\000' < "$config" | cmp -s "$config" - ||
    fail "deploy configuration contains a NUL byte"
  while IFS= read -r line || [ -n "$line" ]; do
    line_number=$((line_number + 1))
    case "$line" in
      ''|'#'*) continue ;;
      *=*) key=${line%%=*}; value=${line#*=} ;;
      *) fail "expected KEY=value in deploy configuration at line $line_number" ;;
    esac
    [[ -n "$value" && "$value" != *[[:cntrl:]]* ]] ||
      fail "invalid deploy configuration value at line $line_number"
    case "$key" in
      FLUXKIT_DEPLOY_SOURCE|FLUXKIT_ENV_FILE|FLUXKIT_MEILI_ENV_FILE|FLUXKIT_DEPLOY_BACKUP)
        [[ "$value" == /* ]] || fail "expected an absolute path in deploy configuration at line $line_number"
        ;;
      FLUXKIT_DEPLOY_BRANCH) ;;
      *) fail "unsupported deploy configuration key at line $line_number" ;;
    esac
    case "$key" in
      FLUXKIT_DEPLOY_SOURCE) SOURCE=$value ;;
      FLUXKIT_DEPLOY_BRANCH) BRANCH=$value ;;
      FLUXKIT_ENV_FILE) ENV_FILE=$value ;;
      FLUXKIT_MEILI_ENV_FILE) MEILI_ENV_FILE=$value ;;
      FLUXKIT_DEPLOY_BACKUP) BACKUP_COMMAND=$value ;;
    esac
  done < "$config"
}

source_git() {
  git --no-replace-objects -c core.hooksPath=/dev/null -C "$SOURCE" "$@"
}

fetch_branch() {
  source_git check-ref-format "refs/heads/$BRANCH" || fail "invalid source branch"
  # An SSH ControlPersist process for the source remote may outlive Git.
  timeout 120 git --no-replace-objects -c core.hooksPath=/dev/null -C "$SOURCE" fetch --no-tags --prune origin \
    "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH" 9>&- ||
    fail "cannot fetch $BRANCH from the source repository"
}

commit_is_on_branch() {
  [ "$(source_git cat-file -t "$1")" = commit ] &&
    source_git merge-base --is-ancestor "$1" "refs/remotes/origin/$BRANCH"
}

verify_release() {
  [ "$(source_git cat-file -t "$1")" = commit ] || fail "unknown commit"
  source_git merge-base --is-ancestor "$1" "refs/remotes/origin/$BRANCH" || fail "commit is not on $BRANCH"
}

resolve_legacy_sha() {
  local prefix=$1 resolved objects
  resolved=$(source_git rev-parse --verify --quiet "$prefix^{commit}") || return 1
  [[ "$resolved" =~ ^[0-9a-f]{40}$ && "$resolved" == "$prefix"* ]] || return 1
  # Ref names must not resolve an otherwise ambiguous short object name.
  objects=$(source_git rev-parse --disambiguate="$prefix") || return 1
  [ "$objects" = "$resolved" ] && commit_is_on_branch "$resolved" || return 1
  printf '%s\n' "$resolved"
}

stage_release() {
  local LC_ALL=C sha=$1 staging=$2 record metadata mode type oid path
  local listing="$staging/.tree"
  source_git ls-tree -r -z --full-tree "$sha" -- infra > "$listing" || return 1
  while IFS= read -r -d '' record; do
    metadata=${record%%$'\t'*}
    path=${record#*$'\t'}
    read -r mode type oid <<< "$metadata"
    case "$mode:$type:$path" in
      100644:blob:infra/*|100755:blob:infra/*) ;;
      *) printf 'invalid release tree entry: %s %q\n' "$mode" "$path" >&2; return 1 ;;
    esac
    case "/$path/" in
      *'/../'*|*'/./'*|*'//'*|*[[:cntrl:]]*)
        printf 'invalid release tree path: %q\n' "$path" >&2
        return 1
        ;;
    esac
    (umask 022; mkdir -p -- "$staging/${path%/*}") || return 1
    source_git cat-file blob "$oid" > "$staging/$path" || return 1
    chmod -- "${mode#100}" "$staging/$path" || return 1
  done < "$listing"
  rm -- "$listing" || return 1
  [ -f "$staging/infra/docker-compose.prod.yml" ] || return 1
  printf '%s\n' "$sha" > "$staging/.source-sha" && chmod -- 644 "$staging/.source-sha"
}

release_matches_stage() {
  python3 -I - "$1" "$2" "$EUID" <<'PYVERIFY'
import stat
import sys
from pathlib import Path

staged, published = map(Path, sys.argv[1:3])
owner = int(sys.argv[3])

def check(wanted, actual):
    expected_mode = wanted.stat().st_mode
    info = actual.lstat()
    if stat.S_IFMT(info.st_mode) != stat.S_IFMT(expected_mode):
        raise ValueError(f"release entry type differs: {actual}")
    if info.st_uid != owner or info.st_mode & 0o022:
        raise ValueError(f"release entry has unsafe ownership or permissions: {actual}")
    if stat.S_ISDIR(expected_mode):
        names = {entry.name for entry in wanted.iterdir()}
        if names != {entry.name for entry in actual.iterdir()}:
            raise ValueError(f"release directory listing differs: {actual}")
        for name in sorted(names):
            check(wanted / name, actual / name)
    elif (
        (wanted != staged / ".source-sha" and info.st_mode != expected_mode)
        or actual.read_bytes() != wanted.read_bytes()
    ):
        raise ValueError(f"release file differs: {actual}")

try:
    check(staged, published)
except (OSError, ValueError) as error:
    sys.exit(str(error))
PYVERIFY
}

# Canonical public records, suitable for reading with "read -r name kind required".
runtime_manifest() {
  [ -f "$1" ] || { echo 'missing runtime-env.list' >&2; return 1; }
  LC_ALL=C awk '
    BEGIN {
      host["FLUXKIT_IMAGE_PREFIX"]=host["FLUXKIT_CERTS_DIR"]="required"
      host["FLUXKIT_IMAGE_TAG"]=host["COMPOSE_PROJECT_NAME"]="-"
    }
    { sub(/#.*/, "") }
    NF == 0 { next }
    NF != 3 || $1 !~ /^[A-Z][A-Z0-9_]*$/ || seen[$1]++ ||
      $2 !~ /^(variable|secret|derived|host)$/ || $3 !~ /^(required|-)$/ ||
      ($2 == "host") != ($1 in host) || (($1 in host) && $3 != host[$1]) {
      print "invalid runtime manifest line " NR > "/dev/stderr"; exit 1
    }
    { print $1, $2, $3 }
    END { for (name in host) if (!(name in seen)) exit 1 }
  ' "$1"
}

runtime_header() {
  echo '# fluxkit runtime env v1 (rendered by .github/workflows/deploy.yml; edit the GitHub Environment, not this file)'
}

runtime_value_ok() {
  # The SSH forced command uses the C locale. Match the UTF-8 bytes for C1 controls and the remaining
  # Unicode White_Space characters explicitly so the runner and host enforce the same boundaries.
  local LC_ALL=C c1=$'\xc2[\x80-\x9f]'
  local space=$'([[:space:]]|\xc2\xa0|\xe1\x9a\x80|\xe2\x80[\x80-\x8a\xa8\xa9\xaf]|\xe2\x81\x9f|\xe3\x80\x80)'
  local unsafe_space="^${space}|${space}$|${space}#"
  [[ "$1" != *[[:cntrl:]]* && ! "$1" =~ $c1 && ! "$1" =~ $unsafe_space &&
    "$1" != *'$'* && "$1" != \"* && "$1" != \'* ]]
}

runtime_hash() { sha256sum | cut -d ' ' -f 1; }

# Bash read skips NUL. Check the original bytes before any line-oriented parsing.
runtime_no_nul() {
  # shellcheck disable=SC2094 # Both commands only read the file.
  LC_ALL=C tr -d '\000' < "$1" | cmp -s "$1" -
}

validate_runtime_payload() {
  set +x
  local file=$1 manifest name kind required line marker trailer count seen=' ' nonempty=' ' number=2
  local trailer_re='^# end lines=([0-9]+) sha256=([a-f0-9]{64})$'
  manifest=$(runtime_manifest "$2") || fail 'unavailable or invalid release runtime manifest'
  [[ $(wc -c < "$file") -le 65536 ]] || fail 'runtime payload exceeds 64 KiB'
  runtime_no_nul "$file" || fail 'invalid runtime payload bytes'
  {
    IFS= read -r line && [[ "$line" == "$(runtime_header)" ]] || fail 'invalid runtime header at line 1'
    IFS= read -r marker && [[ "$marker" =~ ^#\ rendered\ sha256=[0-9a-f]{64}$ ]] || fail 'invalid rendered marker at line 2'
  } < "$file"
  # A broken transfer can put a value where a name belongs. Verify the complete frame first.
  IFS= read -r trailer < <(tail -n 1 "$file") && [[ "$trailer" =~ $trailer_re ]] || fail 'invalid runtime trailer'
  count=${BASH_REMATCH[1]}
  [[ "$count" == "$(( $(wc -l < "$file") - 3 ))" ]] || fail 'incorrect runtime line count'
  [[ "$(sed '$d' "$file" | runtime_hash)" == "${trailer##*=}" ]] || fail 'incorrect runtime payload hash'
  [[ "$(sed '1,2d; $d' "$file" | runtime_hash)" == "${marker##*=}" ]] || fail 'incorrect rendered hash'
  while IFS= read -r line; do
    number=$((number + 1))
    [[ "$line" =~ ^([A-Z][A-Z0-9_]*)= ]] || fail "invalid assignment at line $number"
    name=${BASH_REMATCH[1]}
    case $'\n'$manifest$'\n' in
      *$'\n'"$name host "* ) fail "host-owned runtime name $name" ;;
      *$'\n'"$name "* ) ;;
      *) fail "unknown runtime name at line $number" ;;
    esac
    [[ "$seen" != *" $name "* ]] || fail "duplicate runtime name $name"
    runtime_value_ok "${line#*=}" || fail "invalid runtime value for $name"
    if [[ -n "${line#*=}" ]]; then nonempty+="$name "; fi
    seen+="$name "
  done < <(sed '1,2d; $d' "$file")
  while read -r name kind required; do
    [[ "$kind" != host ]] || continue
    [[ "$required" != required || "$nonempty" == *" $name "* ]] || fail "missing required runtime name $name"
  done <<< "$manifest"
}

# Append literal host settings in manifest order so an identical release keeps its digest.
append_host_settings() {
  local name kind required line found
  local manifest
  manifest=$(runtime_manifest "$2") || fail 'invalid release runtime manifest'
  runtime_no_nul "$1" || fail 'invalid live runtime env bytes'
  while read -r name kind required; do
    [[ "$kind" == host && "$name" != FLUXKIT_IMAGE_TAG ]] || continue
    found=false
    while IFS= read -r line || [[ -n "$line" ]]; do
      [[ "$line" == "$name="* ]] || continue
      [[ "$found" == false ]] || fail "duplicate host name $name"
      runtime_value_ok "${line#*=}" || fail "invalid host value for $name"
      [[ "$required" != required || -n "${line#*=}" ]] || fail "missing required host name $name"
      printf '%s\n' "$line" >> "$3"
      found=true
    done < "$1"
    [[ "$found" == true || "$required" != required ]] || fail "missing required host name $name"
  done <<< "$manifest"
  printf 'FLUXKIT_IMAGE_TAG=%s\n' "$sha" >> "$3"
}

check_runtime_drift() {
  local marker actual manifest
  marker=$(sed -n '/^# rendered sha256=/p' "$1") || fail 'cannot read live runtime env'
  [[ -n "$marker" ]] || return 0
  manifest=$(runtime_manifest "$2") || fail 'invalid release runtime manifest'
  # A noncanonical assignment (for example an indented override) can still alter Compose configuration.
  local instruction='host configuration drift: move the change into the GitHub Environment, or delete the marker line to accept the overwrite'
  actual=$(LC_ALL=C awk -F= '
    FILENAME == "-" {split($0, fields, " "); if (fields[2] == "host") host[fields[1]]=1; next}
    /^[[:space:]]*(#|$)/ {next}
    /^[A-Z][A-Z0-9_]*=/ {if (!($1 in host)) print; next}
    {exit 1}
  ' - "$1" <<< "$manifest" | runtime_hash) || fail "$instruction"
  [[ "$marker" == "# rendered sha256=$actual" ]] || fail "$instruction"
}

diff_runtime_names() {
  local manifest
  manifest=$(runtime_manifest "$3") || fail 'invalid release runtime manifest'
  python3 -I - "$manifest" "$1" "$2" <<'PYDIFF'
import sys

# Compare raw bytes. Only names from the verified manifest can enter the output.
kinds = {name.encode(): kind for name, kind, _ in (row.split() for row in sys.argv[1].splitlines())}
def assignments(path):
    known = {}
    unlisted = 0
    with open(path, "rb") as stream:
        for line in stream:
            name, equals, value = line.rstrip(b"\n").partition(b"=")
            if not equals or name not in kinds or b"\0" in value:
                unlisted += 1
            elif kinds[name] != "host":
                known[name] = value
    return known, unlisted

live, unlisted = assignments(sys.argv[2])
candidate, _ = assignments(sys.argv[3])
print("added:", *(n.decode() for n in candidate if n not in live))
print("removed:", *(n.decode() for n in live if n not in candidate))
print("changed:", *(n.decode() for n in candidate if n in live and live[n] != candidate[n]))
print("unlisted:", unlisted)
PYDIFF
}
