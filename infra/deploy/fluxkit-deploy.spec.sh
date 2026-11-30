#!/usr/bin/env bash
# Release verification uses disposable local Git repositories. Docker/Compose, health and DNS waits are in-memory
# boundaries, so no running containers or real env/release files are changed. Real rollout: scripts/deploy-smoke.sh.
# shellcheck disable=SC2030 # Each fixture deliberately configures these variables for its own subshell.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=infra/deploy/fluxkit-deploy
source "$SCRIPT_DIR/fluxkit-deploy"
load_deploy_lib "$SCRIPT_DIR"

(
  fixture=$(mktemp -d)
  trap 'rm -rf "$fixture"' EXIT
  summary_file="$fixture/summary"
  result=0
  (
    log 'running migrations to completion'
    printf 'private migration output\n'
    fail 'release failed'
  ) > "$fixture/detail" 2>&1 || result=$?
  [[ "$result" == 1 ]] || { echo 'FAIL: deploy failure must exit 1'; exit 1; }
  printf 'fluxkit deploy: running migrations to completion\nfluxkit deploy: release failed\n' > "$fixture/expected"
  cmp "$fixture/expected" "$summary_file"
  grep -qx 'private migration output' "$fixture/detail"
)
echo 'ok   summary carries status and failure lines without detailed command output'

expect_failure() {
  local expected=$1 message result=0
  shift
  message=$("$@" 2>&1) || result=$?
  if [[ "$result" != 1 || "$message" != *"$expected"* ]]; then
    printf 'FAIL: expected exit 1 and %s, got exit %s: %s\n' "$expected" "$result" "$message" >&2
    exit 1
  fi
}

(
  unset SSH_ORIGINAL_COMMAND
  fixture=$(mktemp -d)
  trap 'rm -rf "$fixture"' EXIT
  export FLUXKIT_DEPLOY_LOG_DIR="$fixture/logs" FLUXKIT_DEPLOY_LOCK="$fixture/deploy.lock"
  sha=0123456789abcdef0123456789abcdef01234567
  usage='usage: deploy <full 40-character commit sha>'
  for invalid in "${sha:0:7}" "A${sha:1}" "$sha extra" "$sha"$'\n'; do
    expect_failure "$usage" bash "$SCRIPT_DIR/fluxkit-deploy" deploy "$invalid"
    SSH_ORIGINAL_COMMAND="deploy $invalid" expect_failure "$usage" bash "$SCRIPT_DIR/fluxkit-deploy"
  done
  expect_failure "$usage" bash "$SCRIPT_DIR/fluxkit-deploy" deploy "$sha" ""
  expect_failure "$usage" bash "$SCRIPT_DIR/fluxkit-deploy" "deploy $sha"
  expect_failure "$usage" bash "$SCRIPT_DIR/fluxkit-deploy" --worker "$sha" "$fixture/worker.log"
  SSH_ORIGINAL_COMMAND='' expect_failure "$usage" bash "$SCRIPT_DIR/fluxkit-deploy" deploy "$sha"
  SSH_ORIGINAL_COMMAND="deploy  $sha" expect_failure "$usage" bash "$SCRIPT_DIR/fluxkit-deploy"
  SSH_ORIGINAL_COMMAND='recover' expect_failure "$usage" bash "$SCRIPT_DIR/fluxkit-deploy"
  SSH_ORIGINAL_COMMAND="restage-current $sha" expect_failure "$usage" bash "$SCRIPT_DIR/fluxkit-deploy"
  expect_failure 'usage: recover' bash "$SCRIPT_DIR/fluxkit-deploy" recover "$sha"
  if [ "$EUID" -ne 0 ]; then
    expect_failure 'deploy must run as root' bash "$SCRIPT_DIR/fluxkit-deploy" recover
    expect_failure 'deploy must run as root' bash "$SCRIPT_DIR/fluxkit-deploy" restage-current
  fi
  [[ ! -e "$FLUXKIT_DEPLOY_LOG_DIR" && ! -e "$FLUXKIT_DEPLOY_LOCK" ]]
)
echo 'ok   manual and forced commands require exactly deploy and a full lowercase SHA'

