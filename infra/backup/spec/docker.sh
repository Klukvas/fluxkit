#!/usr/bin/env bash
set -euo pipefail
assert_unpublished() {
  shopt -s nullglob
  local published=("$FLUXKIT_BACKUP_DIR"/db-*.dump)
  [[ "${#published[@]}" == "$EXPECTED_PUBLISHED" ]] || exit 99
}
sensitive_failure() { printf '%s\n' 'fixture sensitive diagnostic' >&2; exit "$1"; }
count_or_journal() {
  case "$(cat)" in
    'WITH full_journal'*)
      [[ "$1" == live ]] || exit 99
      case "${FAKE_JOURNAL:-matching}" in
        newer) printf '%s\n' 'full|3|3000|newer' 'prefix|2|2000|matching' ;;
        divergent) printf '%s\n' 'full|3|3000|newer' 'prefix|2|2000|different' ;;
        matching) printf '%s\n' 'full|2|2000|matching' 'prefix|2|2000|matching' ;;
      esac
      ;;
    'SELECT count('*) [[ "$1" == drill ]] && printf '%s\n' '2|2000|matching' ;;
    *'FROM public."product"'*) printf '%s\n' 'product|1' 'variant|2' ;;
    *) exit 99 ;;
  esac
}

case "$1" in
  compose)
    [[ "$2 $4" == '--env-file -f' && "$3" == "$FLUXKIT_ENV_FILE" &&
      "$5" == "$FLUXKIT_ROOT/current/infra/docker-compose.prod.yml" &&
      "$FLUXKIT_MEILI_ENV_FILE" == "$FIXTURE_DIR/meilisearch.env" ]] || exit 99
    shift 5
    case "$*" in
      'ps --status running -q api')
        # Only replica indices 2 and 3 exist; compose exec api would fail.
        if [[ "${FAKE_FAILURE:-}" != no-api ]]; then printf '%s\n' "$API_ID" "${API_ID%4}5"; fi
        exit 0 ;;
      'ps --status running -q postgres') printf '%s\n' "$LIVE_ID"; exit 0 ;;
    esac
    # shellcheck disable=SC2016 # The command must expand the password inside the container.
    [[ "$1 $2 $3 $4 $5" == 'exec -T postgres sh -ec' && "$6" == *'PGPASSWORD="$POSTGRES_PASSWORD"'* ]] || exit 99
    shift 7
    case "$*" in
      'pg_dump -Fc')
        assert_unpublished
        case "${FAKE_FAILURE:-}" in
          dump) sensitive_failure 7 ;;
          truncated) printf '%s\n' 'fixture dump truncated' ;;
          *) printf '%s\n' 'fixture dump' ;;
        esac ;;
      'pg_restore --file=/dev/null')
        assert_unpublished
        case "$(cat)" in
          'fixture dump') ;;
          'fixture dump truncated') sensitive_failure 2 ;;
          *) exit 99 ;;
        esac ;;
      'env PGOPTIONS=-c default_transaction_read_only=on psql -XAt -v ON_ERROR_STOP=1'*)
        count_or_journal live ;;
      *) exit 99 ;;
    esac ;;
  inspect)
    [[ "$2" == --format ]] || exit 99
    case "$3 $4" in
      "{{.Image}} $LIVE_ID") printf '%s\n' "$IMAGE_ID" ;;
      '{{index .Config.Labels "com.fluxkit.restore-drill"}} '"$DRILL_ID") cat "$FIXTURE_DIR/drill" ;;
      *) exit 99 ;;
    esac ;;
  run)
    [[ "${*:2:11}" == '--detach --rm --network none --memory 512m --pull never --log-driver none --label' &&
      "${13}" =~ ^com\.fluxkit\.restore-drill=[0-9a-f]{32}$ && "${14}" == --cidfile &&
      "${15}" == "$(cd -- "$FLUXKIT_BACKUP_DIR" && pwd -P)"/.restore-*/container-id && ! -e "${15}" &&
      "${*:16}" == "--env POSTGRES_PASSWORD --env POSTGRES_DB=fluxkit_restore_drill $IMAGE_ID" &&
      "${POSTGRES_PASSWORD:-}" =~ ^[0-9a-f]{48}$ && ! -e "$FIXTURE_DIR/drill" ]] || exit 99
    label=${13#*=}
    printf '%s\n' "$label" >>"$FIXTURE_DIR/drill-labels"
    printf '%s\n' "$label" >"$FIXTURE_DIR/drill"
    printf '%s' "$DRILL_ID" >"${15}" ;;
  stop)
    [[ "$2" == "$DRILL_ID" ]] || exit 99
    rm -- "$FIXTURE_DIR/drill"
    touch "$FIXTURE_DIR/stopped" ;;
  exec)
    if [[ "$3" == "$API_ID" ]]; then
      [[ "$2 $4 $5 $6 $7" == '-i bash -euo pipefail -c' ]] || exit 99
      assert_unpublished
      MEDIA_DIR="$FIXTURE_DIR/media" exec bash -euo pipefail -c "$8"
    fi
    [[ "$2 $4 $5" == '-i sh -ec' && "$3" == "$DRILL_ID" &&
      -f "$FIXTURE_DIR/drill" && "$6" == *'PGHOST=127.0.0.1'* ]] || exit 99
    shift 7
    case "$*" in
      pg_isready) ;;
      'pg_restore --exit-on-error --no-owner --no-privileges --dbname=fluxkit_restore_drill')
        [[ "$(cat)" == 'fixture dump' ]] || exit 99
        if [[ "${FAKE_FAILURE:-}" == foreign-container ]]; then
          printf '%s\n' 'different label' >"$FIXTURE_DIR/drill"
          sensitive_failure 8
        fi
        if [[ "${FAKE_FAILURE:-}" == restore ]]; then sensitive_failure 8; fi ;;
      'psql -XAt -v ON_ERROR_STOP=1') count_or_journal drill ;;
      *) exit 99 ;;
    esac ;;
  *) exit 99 ;;
esac
