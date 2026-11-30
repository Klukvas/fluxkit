#!/usr/bin/env bash
set -euo pipefail
[[ "$RESTIC_REPOSITORY" == fake-repository && -f "$RESTIC_PASSWORD_FILE" && "$AWS_ACCESS_KEY_ID" == fake-access-key ]]
printf '%s\n' "$*" >>"$FIXTURE_DIR/restic.log"
cd "$FIXTURE_DIR/offhost"
shopt -s nullglob
case "$1" in
  backup)
    # macOS reports a different device for /dev/fd entries but preserves the inode.
    [[ "$(stat -Lc %i /dev/fd/9)" == "$(stat -Lc %i "$FLUXKIT_BACKUP_DIR/.offhost.lock")" &&
      ! /dev/fd/9 -ef "$FLUXKIT_BACKUP_DIR/.backup.lock" ]] || exit 99
    [[ "$2 $3 $4" == '--host fixture-shop --tag' && "$5" == fluxkit-backup-pending-* &&
      "$6" == --files-from-raw && $# == 7 ]] || exit 99
    if [[ "${FAKE_FAILURE:-}" == restic-timeout ]]; then exec sleep 30; fi
    id=$(printf '%s' "$5" | sha256sum)
    id=${id%% *}
    mkdir "$id"
    printf '%s\n' "$5" >"$id/tag"
    printf '%s\n' "$3" >"$id/host"
    date -u +%Y-%m-%dT%H:%M:%SZ >"$id/time"
    printf '%s\n' "$5" >"$id/order"
    : >"$FIXTURE_DIR/uploaded-paths"
    if [[ "${FAKE_FAILURE:-}" == restic-skipped ]]; then
      old=19990101T000000000000000Z
      rm -- "$FLUXKIT_BACKUP_DIR"/{"SHA256SUMS-$old","db-$old.dump","media-$old.tar.gz"}
    fi
    while IFS= read -r -d '' file; do
      if [[ "${FAKE_FAILURE:-}" == restic-skipped && ! -f "$file" ]]; then continue; fi
      printf '%s\n' "${file##*/}" >>"$FIXTURE_DIR/uploaded-paths"
      cp -- "$file" "$id/"
    done <"$7"
    if [[ "${FAKE_FAILURE:-}" == restic-partial ]]; then
      rm -- "$id"/db-*.dump
      date -u -d '3 hours ago' +%Y-%m-%dT%H:%M:%SZ >"$id/time"
      printf '%s\n' 'fixture sensitive diagnostic' >&2
      exit 3
    fi ;;
  snapshots)
    [[ "$2 $3 $4" == '--json --host fixture-shop' ]] || exit 99
    if [[ $# -gt 4 ]]; then [[ "$5" == --tag && "$6" == fluxkit-backup-pending-* ]] || exit 99; fi
    {
      for path in */tag; do
        id=${path%/tag}
        [[ "$(cat "$id/host")" == "$4" ]] || continue
        tag=$(cat "$path")
        [[ $# == 4 || "$tag" == "$6" ]] || continue
        jq -n --arg id "$id" --arg time "$(cat "$id/time")" --arg tag "$tag" \
          '{id: $id, time: $time, tags: [$tag]}'
      done
    } | jq -s . ;;
  tag)
    [[ "$2 $3 $4" == '--add fluxkit-backup --remove' && "$(cat "$6/tag")" == "$5" ]] || exit 99
    printf '%s\n' "$3" >"$6/tag" ;;
  forget)
    if [[ "$2" != --prune ]]; then
      [[ "$(cat "$2/tag")" == fluxkit-backup-pending-* && "$(cat "$2/host")" == fixture-shop ]] || exit 99
      if [[ "${FAKE_FORGET_FAIL:-}" == 1 ]]; then exit 4; fi
      rm -r -- "$2"
    fi ;;
  check) ;;
  restore)
    [[ "$2 $3 $4 $5 $6 $7" == 'latest --host fixture-shop --tag fluxkit-backup --target' &&
      "$8" == "$(cd -- "$FLUXKIT_BACKUP_DIR" && pwd -P)"/.restore-*/data && ! -e "${8%/data}/container-id" ]] || exit 99
    newest=''
    latest_order=''
    for path in */tag; do
      id=${path%/tag}
      [[ "$(cat "$path")" == fluxkit-backup && "$(cat "$id/host")" == "$4" ]] || continue
      order=$(cat "$id/order")
      if [[ "$order" > "$latest_order" ]]; then newest=$id latest_order=$order; fi
    done
    [[ -n "$newest" ]] || exit 1
    printf '%s' "$LIVE_ID" >"$8/container-id"
    mkdir -p "$8/original/path"
    cp -- "$newest"/{db-*.dump,media-*.tar.gz,SHA256SUMS-*} "$8/original/path/" ;;
  *) exit 99 ;;
esac