(
  unset SSH_ORIGINAL_COMMAND
  fixture=$(mktemp -d)
  trap 'rm -rf "$fixture"' EXIT
  origin="$fixture/origin"
  SOURCE="$fixture/source.git"
  BRANCH=main
  git init -q --object-format=sha1 -b "$BRANCH" "$origin"
  git -C "$origin" config user.name 'Deploy spec'
  git -C "$origin" config user.email 'deploy-spec@example.invalid'
  git -C "$origin" config commit.gpgSign false
  mkdir "$origin/infra" "$fixture/releases"
  printf 'services: {}\n' > "$origin/infra/docker-compose.prod.yml"
  git -C "$origin" add infra
  git -C "$origin" commit -qm first
  sha=$(git -C "$origin" rev-parse HEAD)
  git -C "$origin" commit --allow-empty -qm tip
  git clone -q --bare --no-local --single-branch --branch main "$origin" "$SOURCE"
  git -C "$origin" checkout -qb other "$sha"
  git -C "$origin" commit --allow-empty -qm other
  off_branch=$(git -C "$origin" rev-parse HEAD)

  fetch_branch
  verify_release "$sha"
  [[ "$(resolve_legacy_sha "${sha:0:7}")" == "$sha" ]]
  expect_failure 'unknown commit' verify_release "$off_branch"
  git -C "$SOURCE" fetch -q --no-tags origin refs/heads/other
  git -C "$SOURCE" cat-file -e "$off_branch^{commit}"
  expect_failure 'commit is not on main' verify_release "$off_branch"
  if resolve_legacy_sha "${off_branch:0:7}"; then
    fail 'resolved an off-branch legacy SHA'
  fi
  git -C "$origin" -c tag.gpgSign=false tag -am 'annotated tag' annotated "$sha"
  annotated_sha=$(git -C "$origin" rev-parse annotated)
  git -C "$SOURCE" fetch -q --no-tags origin refs/tags/annotated
  expect_failure 'unknown commit' verify_release "$annotated_sha"
  FLUXKIT_ROOT="$fixture"
  ENV_FILE="$fixture/env"
  MEILI_ENV_FILE="$fixture/meili"
  LOG_DIR=$fixture
  deploy_log="$fixture/worker.log"
  summary_file="$deploy_log.summary"
  exec 9> "$fixture/deploy.lock"
  legacy="$fixture/releases/${sha:0:7}"
  mkdir -p "$legacy/infra"
  chmod go-w "$fixture/releases" "$legacy"
  ln -s "$legacy" "$fixture/current"
  printf 'FLUXKIT_IMAGE_TAG=%s\n# retain these exact bytes\n' "${sha:0:7}" > "$ENV_FILE"
  cp "$ENV_FILE" "$fixture/original-env"
  printf 'legacy compose\n' > "$legacy/infra/docker-compose.prod.yml"

  git -C "$SOURCE" remote set-url origin "$fixture/missing"
  expect_failure 'cannot fetch main from the source repository' deploy_release
  grep -qx 1 "$deploy_log.status"
  grep -qx 'fluxkit deploy: deployment failed (phase: fetch, exit 1)' "$summary_file"
  [[ "$(tail -n 1 "$summary_file")" == 'fluxkit deploy: the running release was not changed' ]]
  git -C "$SOURCE" remote set-url origin "$origin"

  # Reaching either boundary is a test failure, even if the deploy eventually refuses.
  # shellcheck disable=SC2329 # deploy_release calls this fake Compose boundary.
  compose() { touch "$fixture/pull-attempted"; return 2; }
  BACKUP_COMMAND="$fixture/backup"
  printf '#!/bin/bash\ntouch "%s/backup-attempted"\n' "$fixture" > "$BACKUP_COMMAND"
  chmod +x "$BACKUP_COMMAND"
  unverified="the running release is not verified: run \`fluxkit-deploy restage-current\` as root on the host"
  expect_failure "$unverified" deploy_release
  printf '%s\n' "$sha" > "$legacy/.source-sha"
  expect_failure "$unverified" deploy_release
  [[ ! -e "$fixture/pull-attempted" && ! -e "$fixture/backup-attempted" &&
    ! -e "$ENV_FILE.pre-deploy" && "$(cat "$legacy/infra/docker-compose.prod.yml")" == 'legacy compose' ]]

  recover_instruction="run \`fluxkit-deploy recover\` as root on the host"
  mkdir "$fixture/releases/.incoming-abc123" "$fixture/.switch-abc123"
  expect_failure "$recover_instruction" deploy_release
  recover_release
  [[ ! -e "$fixture/releases/.incoming-abc123" && ! -e "$fixture/.switch-abc123" ]]
  check_switch_state

  (umask 0002; restage_current '')
  cmp "$fixture/original-env" "$ENV_FILE"
  grep -qx "$sha" "$legacy/.source-sha"
  [[ "$(stat -c %a "$legacy/.source-sha")" == 644 &&
    "$(stat -c %a "$legacy")" == 755 && "$(stat -c %a "$legacy/infra")" == 755 ]] ||
    fail 'restage did not publish a 0644 marker and 0755 directories'
  [[ "$(readlink "$fixture/current")" == "$legacy" && -z "$(find "$fixture/releases" -name '.incoming-*' -print)" ]]

  next_sha=$(git -C "$origin" rev-parse main)
  next_release="$fixture/releases/${next_sha:0:7}"
  mkdir "$next_release"
  cp "$ENV_FILE" "$ENV_FILE.pre-deploy"
  printf 'FLUXKIT_IMAGE_TAG=%s\n' "$next_sha" > "$ENV_FILE"
  point_current "$next_release"
  expect_failure "interrupted deployment left $ENV_FILE.pre-deploy: $recover_instruction" deploy_release
  chmod g+w "$legacy/.source-sha"
  expect_failure 'the saved release is not verified' recover_release
  [[ "$(env_value FLUXKIT_IMAGE_TAG)" == "$next_sha" ]]
  current_points_to "$next_release"
  chmod g-w "$legacy/.source-sha"
  mkdir "$fixture/releases/.incoming-abc123" "$fixture/.switch-abc123"

  # shellcheck disable=SC2329 # recover_release calls this fake rollout boundary.
  start_release() {
    ( : >&9 ) 2>/dev/null || fail 'recovery lost the lock descriptor before rollout'
    [[ "$1 $2 $3" == "$legacy 1 1" && -f "$ENV_FILE.pre-deploy" ]] &&
      cmp -s "$fixture/original-env" "$ENV_FILE" && current_points_to "$legacy" &&
      touch "$fixture/recovered"
  }
  recover_release
  cmp "$fixture/original-env" "$ENV_FILE"
  [[ -f "$fixture/recovered" && ! -e "$ENV_FILE.pre-deploy" &&
    ! -e "$fixture/releases/.incoming-abc123" && ! -e "$fixture/.switch-abc123" ]] || fail 'recovery did not complete'
  check_switch_state
  point_current "$next_release"
  expect_failure 'does not match' deploy_release
  expect_failure 'restore the env file and matching current symlink from a verified backup' recover_release
  echo 'ok   deployment refuses unverified or interrupted state, restage verifies legacy, and recovery restores env and current'

  point_current "$legacy"
  rmdir "$next_release"
  printf 'FLUXKIT_IMAGE_PREFIX=example.invalid/fluxkit\n' >> "$ENV_FILE"
  cat > "$BACKUP_COMMAND" <<'SH'
#!/bin/bash
if ( : >&9 ) 2>/dev/null; then exit 2; fi
touch "${FLUXKIT_ENV_FILE%/*}/backup-ran"
SH
  sha=$next_sha
  PRUNE_COMMAND="$fixture/no-prune"
  # shellcheck disable=SC2329 # deploy_release calls this fake rollout boundary.
  start_release() {
    ( : >&9 ) 2>/dev/null || fail 'deployment lost the lock descriptor before rollout'
    [[ "$1 $2 $3" == "$next_release 1 1" && -f "$ENV_FILE.pre-deploy" ]] &&
      current_points_to "$next_release" && touch "$fixture/deployed"
  }
  if [ "$(uname -s)" = Darwin ]; then
    # BSD sed requires an explicit empty backup suffix for GNU sed's bare -i.
    sed() {
      if [ "$1" = -i ]; then
        shift
        /usr/bin/sed -i '' "$@"
      else
        /usr/bin/sed "$@"
      fi
    }
  fi
  (umask 0002; FLUXKIT_DEPLOY_SKIP_PULL=1 deploy_release)
  [[ -f "$fixture/backup-ran" && -f "$fixture/deployed" && ! -e "$ENV_FILE.pre-deploy" ]] ||
    fail 'deployment did not complete backup and rollout'
  [[ "$(stat -c %a "$next_release/.source-sha")" == 644 &&
    "$(stat -c %a "$next_release")" == 755 && "$(stat -c %a "$next_release/infra")" == 755 ]] ||
    fail 'deploy did not publish a 0644 marker and 0755 directories'
  echo 'ok   deploy and recovery retain the lock during rollout, backup gets no lock, and umask 0002 preserves published modes'

  git -C "$origin" checkout -q main
  printf 'infra/docker-compose.prod.yml export-ignore\ninfra/executable export-subst\n' > "$origin/.gitattributes"
  # shellcheck disable=SC2016 # This must stay the literal blob, including Git's archive substitution syntax.
  printf '%s\n' '$Format:%H$' > "$origin/infra/executable"
  chmod 755 "$origin/infra/executable"
  git -C "$origin" add .gitattributes infra/executable
  git -C "$origin" commit -qm 'archive attributes'
  raw_sha=$(git -C "$origin" rev-parse HEAD)
  fetch_branch
  verify_release "$raw_sha"
  staging=$(mktemp -d "$fixture/releases/.incoming-XXXXXX")
  stage_release "$raw_sha" "$staging"
  cmp "$origin/infra/docker-compose.prod.yml" "$staging/infra/docker-compose.prod.yml"
  cmp "$origin/infra/executable" "$staging/infra/executable"
  [[ -x "$staging/infra/executable" && "$(cat "$staging/.source-sha")" == "$raw_sha" ]]

  release_dir="$fixture/releases/${raw_sha:0:7}"
  mv -- "$staging" "$release_dir"
  stage=$(mktemp -d "$fixture/releases/.incoming-XXXXXX")
  stage_release "$raw_sha" "$stage"
  release_matches_stage "$stage" "$release_dir"
  chmod 644 "$release_dir/infra/executable"
  expect_failure 'release file differs' release_matches_stage "$stage" "$release_dir"
  chmod 755 "$release_dir/infra/executable"
  printf 'modified compose\n' >> "$release_dir/infra/docker-compose.prod.yml"
  expect_failure 'release file differs' release_matches_stage "$stage" "$release_dir"
  cp "$stage/infra/docker-compose.prod.yml" "$release_dir/infra/docker-compose.prod.yml"
  printf '\n' >> "$release_dir/.source-sha"
  expect_failure 'release file differs' release_matches_stage "$stage" "$release_dir"

  git -C "$origin" update-index --add --cacheinfo "160000,$sha,infra/submodule"
  git -C "$origin" commit -qm 'tree with a submodule'
  submodule_sha=$(git -C "$origin" rev-parse HEAD)
  ln -s docker-compose.prod.yml "$origin/infra/link"
  git -C "$origin" add infra/link
  git -C "$origin" commit -qm 'tree with a symlink'
  symlink_sha=$(git -C "$origin" rev-parse HEAD)
  fetch_branch
  expect_failure 'invalid release tree entry: 160000' stage_release "$submodule_sha" "$(mktemp -d "$fixture/releases/.incoming-XXXXXX")"
  # link sorts before submodule, so this exercises the symlink mode check independently.
  expect_failure 'invalid release tree entry: 120000' stage_release "$symlink_sha" "$(mktemp -d "$fixture/releases/.incoming-XXXXXX")"

  # Feed a corrupted ls-tree entry through the same NUL-delimited parser.
  (
    # shellcheck disable=SC2329 # The stage helper calls this fake Git boundary.
    source_git() { printf '100644 blob %s\t%s\0' "$sha" "$invalid_path"; }
    for invalid_path in 'infra/../outside' '/infra/a' $'infra/new\nline'; do
      expect_failure 'invalid release tree' stage_release "$sha" "$(mktemp -d "$fixture/releases/.incoming-XXXXXX")"
    done
    [[ ! -e "$fixture/releases/outside" ]]
  )

  collision_commit() {
    printf 'tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904\nauthor Deploy Spec <deploy-spec@example.invalid> 1700000000 +0000\ncommitter Deploy Spec <deploy-spec@example.invalid> 1700000000 +0000\n\nCollision %s\n' "$1" |
      git -C "$SOURCE" hash-object -w -t commit --stdin
  }
  first=$(collision_commit 1079)
  second=$(collision_commit 6018)
  [[ "$first" != "$second" && "${first:0:7}" == "${second:0:7}" ]]
  git -C "$SOURCE" update-ref refs/remotes/origin/collision "$first"
  BRANCH=collision
  commit_is_on_branch "$first"
  if resolve_legacy_sha "${first:0:7}" >/dev/null 2>&1; then fail 'resolved an ambiguous legacy SHA'; fi
)
echo 'ok   verifies commit and legacy ancestry, rejects short SHA collisions, compares release files and stages raw Git blobs'

