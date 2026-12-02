#!/usr/bin/env bash
set +x
set -euo pipefail
dir=$(cd -- "$(dirname -- "$0")" && pwd)
# shellcheck source=infra/deploy/fluxkit-deploy-lib.sh
source "$dir/fluxkit-deploy-lib.sh"
fail() { printf '%s\n' "$1" >&2; exit 1; }

manifest=$(runtime_manifest "$dir/runtime-env.list")
blanks=' '
rest=${DEPLOY_ENV_BLANK:-}
while [[ -n "$rest" ]]; do
  name=${rest%%,*}
  name=${name#"${name%%[![:space:]]*}"}
  name=${name%"${name##*[![:space:]]}"}
  [[ "$name" =~ ^[A-Z][A-Z0-9_]*$ ]] || fail 'invalid name in DEPLOY_ENV_BLANK'
  case $'\n'$manifest$'\n' in
    *$'\n'"$name host "*) fail "cannot blank $name" ;;
    *$'\n'"$name "*) ;;
    *) fail "unknown blank name $name" ;;
  esac
  [[ "$blanks" != *" $name "* ]] || fail "duplicate blank name $name"
  blanks+="$name "
  [[ "$rest" == *,* ]] || break
  rest=${rest#*,}
  [[ -n "$rest" ]] || fail 'empty name in DEPLOY_ENV_BLANK'
done

records='' count=0
while read -r name kind required; do
  [[ "$kind" != host ]] || continue
  value=${!name:-}
  if [[ "$blanks" == *" $name "* ]]; then
    [[ "$required" != required ]] || fail "cannot blank $name"
    [[ -z "$value" ]] || fail "$name is both set and blank"
  elif [[ -z "$value" ]]; then
    [[ "$required" != required ]] || fail "missing required runtime name $name"
    continue
  fi
  runtime_value_ok "$value" || fail "invalid runtime value for $name"
  records+="$name=$value"$'\n'
  count=$((count + 1))
done <<< "$manifest"
digest=$(printf '%s' "$records" | runtime_hash)
body="$(runtime_header)"$'\n'"# rendered sha256=$digest"$'\n'"$records"
digest=$(printf '%s' "$body" | runtime_hash)
payload="$body# end lines=$count sha256=$digest"$'\n'
[[ $(printf '%s' "$payload" | wc -c) -le 65536 ]] || fail 'runtime payload exceeds 64 KiB'
printf '%s' "$payload"
