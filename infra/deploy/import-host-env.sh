#!/usr/bin/env bash
# Run on the operator's machine. The remote shell needs read access to the live file.
set +x
set -euo pipefail
dir=$(cd -- "$(dirname -- "$0")" && pwd)
# shellcheck source=infra/deploy/fluxkit-deploy-lib.sh
source "$dir/fluxkit-deploy-lib.sh"
fail() { printf '%s\n' "$1" >&2; exit 1; }

host='' identity='' port=22 user=root environment=production repo='' apply=false
env_path=/etc/fluxkit/production.env
while (( $# )); do
  case $1 in
    --apply) apply=true; shift; continue ;;
    --host|--identity|--port|--user|--env|--repo|--env-file)
      [[ $# -ge 2 && -n "$2" ]] || fail "missing argument for $1" ;;
    *) fail 'unknown option' ;;
  esac
  case $1 in
    --host) host=$2 ;; --identity) identity=$2 ;; --port) port=$2 ;; --user) user=$2 ;;
    --env) environment=$2 ;; --repo) repo=$2 ;; --env-file) env_path=$2 ;;
  esac
  shift 2
done
[[ -n "$host" && -n "$identity" ]] || fail 'supply --host and --identity'
[[ "$env_path" == /* && "$env_path" != *[[:cntrl:]]* ]] || fail 'expected an absolute env file path'
[[ "$port" =~ ^[0-9]+$ && "$user" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_-]*$ ]] || fail 'invalid SSH port or user'
if [[ -z "$repo" ]]; then repo=$(gh repo view --json nameWithOwner --jq .nameWithOwner); fi
manifest=$(runtime_manifest "$dir/runtime-env.list")
ssh_args=(-T -i "$identity" -p "$port" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -- "$user@$host")

# Send code, never env bytes, to a clean noninteractive remote bash. Inventory prints only names and flags.
remote_scan() {
  local file=$1 want=$2 line name value selected='' seen=' ' number=0
  runtime_no_nul "$file" || fail 'unreadable env file or invalid NUL byte'
  while IFS= read -r line || [[ -n "$line" ]]; do
    number=$((number + 1))
    case "$line" in ''|'#'*) continue ;; esac
    [[ "$line" =~ ^([A-Z][A-Z0-9_]*)= ]] || fail "invalid assignment at line $number"
    name=${BASH_REMATCH[1]} value=${line#*=}
    [[ "$seen" != *" $name "* ]] || fail "duplicate $name"
    seen+="$name "
    runtime_value_ok "$value" || fail "invalid value for $name"
    if [[ -z "$want" ]]; then
      if [[ -n "$value" ]]; then printf '%s set\n' "$name"; else printf '%s blank\n' "$name"; fi
    elif [[ "$want" == "$name" ]]; then
      selected=$value
    fi
  done < "$file"
  if [[ -n "$want" ]]; then
    [[ "$seen" == *" $want "* ]] || fail "missing $want"
    printf '%s' "$selected"
  fi
}

remote() {
  local quoted_path
  # SSH joins command arguments into shell text. POSIX single quoting also works with a non-Bash login shell.
  quoted_path=${env_path//\'/\'\\\'\'}
  # shellcheck disable=SC2029 # POSIX-quoted path and validated manifest name in remote shell text.
  {
    printf 'set +x\nset -euo pipefail\n'
    declare -f fail runtime_value_ok runtime_no_nul remote_scan
    printf 'remote_scan "$@"\n'
  } | ssh "${ssh_args[@]}" "bash -p -s -- '$quoted_path' '$1'"
}

inventory=$(remote '')
blanks='' names=' '
while read -r name state; do
  [[ -n "$name" ]] || continue
  [[ "$name" =~ ^[A-Z][A-Z0-9_]*$ && ( "$state" == set || "$state" == blank ) ]] || fail 'invalid host inventory'
  names+="$name "
  [[ $'\n'$manifest$'\n' == *$'\n'"$name "* ]] || fail "unknown runtime name $name"
done <<< "$inventory"

# Environment settings inherit repository values. Check both namespaces before any write.
repo_variables=$(gh api --paginate "repos/$repo/actions/variables" --jq '.variables[].name')
repo_secrets=$(gh api --paginate "repos/$repo/actions/secrets" --jq '.secrets[].name')
# The image build reads the repository variable STOREFRONT_IMAGE_HOSTS; a same-named secret is still refused.
while IFS= read -r name; do
  [[ -n "$name" && "$name" != STOREFRONT_IMAGE_HOSTS ]] || continue
  if [[ $'\n'$manifest$'\n' == *$'\n'"$name "* ]]; then
    fail "repository-level runtime variable $name"
  fi
done <<< "$repo_variables"
while IFS= read -r name; do
  [[ -n "$name" ]] || continue
  if [[ $'\n'$manifest$'\n' == *$'\n'"$name "* ]]; then
    fail "repository-level runtime secret $name"
  fi
done <<< "$repo_secrets"

# Fetch only the public build settings for the hash comparisons.
derived=$(gh api --paginate "repos/$repo/actions/variables" --jq \
  '.variables[] | select(.name == "DOCKERHUB_USERNAME" or .name == "STOREFRONT_IMAGE_HOSTS") | [.name,.value] | @tsv')
while read -r name kind required; do
  state=absent
  if [[ $'\n'$inventory$'\n' == *$'\n'"$name set"$'\n'* ]]; then state='set'
  elif [[ "$names" == *" $name "* ]]; then state=blank
  fi
  [[ "$required" != required || "$state" == set ]] || fail "missing required runtime name $name"
  if [[ "$kind" == derived || "$name" == FLUXKIT_IMAGE_PREFIX ]]; then
    source_name=$name
    [[ "$name" != FLUXKIT_IMAGE_PREFIX ]] || source_name=DOCKERHUB_USERNAME
    expected=''
    while IFS=$'\t' read -r key value; do
      [[ "$key" != "$source_name" ]] || expected=$value
    done < <(printf '%s\n' "$derived")
    if [[ "$name" == FLUXKIT_IMAGE_PREFIX && -n "$expected" ]]; then expected+=/fluxkit; fi
    actual_hash=$(printf '' | runtime_hash)
    if [[ "$state" == set ]]; then actual_hash=$(remote "$name" | runtime_hash); fi
    [[ "$(printf '%s' "$expected" | runtime_hash)" == "$actual_hash" ]] || fail "$name differs"
  fi
  if [[ "$kind" == host ]]; then label='skip (host)'
  elif [[ "$kind" == derived ]]; then label='check (derived)'
  elif [[ "$state" == absent ]]; then continue
  elif [[ "$state" == blank ]]; then label=blank
  else label=$kind
  fi
  if [[ "$state" == blank && "$kind" != host ]]; then blanks+=${blanks:+,}$name; fi
  printf '%s -> %s\n' "$name" "$label"
done <<< "$manifest"

[[ "$apply" == true ]] || exit 0
while read -r name kind _; do
  case $kind in secret|variable) ;; *) continue ;; esac
  [[ $'\n'$inventory$'\n' == *$'\n'"$name set"$'\n'* ]] || continue
  # Signal successful SSH completion locally before allowing gh to consume even one byte. A broken SSH connection
  # must not turn a partial (or empty) transfer into a successful overwrite.
  { remote "$name" && printf '\0'; } | (
    IFS= read -r -d '' value && [[ -n "$value" ]] || fail "incomplete transfer for $name"
    printf '%s' "$value" | gh "$kind" set "$name" --env "$environment" --repo "$repo" >/dev/null 2>&1 ||
      fail "could not set $name"
  )
done <<< "$manifest"
if [[ -n "$blanks" ]]; then
  printf '%s' "$blanks" | gh variable set DEPLOY_ENV_BLANK --env "$environment" --repo "$repo" >/dev/null 2>&1 ||
    fail 'could not set DEPLOY_ENV_BLANK'
else
  # GitHub represents the empty list by an absent variable. Only delete if it exists.
  existing=$(gh variable list --env "$environment" --repo "$repo" --json name --jq '.[] | select(.name == "DEPLOY_ENV_BLANK").name')
  if [[ -n "$existing" ]]; then gh variable delete DEPLOY_ENV_BLANK --env "$environment" --repo "$repo" >/dev/null; fi
fi