(
  fixture=$(mktemp -d)
  trap 'rm -rf "$fixture"' EXIT
  config="$fixture/deploy.conf"
  read_deploy_config "$config"
  # shellcheck disable=SC2016 # Shell syntax in a config value must remain literal.
  printf '# Overrides\n\nFLUXKIT_DEPLOY_BRANCH=shop/main\nFLUXKIT_DEPLOY_SOURCE=/source path/repo.git\nFLUXKIT_DEPLOY_BACKUP=/tools/$(exit 74)\nFLUXKIT_ENV_FILE=/env/production\nFLUXKIT_MEILI_ENV_FILE=/env/meili' > "$config"
  chmod 644 "$config"
  read_deploy_config "$config"
  # shellcheck disable=SC2016,SC2031 # Literal value and assignments made by the parser in this subshell.
  [[ "$BRANCH" == shop/main && "$SOURCE" == '/source path/repo.git' && "$BACKUP_COMMAND" == '/tools/$(exit 74)' &&
    "$ENV_FILE" == /env/production && "$MEILI_ENV_FILE" == /env/meili ]]
  printf '\nFLUXKIT_DEPLOY_SKIP_PULL=1\n' >> "$config"
  expect_failure 'unsupported deploy configuration key' read_deploy_config "$config"
  chmod g+w "$config"
  expect_failure 'without group/world write access' read_deploy_config "$config"
)
echo 'ok   deploy configuration accepts literal allowlisted values and rejects unknown keys and unsafe permissions'

