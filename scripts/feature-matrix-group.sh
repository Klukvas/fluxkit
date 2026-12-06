#!/usr/bin/env bash
# Run a CI matrix group sequentially: core, providers-email, providers-payment-shipping, deleted, providers-deleted.
# The groups below cover every single mode exactly once; destructive modes must run alone.
# Refuse pre-existing var/media; before each mode: check the API port, recreate the _test database, flush Redis,
# clear Meilisearch indexes/matrix keys and remove var/media and the API log, matching a fresh container.
# Run each mode in its own process group; wait for every member to exit (SIGKILL after 30 seconds) before continuing.
# Run every mode even after failures (abort on incomplete cleanup), check non-destructive modes leave git status unchanged,
# then summarize and fail. Exit 125 is reserved for unsafe process cleanup and aborts the group.
# bash scripts/feature-matrix.sh <mode> still runs one mode exactly as before (no reset, any environment).
set -euo pipefail

groups=(
  'core:on off search-off search-on payment-cod-on payment-cod-off payment-cod-ineligible payment-cod-manual'
  'providers-email:providers-email-none providers-email-fake providers-email-resend providers-email-brevo providers-email-failover providers-email-failover-exhausted providers-email-failover-pinned providers-email-suppression'
  'providers-payment-shipping:providers-on providers-off providers-nova-post providers-payment-none providers-payment-fake providers-payment-monobank providers-payment-liqpay providers-payment-wayforpay'
  'deleted:deleted'
  'providers-deleted:providers-deleted'
)
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Check coverage before guards or service access, so adding a single mode cannot silently lose CI coverage.
# shellcheck disable=SC2016 # JavaScript template literals, not shell expansion.
node --input-type=module -e '
import { readFileSync } from "node:fs";
const fail = (message) => { console.error(`Feature matrix coverage: ${message}`); process.exit(1); };
const usage = readFileSync(process.argv[1], "utf8").split("\n")[2];
const match = usage?.match(/^# Usage: scripts\/feature-matrix\.sh (\S+)$/);
if (!match) fail("expected the pure mode list on line 3 of feature-matrix.sh");
const modes = match[1].split("|");
const assigned = new Map();
for (const entry of process.argv.slice(2)) {
  const [group, list] = entry.split(":");
  const members = list.split(" ");
  for (const mode of members) {
    if (!modes.includes(mode)) fail(`stray mode ${mode} in group ${group}`);
    if (assigned.has(mode)) fail(`mode ${mode} is in both ${assigned.get(mode)} and ${group}`);
    if (["deleted", "providers-deleted"].includes(mode) && members.length !== 1) {
      fail(`destructive mode ${mode} must be alone in group ${group}`);
    }
    assigned.set(mode, group);
  }
}
for (const mode of modes) if (!assigned.has(mode)) fail(`missing mode ${mode}`);
if (new Set(modes).size !== modes.length) fail("duplicate mode in the Usage list");
console.log(`Feature matrix coverage: ${modes.length} modes in ${process.argv.length - 2} groups OK`);
' "$script_dir/feature-matrix.sh" "${groups[@]}"

[ "${CI:-}" = "true" ] || {
  echo 'Refusing service resets outside CI: point DATABASE_URL/REDIS_URL/MEILI_URL at throwaway services and set CI=true.' >&2
  exit 1
}
group="${1:?usage: scripts/feature-matrix-group.sh <group>}"
modes=()
for entry in "${groups[@]}"; do
  if [ "${entry%%:*}" = "$group" ]; then read -r -a modes <<< "${entry#*:}"; fi
done
[ "${#modes[@]}" -gt 0 ] || { echo "Unknown feature matrix group: $group" >&2; exit 2; }
: "${DATABASE_URL:?DATABASE_URL must be set}" "${REDIS_URL:?REDIS_URL must be set}"
node --input-type=module -e '
const url = URL.canParse(process.env.DATABASE_URL) ? new URL(process.env.DATABASE_URL) : null;
if (!url || !["postgres:", "postgresql:"].includes(url.protocol)
  || !/^\/[a-z0-9_]+_test$/.test(url.pathname) || url.pathname.length > 64 || url.searchParams.has("database")) {
  console.error("Refusing reset: DATABASE_URL must name a database matching ^[a-z0-9_]+_test$ (max 63 bytes, no database query override).");
  process.exit(1);
}
'
cd "$script_dir/.."
[ ! -e var/media ] && [ ! -L var/media ] || {
  echo 'Refusing service resets: var/media already exists and may contain developer uploads; use a fresh checkout.' >&2
  exit 1
}

wait_for_mode_exit() {
  local pid="$1" deadline=$((SECONDS + 30))
  while kill -0 -- -"$pid" 2>/dev/null && [ "$SECONDS" -lt "$deadline" ]; do sleep 1; done
  if kill -0 -- -"$pid" 2>/dev/null; then
    echo "Mode $mode: process group $pid still has members after 30 seconds; sending SIGKILL." >&2
    # The group may exit between the probe and kill; the check below must still confirm it is gone.
    kill -KILL -- -"$pid" 2>/dev/null || true
    deadline=$((SECONDS + 5))
    while kill -0 -- -"$pid" 2>/dev/null && [ "$SECONDS" -lt "$deadline" ]; do sleep 1; done
    if kill -0 -- -"$pid" 2>/dev/null; then
      echo "Mode $mode: process group $pid remains after SIGKILL; refusing to reset services." >&2
      return 1
    fi
  fi
}

wait_for_api() {
  local deadline=$((SECONDS + 30)) status
  # Only connection refusal proves the listener is gone; HTTP errors and timeouts may still be the old API.
  while [ "$SECONDS" -lt "$deadline" ]; do
    status=0
    curl -s --noproxy '*' --max-time 1 -o /dev/null "http://127.0.0.1:${MATRIX_PORT:-3999}/health" || status=$?
    if [ "$status" -eq 7 ]; then return 0; fi
    sleep 1
  done
  echo "Mode $mode: previous API still answers /health or has not closed after 30 seconds; refusing to reset services." >&2
  return 1
}

reset_state() {
  # Resolve the same pg/ioredis versions as the API; no build or schema migration before the mode starts.
  # shellcheck disable=SC2016 # JavaScript template literals, not shell expansion.
  pnpm --silent --filter @fluxkit/api exec node --input-type=module -e '
import pg from "pg";
import { Redis } from "ioredis";
let stage = "Postgres";
const fail = (message) => { throw Object.assign(new Error(message), { safeMessage: message }); };
try {
  const url = new URL(process.env.DATABASE_URL);
  const name = url.pathname.slice(1);
  url.pathname = "/postgres";
  const client = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 10000 });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await client.query(`CREATE DATABASE "${name}"`);
  } finally { await client.end(); }
  stage = "Redis";
  const redis = new Redis(process.env.REDIS_URL, {
    lazyConnect: true, connectTimeout: 10000, commandTimeout: 10000, maxRetriesPerRequest: 0, retryStrategy: () => null,
  });
  redis.on("error", (error) => console.error(`Redis connection error: ${error.code ?? error.name}`));
  try { await redis.connect(); await redis.flushdb(); } finally { redis.disconnect(); }
  stage = "Meilisearch";
  const { MEILI_URL, MEILI_MASTER_KEY } = process.env;
  if (MEILI_URL && MEILI_MASTER_KEY) {
    async function request(method, path) {
      const response = await fetch(`${MEILI_URL.replace(/\/$/, "")}${path}`, {
        method, headers: { Authorization: `Bearer ${MEILI_MASTER_KEY}` }, signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) fail(`Meilisearch ${method} ${path}: HTTP ${response.status}`);
      return response.status === 204 ? null : response.json();
    }
    async function idle() {
      const deadline = Date.now() + 60000;
      while ((await request("GET", "/tasks?statuses=enqueued,processing&limit=1")).results.length) {
        if (Date.now() >= deadline) fail("Meilisearch tasks did not drain within 60 seconds");
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    async function listAll(path) {
      const items = [];
      let page;
      do {
        page = await request("GET", `${path}?limit=1000&offset=${items.length}`);
        items.push(...page.results);
      } while (items.length < page.total);
      return items;
    }
    // A previous failed mode may have left index creation/swap tasks queued; drain those before listing indexes.
    await idle();
    for (const index of await listAll("/indexes")) await request("DELETE", `/indexes/${encodeURIComponent(index.uid)}`);
    for (const key of await listAll("/keys")) {
      if (key.description === "feature matrix") await request("DELETE", `/keys/${encodeURIComponent(key.uid)}`);
    }
    await idle();
    if ((await request("GET", "/indexes?limit=1")).results.length) fail("Meilisearch indexes remain after reset");
  }
} catch (error) {
  // Connection errors can contain credentials. Keep the failing service and error code visible, never its URL.
  console.error(`${stage} reset failed: ${error.safeMessage ?? error.code ?? error.cause?.code ?? error.name}`);
  process.exit(1);
}
'
  rm -rf -- var/media
  rm -f /tmp/fluxkit-matrix-api.log
  if [ -n "${MEILI_URL:-}" ] && [ -n "${MEILI_MASTER_KEY:-}" ]; then
    echo 'Reset: Postgres recreated; Redis FLUSHDB; Meilisearch indexes/matrix keys cleared; var/media and API log removed.'
  else
    echo 'Reset: Postgres recreated; Redis FLUSHDB; Meilisearch skipped (not configured); var/media and API log removed.'
  fi
}

# A subshell keeps errexit active during preparation even though the outer loop collects failures.
run_mode() (
  set -e
  wait_for_api
  reset_state
  before=''
  if [ "$mode" != deleted ] && [ "$mode" != providers-deleted ]; then before="$(git status --porcelain)"; fi
  echo "::group::feature-matrix $mode"
  code=0
  # Monitor mode only for the spawn: the non-interactive child keeps its background API in this group.
  set -m
  bash scripts/feature-matrix.sh "$mode" &
  pid=$!
  set +m
  wait "$pid" || code=$?
  if ! wait_for_mode_exit "$pid"; then
    echo '::endgroup::'
    exit 125
  fi
  echo '::endgroup::'
  if [ "$mode" != deleted ] && [ "$mode" != providers-deleted ]; then
    after="$(git status --porcelain)"
    if [ "$after" != "$before" ]; then
      echo "Mode $mode: mode changed the working tree" >&2
      if [ "$code" -eq 0 ]; then code=1; fi
    fi
  fi
  exit "$code"
)

failed=0
summary_rows=()
for mode in "${modes[@]}"; do
  started=$SECONDS
  set +e
  run_mode
  code=$?
  set -e
  elapsed=$((SECONDS - started))
  result=OK
  if [ "$code" -ne 0 ]; then
    result=FAILED
    failed=1
    echo "::error title=Feature matrix $mode::mode $mode failed (exit $code)"
  fi
  summary_rows+=("| $mode | $result | $elapsed |")
  if [ "$code" -eq 125 ]; then
    echo 'Aborting group: process cleanup was not confirmed; no further service resets are safe.' >&2
    break
  fi
done

summary() {
  printf '\n| Mode | Result | Seconds |\n| --- | --- | ---: |\n'
  printf '%s\n' "${summary_rows[@]}"
}
summary
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then summary >> "$GITHUB_STEP_SUMMARY"; fi
exit "$failed"