(
  fixture=$(mktemp -d)
  trap 'rm -rf "$fixture"' EXIT
  lib="$fixture/fluxkit-deploy-lib.sh"
  printf 'exit 42\n' > "$lib"
  chmod g+w "$fixture"
  expect_failure 'deploy script directory must be root-owned without group/world write access' load_deploy_lib "$fixture"
  chmod g-w "$fixture"
  chmod o+w "$lib"
  expect_failure 'deploy library must be a root-owned regular file' load_deploy_lib "$fixture"
  chmod o-w "$lib"
  mv "$lib" "$fixture/real-lib"
  ln -s real-lib "$lib"
  expect_failure 'deploy library must be a root-owned regular file' load_deploy_lib "$fixture"
)
echo 'ok   library trust checks reject a writable directory, a writable file and a symlink before sourcing'

(
  fixture=$(mktemp -d)
  trap 'rm -rf "$fixture"' EXIT
  cp "$SCRIPT_DIR/fluxkit-deploy" "$fixture/fluxkit-deploy"
  cat >> "$fixture/fluxkit-deploy" <<'SH'
main() {
  [[ "$HOME" == /root && "$LC_ALL" == C && "$PATH" == /usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin &&
    -z "${FLUXKIT_DEPLOY_SOURCE+x}${GIT_DIR+x}${BASH_ENV+x}${_fluxkit_deploy_worker+x}" ]] || exit 2
  printf 'clean forced environment\n'
  exit 1
}
SH
  printf 'exit 99\n' > "$fixture/startup"
  SSH_ORIGINAL_COMMAND='restage-current 0123456789abcdef0123456789abcdef01234567' \
    FLUXKIT_DEPLOY_SOURCE=untrusted GIT_DIR=untrusted BASH_ENV="$fixture/startup" _fluxkit_deploy_worker=1 \
    expect_failure 'clean forced environment' "$fixture/fluxkit-deploy"
  export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=untrusted
  configure_deploy
  [[ -z "${GIT_CONFIG_COUNT+x}${GIT_CONFIG_KEY_0+x}${GIT_CONFIG_VALUE_0+x}" ]]
)
echo 'ok   SSH clears inherited settings and manual deployments clear Git configuration variables'

log() { :; }
fail() { echo "FAIL: $*" >&2; exit 1; }
export WAIT_SECONDS=1 MIGRATE_WAIT_SECONDS=600

(
  LOG_DIR=$(mktemp -d)
  trap 'rm -rf "$LOG_DIR"' EXIT
  for sequence in $(seq 1 21); do
    tag=123abcd
    if [ "$sequence" -gt 10 ]; then tag=0123456789abcdef0123456789abcdef01234567; fi
    printf -v log_file '%s/fluxkit-deploy-20261127T1200%02d000000000Z-%s-AbC123.log' "$LOG_DIR" "$sequence" "$tag"
    touch "$log_file" "$log_file.summary" "$log_file.status"
  done
  deploy_log=$log_file
  oldest="$LOG_DIR/fluxkit-deploy-20261127T120001000000000Z-123abcd-AbC123.log"
  unrelated="$LOG_DIR/fluxkit-deploy-operator-notes.log"
  touch "$unrelated"
  prune_deploy_logs "$deploy_log"
  [[ ! -e "$oldest" && ! -e "$oldest.summary" && ! -e "$oldest.status" ]] || fail 'oldest deploy log or sidecar was kept'
  set -- "$LOG_DIR"/*.log
  [[ $# == 21 && -f "$deploy_log" && -f "$unrelated" ]] || fail 'log retention did not keep 20 deploy logs and the unrelated log'
)
echo 'ok   log retention keeps 20 deploy logs and leaves unrelated files alone'

(
  # shellcheck disable=SC2329 # The sourced backup helper calls this logger indirectly.
  log() { echo "$*"; }
  fixture=$(mktemp -d)
  BACKUP_COMMAND="$fixture/backup"
  backup_enabled=''
  trap 'rm -f "$BACKUP_COMMAND"; rmdir "$fixture"' EXIT
  unset FLUXKIT_DEPLOY_ALLOW_NO_BACKUP

  if message=$(check_backup_command 2>&1); then fail 'missing backup command was allowed'; fi
  [[ "$message" == *"$BACKUP_COMMAND"*FLUXKIT_DEPLOY_ALLOW_NO_BACKUP=1* ]] || fail "unexpected backup refusal: $message"

  export FLUXKIT_DEPLOY_ALLOW_NO_BACKUP=1
  message=$(check_backup_command 2>&1 && [[ "$backup_enabled" == false ]]) || fail 'backup opt-out did not allow deployment'
  [[ "$message" == *WARNING*"$BACKUP_COMMAND"* ]] || fail "missing backup opt-out warning: $message"

  export FLUXKIT_DEPLOY_ALLOW_NO_BACKUP=true
  if (check_backup_command) 2>/dev/null; then fail 'backup opt-out accepted a value other than 1'; fi

  unset FLUXKIT_DEPLOY_ALLOW_NO_BACKUP
  if (BACKUP_COMMAND=backup check_backup_command) 2>/dev/null; then fail 'relative backup command was allowed'; fi
  printf '#!/bin/sh\nexit 0\n' > "$BACKUP_COMMAND"
  if (check_backup_command) 2>/dev/null; then fail 'non-executable backup command was allowed'; fi
  chmod +x "$BACKUP_COMMAND"
  check_backup_command
  [[ "$backup_enabled" == true ]] || fail 'executable backup command will not run'
)
echo 'ok   deploy requires an executable backup command unless the opt-out is exactly 1'

# shellcheck disable=SC2329 # The sourced Compose helper calls these Docker/timeout boundaries indirectly.
(
  fixture=$(mktemp -d)
  trap 'rm -f "$fixture/infra/docker-compose.prod.yml" "$fixture/env" "$fixture/env.pre-deploy" "$fixture/meili"; rmdir "$fixture/infra" "$fixture"' EXIT
  exec 9> /dev/null
  mkdir "$fixture/infra"
  printf 'services: {}\n' > "$fixture/infra/docker-compose.prod.yml"
  ENV_FILE="$fixture/env"
  MEILI_ENV_FILE="$fixture/meili"
  printf 'FLUXKIT_IMAGE_TAG=1111111\n' > "$ENV_FILE"
  printf 'fixture-only\n' > "$MEILI_ENV_FILE"
  previous_digest=$(release_digest "$fixture")
  [[ "$previous_digest" =~ ^[a-f0-9]{64}$ ]] || fail 'release digest is not sha256'
  cp -p "$ENV_FILE" "$ENV_FILE.pre-deploy"
  printf 'FLUXKIT_IMAGE_TAG=2222222\n' > "$ENV_FILE"
  [[ "$(release_digest "$fixture")" != "$previous_digest" ]] || fail 'env change did not change digest'
  cp -p "$ENV_FILE.pre-deploy" "$ENV_FILE"
  cmp -s "$ENV_FILE" "$ENV_FILE.pre-deploy" || fail 'rollback env is not byte-identical'
  [[ "$(release_digest "$fixture")" == "$previous_digest" ]] || fail 'restored env changed previous release digest'
  printf '# new compose\n' >> "$fixture/infra/docker-compose.prod.yml"
  compose_digest=$(release_digest "$fixture")
  [[ "$compose_digest" != "$previous_digest" ]] || fail 'Compose change did not change digest'
  printf 'changed-fixture\n' > "$MEILI_ENV_FILE"
  expected_digest=$(release_digest "$fixture")
  [[ "$expected_digest" != "$compose_digest" ]] || fail 'Meilisearch env change did not change digest'

  docker() {
    if ( : >&9 ) 2>/dev/null; then fail 'Compose retained the deploy lock descriptor'; fi
    [[ "$FLUXKIT_RELEASE_DIGEST" == "$expected_digest" ]] || fail 'Compose did not receive release digest'
    [[ "$FLUXKIT_ENV_FILE" == "$ENV_FILE" && "$FLUXKIT_MEILI_ENV_FILE" == "$MEILI_ENV_FILE" ]] || fail 'Compose env paths differ'
    [[ "$*" == "compose --env-file $ENV_FILE -f $fixture/infra/docker-compose.prod.yml ps -q api" ]] || fail "unexpected Docker command: $*"
  }
  compose "$fixture" ps -q api
  timeout() {
    [[ "$1 $2" == '--kill-after=10s 600' ]] || fail "migration timeout arguments: $*"
    shift 2
    "$@"
  }
  COMPOSE_TIMEOUT_SECONDS=600 compose "$fixture" ps -q api
  ( : >&9 ) 2>/dev/null || fail 'Compose closed the lock descriptor in its caller'
)
echo 'ok   release inputs affect digest, restored digest matches, and Compose exports digest, bounds migration and drops the lock descriptor'

# shellcheck source=infra/deploy/fluxkit-deploy-rollout.spec.sh
source "$SCRIPT_DIR/fluxkit-deploy-rollout.spec.sh"
