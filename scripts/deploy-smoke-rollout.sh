#!/usr/bin/env bash
# Feature activation, API outage and host rollout checks for the running deploy-smoke stack.
# shellcheck disable=SC2153 # The smoke driver's request helper sets STATUS.

# --- an optional feature switched on in the running shop (docs/deployment.md, "Optional features"; blog plan E1) ---
request GET /uk/blog
expect_status 404 "GET /uk/blog with the blog off"
request GET "/store/blog/posts?locale=uk"
expect_status 404 "GET /store/blog/posts with the blog off"
pass "the blog is off by default: /uk/blog and /store/blog/* answer 404"

printf 'FEATURES_ENABLED=blog\n' >>"$WORK/production.env"
# Started before its migration, the API refuses to start (loud, by design). Bounded without `timeout` (not on macOS).
compose run --rm --no-deps -T api node dist/main.js >"$WORK/refusal.log" 2>&1 &
REFUSAL_PID=$!
for _ in $(seq 1 60); do
  kill -0 "$REFUSAL_PID" 2>/dev/null || break
  sleep 1
done
if kill -0 "$REFUSAL_PID" 2>/dev/null; then
  kill "$REFUSAL_PID" 2>/dev/null || true
  fail "the API kept running with the blog enabled and its migration missing"
fi
if wait "$REFUSAL_PID"; then fail "the API exited 0 with the blog enabled and its migration missing"; fi
grep -qF 'Enabled features have migrations that are not applied: "blog"' "$WORK/refusal.log" ||
  fail "the API did not name the blog's missing migration: $(cat "$WORK/refusal.log")"
pass "with FEATURES_ENABLED=blog and no migration the API refuses to start, naming the feature"

FEATURE_MIGRATE_LOG=$(compose run --rm --no-deps -T migrate 2>&1) || fail "migrate with the blog: $FEATURE_MIGRATE_LOG"
[[ "$FEATURE_MIGRATE_LOG" == *'Feature "blog": applied 1 migration'* ]] || fail "migrate did not apply the blog's migration: $FEATURE_MIGRATE_LOG"
compose up -d --no-build --no-deps --force-recreate --wait --wait-timeout 120 api >/dev/null
request GET /store/config
expect_status 200 "GET /store/config with the blog on"
jq -e '.features == ["blog"]' "$BODY" >/dev/null || fail "GET /store/config features: $(jq -c .features "$BODY")"
request GET "/store/blog/posts?locale=uk"
expect_status 200 "GET /store/blog/posts with the blog on"
pass "env file, migrate step, API restart: the blog's migration ran and its store routes answer"

# The storefront was not rebuilt or restarted: its blog pages come from the slice registry generated inside the Docker build,
# and the switch reaches it through its config cache (60 s).
BLOG_PAGE_STATUS=404
for _ in $(seq 1 18); do
  request GET /uk/blog
  BLOG_PAGE_STATUS=$STATUS
  [[ "$BLOG_PAGE_STATUS" == "200" ]] && break
  sleep 5
done
[[ "$BLOG_PAGE_STATUS" == "200" ]] || fail "GET /uk/blog stayed $BLOG_PAGE_STATUS after the blog was switched on"
grep -q 'href="/uk/blog"' "$BODY" || fail "/uk/blog has no link to the blog (header or footer)"
request GET /sitemap.xml
expect_status 200 "GET /sitemap.xml with the blog on"
grep -q "<loc>https://${DOMAIN}/uk/blog</loc>" "$BODY" || fail "/sitemap.xml does not list /uk/blog"
pass "the storefront image's generated registry has the blog: /uk/blog renders with its link, the sitemap lists it"

# --- the coupons feature on the production images: on, a discounted order, then off with its history readable ---
# (docs/deployment.md, "Optional features"; discounts plan 13, PR 3). Never enabled on a real shop before discounts PR 4.
# set_features NAMES: rewrites the one FEATURES_ENABLED line of the env file in place (same file, so its owner and mode stay).
set_features() {
  local rest
  rest=$(grep -v '^FEATURES_ENABLED=' "$WORK/production.env" || true)
  printf '%s\nFEATURES_ENABLED=%s\n' "$rest" "$1" >"$WORK/production.env"
}
COUPON_JAR="$WORK/coupon-cart.txt"
store_json() { request "$1" "$2" -b "$COUPON_JAR" -c "$COUPON_JAR" -H 'Content-Type: application/json' -H 'X-Fluxkit-CSRF: 1' "${@:3}"; }

store_json PUT /store/cart/coupon --data '{"code":"SMOKE10"}'
expect_status 404 "PUT /store/cart/coupon with coupons off"
request GET /admin/coupons -b "$JAR"
expect_status 404 "GET /admin/coupons with coupons off"
pass "coupons are off by default: the store and admin coupon routes answer 404"

set_features blog,coupons
COUPON_MIGRATE_LOG=$(compose run --rm --no-deps -T migrate 2>&1) || fail "migrate with coupons: $COUPON_MIGRATE_LOG"
[[ "$COUPON_MIGRATE_LOG" == *'Feature "coupons": applied 1 migration'* ]] ||
  fail "migrate did not apply the coupons' migration: $COUPON_MIGRATE_LOG"
compose up -d --no-build --no-deps --force-recreate --wait --wait-timeout 120 api >/dev/null
request GET /store/config
expect_status 200 "GET /store/config with coupons on"
jq -e '.features == ["blog","coupons"]' "$BODY" >/dev/null || fail "GET /store/config features: $(jq -c .features "$BODY")"

# An admin coupon through the edge (the owner has discounts.manage), activated.
request POST /admin/coupons -b "$JAR" -H 'Content-Type: application/json' -H 'X-Fluxkit-CSRF: 1' \
  --data '{"code":"SMOKE10","type":"percentage","basisPoints":1000,"scope":"order"}'
expect_status 201 "POST /admin/coupons"
COUPON_ID=$(jq -r .id "$BODY")
COUPON_REVISION=$(jq -r .revision "$BODY")
request PATCH "/admin/coupons/${COUPON_ID}" -b "$JAR" -H 'Content-Type: application/json' -H 'X-Fluxkit-CSRF: 1' \
  --data "{\"revision\":${COUPON_REVISION},\"active\":true}"
expect_status 200 "activate the coupon"
pass "migrate step and API restart with coupons: the migration ran; an admin coupon is created and activated through the edge"

# A digital product written straight into the catalog (the smoke has no catalog), then a guest discounted order.
COUPON_VARIANT=$(db_owner_sql <<'SQL'
WITH t AS (
  INSERT INTO product_type (code, name, requires_shipping) VALUES ('smoke_coupon_digital', '{"uk":"Цифровий","en":"Digital"}', false)
  RETURNING id
), p AS (
  INSERT INTO product (product_type_id, slug, title, status, published_at)
  SELECT id, 'smoke-coupon-product', '{"uk":"Товар","en":"Product"}', 'active', now() FROM t RETURNING id
), v AS (
  INSERT INTO variant (product_id, sku, option_signature, is_default, is_active, track_inventory, allow_backorder, position)
  SELECT id, 'SMOKE-COUPON-1', '', true, true, false, false, 0 FROM p RETURNING id
)
INSERT INTO price (variant_id, currency, amount) SELECT id, 'UAH', 1000 FROM v RETURNING variant_id;
SQL
) || fail "could not write the smoke product"
store_json POST /store/cart/items --data "{\"variantId\":\"${COUPON_VARIANT}\",\"quantity\":1}"
expect_status 200 "add the smoke product to a cart"
store_json PUT /store/cart/coupon --data '{"code":" smoke10 "}'
expect_status 200 "apply the coupon"
jq -e '.discount.code == "SMOKE10" and .discountTotal.amount == -100 and .total.amount == 900' "$BODY" >/dev/null ||
  fail "the coupon's cart: $(jq -c '{discount, discountTotal, total}' "$BODY")"
store_json POST /store/checkout -H "Idempotency-Key: $(python3 -c 'import uuid; print(uuid.uuid4())')" \
  --data '{"email":"smoke-coupon@example.test","firstName":"Smoke","lastName":"Test","phone":"+380501234567","discountCode":"SMOKE10","expectedDiscountTotal":{"amount":-100,"currency":"UAH"},"expectedTotal":{"amount":900,"currency":"UAH"}}'
expect_status 201 "a discounted checkout"
# Gross lines and subtotal, ONE discount: a double subtraction (a net line or subtotal minus the discount again) fails here.
DISCOUNTED_ORDER='.subtotal.amount == 1000 and .items[0].lineTotal.amount == 1000 and .items[0].discountAmount.amount == 100
  and .items[0].paidLineTotal.amount == 900 and .discountTotal.amount == -100 and .total.amount == 900'
jq -e ".order | ${DISCOUNTED_ORDER}" "$BODY" >/dev/null ||
  fail "the discounted order: $(jq -c '.order | {subtotal, discountTotal, total, items: [.items[] | {lineTotal, discountAmount, paidLineTotal}]}' "$BODY")"
COUPON_ORDER=$(jq -r .order.number "$BODY")
COUPON_TOKEN=$(jq -r .accessToken "$BODY")
[[ "$(db_owner_sql <<<"SELECT d.merchandise_amount FROM order_discount d JOIN sales_order o ON o.id = d.order_id WHERE o.number = '${COUPON_ORDER}';")" == 100 ]] ||
  fail "the order's discount snapshot does not hold merchandise_amount 100"
pass "a guest order with the coupon through the edge: subtotal 1000, item discount 100 (snapshot 100), total 900"

# Coupons off on the same database: the order's history stays readable; the coupon rows stay in their tables.
set_features blog
compose up -d --no-build --no-deps --force-recreate --wait --wait-timeout 120 api >/dev/null
request GET /store/config
jq -e '.features == ["blog"]' "$BODY" >/dev/null || fail "GET /store/config features after coupons off: $(jq -c .features "$BODY")"
store_json PUT /store/cart/coupon --data '{"code":"SMOKE10"}'
expect_status 404 "PUT /store/cart/coupon after coupons off"
request POST /store/orders/lookup -H 'Content-Type: application/json' -H 'X-Fluxkit-CSRF: 1' \
  --data "{\"number\":\"${COUPON_ORDER}\",\"accessToken\":\"${COUPON_TOKEN}\"}"
expect_status 200 "guest order lookup after coupons off"
jq -e ".discounts[0].code == \"SMOKE10\" and ${DISCOUNTED_ORDER}" "$BODY" >/dev/null ||
  fail "the guest view after coupons off: $(jq -c '{discounts, subtotal, discountTotal, total, items: [.items[] | {lineTotal, discountAmount, paidLineTotal}]}' "$BODY")"
request GET "/admin/orders?q=${COUPON_ORDER}" -b "$JAR"
expect_status 200 "admin order list after coupons off"
COUPON_ORDER_ID=$(jq -r '.items[0].id' "$BODY")
request GET "/admin/orders/${COUPON_ORDER_ID}" -b "$JAR"
expect_status 200 "admin order detail after coupons off"
jq -e --arg id "$COUPON_ID" '.discounts[0].code == "SMOKE10" and .discounts[0].sourceId == $id and .discountTotal.amount == -100' \
  "$BODY" >/dev/null || fail "the admin view after coupons off: $(jq -c '{discounts, discountTotal}' "$BODY")"
[[ "$(db_owner_sql <<<"SELECT count(*) FROM coupon WHERE code = 'SMOKE10';")" == 1 ]] || fail "the coupon row is gone after coupons off"
request GET /admin/coupons -b "$JAR"
expect_status 404 "GET /admin/coupons after coupons off"
pass "coupons off on the same database: the discounted order reads the same (guest and admin), the coupon row stays"

# --- a recreated API is found again without restarting the edge (resolver + upstream resolve) ---
# Every replica goes away at once, as in a plain `compose up -d` recreate. Wait until the edge has failed a lookup of the
# name, then recreate the replicas: the first request after Compose reports them healthy must reach them. A failed lookup
# leaves a dead upstream either way: NXDOMAIN empties it until the next lookup (`valid`), SERVFAIL keeps the old addresses
# until a retry after `resolver_timeout`. Docker's DNS has answered both in CI. With `valid=10s` or the default 30 s
# timeout this request answered 502 (docs/deployment.md, "The edge proxy (nginx)").
edge_lookup_failures() {
  local logs
  logs=$(compose logs --no-color edge 2>&1) || return 1
  grep -cE 'api could not be resolved \((2: Server failure|3: Host not found)\)' <<<"$logs" || [[ $? == 1 ]]
}
LOOKUP_FAILURES_BEFORE=$(edge_lookup_failures) || fail "could not read the edge log"
compose stop api >/dev/null
EDGE_LOOKUP_FAILED=no
for _ in $(seq 1 60); do
  LOOKUP_FAILURES_NOW=$(edge_lookup_failures) || fail "could not read the edge log"
  if ((LOOKUP_FAILURES_NOW > LOOKUP_FAILURES_BEFORE)); then
    EDGE_LOOKUP_FAILED=yes
    break
  fi
  sleep 0.5
done
[[ "$EDGE_LOOKUP_FAILED" == yes ]] ||
  fail "the edge did not fail a lookup of the api name (NXDOMAIN or SERVFAIL) within 30 s of stopping every replica"
compose up -d --no-build --no-deps --force-recreate --wait --wait-timeout 120 api >/dev/null
request GET /store/config
expect_status 200 "GET /store/config right after recreating every api replica"
pass "the edge reaches recreated api replicas as soon as they are healthy, after a failed lookup left a dead upstream"

# An unavailable API must ask email providers to retry; payment and other upstream errors retain their status.
compose stop api >/dev/null
for provider in resend brevo; do
  request POST "/webhooks/email/$provider" -H 'Content-Type: application/json' --data '{}'
  expect_status 429 "unavailable API: email webhook"
  [[ "$(header retry-after)" == "5" ]] || fail "email outage response lacks bounded Retry-After"
done
request POST /webhooks/payments/monobank -H 'Content-Type: application/json' --data '{}'
expect_status 502 "unavailable API: payment webhook"
request GET /store/config
expect_status 502 "unavailable API: store config"
pass "API outage: only email feedback maps to 429 with Retry-After"
compose up -d --no-build --no-deps --wait --wait-timeout 120 api >/dev/null
# nginx marked both api replicas failed during the outage (fail_timeout 20 s): wait until it routes again, so the rollout
# traffic below measures the rollout, not the end of this outage.
EDGE_STATUS=000
for _ in $(seq 1 30); do
  request GET /store/config
  EDGE_STATUS=$STATUS
  [[ "$EDGE_STATUS" == "200" ]] && break
  sleep 1
done
[[ "$EDGE_STATUS" == "200" ]] || fail "the edge did not route to the restarted api ($EDGE_STATUS)"

# --- real host deployment: new image tags, same locally built images; stub backup, no registry or prune ---
command -v flock >/dev/null || fail "the host deploy check needs flock (the deploy host is Linux)"
mkdir -p "$BASE_RELEASE/infra" "$HOST_ROOT/test-bin"
cp infra/docker-compose.prod.yml infra/docker-compose.db-login.yml "$BASE_RELEASE/infra/"
printf '# Opened by the pre-D1 deployment\n' > "$BASE_RELEASE/legacy-only"
ln -s "$BASE_RELEASE" "$HOST_ROOT/current"
cat >"$HOST_ROOT/backup" <<'SH'
#!/bin/sh
set -eu
root=${0%/*}
if [ "${SMOKE_FAIL_BACKUP:-0}" = 1 ]; then
  test -f "$root/current/.source-sha"
  touch "$root/backup-failed"
  exit 1
fi
touch "$root/backup-ran"
SH
# Only intercept pull. The real deploy exercises the verified, private Compose path while the smoke uses local images.
cat >"$HOST_ROOT/test-bin/docker" <<'SH'
#!/bin/sh
set -eu
if [ "$1" = compose ]; then
  compose_file=
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -f) compose_file=$2; shift ;;
      pull)
        case "$compose_file" in
          */releases/.incoming-*/infra/docker-compose.prod.yml) ;;
          *) exit 2 ;;
        esac
        root=${0%/test-bin/docker}
        test "$FLUXKIT_IMAGE_TAG" = "$(cat "${compose_file%/infra/*}/.source-sha")"
        touch "$root/pull-attempted"
        test "$SMOKE_PULL_RESULT" = succeed
        exit "$?"
        ;;
    esac
    shift
  done
fi
exit 2
SH
chmod +x "$HOST_ROOT/backup" "$HOST_ROOT/test-bin/docker"
chmod 755 "$HOST_ROOT" "$HOST_ROOT/releases" "$BASE_RELEASE"
as_root chown 0:0 "$HOST_ROOT" "$HOST_ROOT/releases" "$BASE_RELEASE"
# shellcheck disable=SC2034 # The smoke driver's cleanup trap reads this.
HOST_ROOT_OWNED=true
# Run the entry point and library from a root-owned install directory, like the host.
as_root install -d -m 0755 "$HOST_ROOT/bin"
as_root install -m 0755 infra/deploy/fluxkit-deploy "$HOST_ROOT/bin/"
as_root install -m 0644 infra/deploy/fluxkit-deploy-lib.sh "$HOST_ROOT/bin/"
as_root chown -hR 0:0 "$HOST_SOURCE" "$SOURCE_ORIGIN"

# The deploy worker resolves its env under a trusted parent. The unprivileged smoke driver
# keeps its usual Compose path and can still write its own output files in WORK.
host_env="$HOST_ROOT/production.env"
as_root mv "$WORK/production.env" "$host_env"
ln -s "$host_env" "$WORK/production.env"

host_command() {
  local mode=$1 sha=$2 pull_result=${3:-skip} backup_failure=${4:-0} skip_pull=0 deploy_path=$PATH
  if [[ "$pull_result" == skip ]]; then
    skip_pull=1
  else
    deploy_path="$HOST_ROOT/test-bin:$PATH"
  fi
  as_root /usr/bin/env PATH="$deploy_path" \
    COMPOSE_PROJECT_NAME="$PROJECT" FLUXKIT_ROOT="$HOST_ROOT" FLUXKIT_ENV_FILE="$host_env" \
    FLUXKIT_MEILI_ENV_FILE="$PWD/$WORK/meilisearch.env" \
    FLUXKIT_DEPLOY_BACKUP="$HOST_ROOT/backup" FLUXKIT_DEPLOY_PRUNE="$HOST_ROOT/no-prune" \
    FLUXKIT_DEPLOY_LOCK="$HOST_ROOT/deploy.lock" FLUXKIT_DEPLOY_LOG_DIR="$HOST_ROOT/logs" FLUXKIT_DEPLOY_SKIP_PULL="$skip_pull" \
    FLUXKIT_DEPLOY_SOURCE="$HOST_SOURCE" FLUXKIT_DEPLOY_BRANCH=main SMOKE_PULL_RESULT="$pull_result" SMOKE_FAIL_BACKUP="$backup_failure" \
    "$HOST_ROOT/bin/fluxkit-deploy" "$mode" "$sha"
}
host_deploy() { host_command deploy "$@"; }

container_state() {
  local id
  compose ps -a -q | sort | while IFS= read -r id; do
    docker inspect -f '{{.Id}} {{.State.Status}} {{.State.StartedAt}}' "$id" || return 1
  done
}

release_state() {
  python3 -I - "$HOST_ROOT" <<'PYHASH'
import hashlib
import os
import stat
import sys
from pathlib import Path

root = Path(sys.argv[1])
current = root / "current"
digest = hashlib.sha256()

def record(value):
    digest.update(len(value).to_bytes(8, "big"))
    digest.update(value)

def visit(path):
    mode = path.lstat().st_mode
    record(os.fsencode(path.relative_to(active)))
    record(str(mode).encode())
    if stat.S_ISDIR(mode):
        for entry in sorted(path.iterdir()):
            visit(entry)
    elif stat.S_ISREG(mode):
        record(path.read_bytes())
    elif stat.S_ISLNK(mode):
        record(os.fsencode(os.readlink(path)))

active = current.resolve(strict=True)
record(os.fsencode(os.readlink(current)))
visit(active)  # Includes .source-sha if it exists.
for entry in sorted((root / "releases").iterdir()):
    record(os.fsencode(entry.name))
    record(str(entry.lstat().st_mode).encode())
print(digest.hexdigest())
PYHASH
}

snapshot_before_refusal() {
  cp "$WORK/production.env" "$WORK/before-refusal.env"
  BEFORE_REFUSAL_CONTAINERS=$(container_state)
  BEFORE_REFUSAL_RELEASES=$(release_state)
  [[ ! -e "$host_env.pre-deploy" ]] || fail "unexpected environment snapshot before switch"
}

assert_refused_release() {
  local sha=$1 expected=$2 result=0
  shift 2
  host_deploy "$sha" "$@" >"$WORK/refused-deploy.out" 2>&1 || result=$?
  [[ "$result" == 1 ]] || fail "refused deployment returned $result instead of 1"
  grep -qxF "fluxkit deploy: $expected" "$WORK/refused-deploy.out" || fail "unexpected refusal: $(cat "$WORK/refused-deploy.out")"
  [[ "$(tail -n 1 "$WORK/refused-deploy.out")" == 'fluxkit deploy: the running release was not changed' ]] || fail "missing pre-switch status"
  cmp -s "$WORK/production.env" "$WORK/before-refusal.env" || fail "a refused deployment changed the env file"
  [[ ! -e "$host_env.pre-deploy" ]] || fail "a refused deployment saved a switch snapshot"
  [[ "$(release_state)" == "$BEFORE_REFUSAL_RELEASES" ]] || fail "a refused deployment changed current, its files or the releases listing"
  [[ "$(container_state)" == "$BEFORE_REFUSAL_CONTAINERS" ]] || fail "a refused deployment changed the containers"
  [[ ! -e "$HOST_ROOT/backup-ran" ]] || fail "a refused deployment completed a backup"
  pass "$expected, with env, current release tree, releases listing and containers unchanged"
}

snapshot_before_refusal
assert_refused_release "$OFF_MAIN_SHA" 'commit is not on main'
# Attempt a known main commit with cached history, while the origin path cannot be fetched.
as_root mv "$SOURCE_ORIGIN" "$SOURCE_ORIGIN.offline"
assert_refused_release "$NEXT_SHA" 'cannot fetch main from the source repository'
as_root mv "$SOURCE_ORIGIN.offline" "$SOURCE_ORIGIN"
assert_refused_release "$NEXT_SHA" "the running release is not verified: run \`fluxkit-deploy restage-current\` as root on the host" succeed

# A commit marker alone does not make the active legacy bytes a verified rollback target.
printf '%s\n' "$BASE_SHA" | as_root tee "$BASE_RELEASE/.source-sha" >/dev/null
as_root chmod 0644 "$BASE_RELEASE/.source-sha"
snapshot_before_refusal
assert_refused_release "$NEXT_SHA" 'rollback target cannot be verified: running files differ from the verified commit or have unsafe permissions' succeed
[[ ! -e "$HOST_ROOT/pull-attempted" ]] || fail "an unverified rollback target reached the pull"
host_command restage-current "$BASE_SHA"
[[ ! -e "$BASE_RELEASE/legacy-only" ]] || fail "maintenance did not re-stage the active release"
snapshot_before_refusal
assert_refused_release "$NEXT_SHA" 'image pull failed' fail
[[ -f "$HOST_ROOT/pull-attempted" && ! -e "$HOST_ROOT/backup-failed" ]] || fail "the failing pull did not stop before backup"
as_root rm -- "$HOST_ROOT/pull-attempted"
assert_refused_release "$NEXT_SHA" 'backup failed' succeed 1
[[ -f "$HOST_ROOT/pull-attempted" && -f "$HOST_ROOT/backup-failed" ]] || fail "the backup failure did not follow a private pull"

# The migrator has its own Compose command: the broken image still migrates, then its API process exits 1.
printf 'FROM %s-api:%s\nCMD ["node", "-e", "process.exit(1)"]\n' "$PREFIX" "$TAG" >"$WORK/broken.Dockerfile"
docker build --quiet -f "$WORK/broken.Dockerfile" -t "${PREFIX}-api:${BROKEN_SHA}" "$WORK" >/dev/null
for target in storefront edge; do
  docker tag "${PREFIX}-${target}:${TAG}" "${PREFIX}-${target}:${BROKEN_SHA}"
done

# The first rollout after cutover must be able to return to the locally retained SHA7 images.
cp "$WORK/production.env" "$WORK/before-first-rollout.env"
FIRST_STATUS=0
host_deploy "$BROKEN_SHA" >"$WORK/first-rollout.out" 2>&1 || FIRST_STATUS=$?
if [[ "$FIRST_STATUS" != 1 ]] || ! grep -qF "release $BROKEN_SHA failed; the previous release runs again" "$WORK/first-rollout.out"; then
  fail "first rollout did not finish rollback: $(cat "$WORK/first-rollout.out")"
fi
cmp -s "$WORK/before-first-rollout.env" "$WORK/production.env" || fail "first rollback changed the legacy env bytes"
[[ "$(readlink "$HOST_ROOT/current")" == "$BASE_RELEASE" && ! -e "$host_env.pre-deploy" ]] ||
  fail "first rollback did not restore current and clear the snapshot"
assert_replicas api "$TAG"
assert_replicas storefront "$TAG"
[[ "$(docker inspect -f '{{.Config.Image}}' "$(compose ps -q edge)")" == "${PREFIX}-edge:${TAG}" ]] ||
  fail "first rollback did not restore the legacy edge image"
request GET /store/config
expect_status 200 "GET /store/config after first rollback"
request GET /uk
expect_status 200 "GET /uk after first rollback"
pass "failed first rollout restores the exact env, current and all serving image tags of the restaged release"
as_root rm -- "$HOST_ROOT/backup-ran"

request_loop() {
  local path status result sequence=0
  while [[ ! -f "$WORK/stop-requests" ]]; do
    sequence=$((sequence + 1))
    # A unique missing product forces a no-store API read; a warm home page alone can hide a failed server fetch.
    for path in /store/config /uk "/uk/p/replica-smoke-$sequence"; do
      result=0
      status=$("${CURL[@]}" --max-time 15 -o /dev/null -w '%{http_code}' "${ORIGIN}${path}" 2>>"$WORK/roll-curl.log") || result=$?
      printf '%s %s %s %s\n' "$path" "$result" "$status" "$(date +%s)" >>"$WORK/roll-requests.log"
    done
    sleep 0.2
  done
}
request_loop &
REQUEST_PID=$!
if ! host_deploy "$NEXT_SHA"; then fail "rolling deploy of the second tag failed"; fi
touch "$WORK/stop-requests"
wait "$REQUEST_PID"
REQUEST_PID=
[[ -f "$HOST_ROOT/backup-ran" ]] || fail "the successful release did not run the backup command"
assert_roll_traffic() {
  # curl 7 (refused) and 35 (TLS handshake cut off while nginx quits) are the single edge's restart: no HTTP request was
  # sent. Cold missing products must answer 404, never 5xx.
  local allow_edge_refusals=$2 counts api_ok storefront_ok cold_ok edge_refused bad
  counts=$(awk '
    $2 == 7 || $2 == 35 { refused++; next }
    $2 != 0 { bad++; next }
    $1 ~ /^\/uk\/p\/replica-smoke-/ { if ($3 == 404) cold++; else bad++; next }
    $3 != 200 { bad++; next }
    $1 == "/store/config" { api++ }
    $1 == "/uk" { storefront++ }
    END { print api+0, storefront+0, cold+0, refused+0, bad+0 }
  ' "$WORK/roll-requests.log")
  read -r api_ok storefront_ok cold_ok edge_refused bad <<<"$counts"
  if [[ "$bad" != 0 || "$api_ok" == 0 || "$storefront_ok" == 0 || "$cold_ok" == 0 ]]; then
    # Path, curl exit, HTTP status, Unix time: compare with the deploy script's phase lines above.
    echo "--- $1: requests that were not as expected ---" >&2
    awk '$2 != 0 && $2 != 7 && $2 != 35 { print; next } $1 ~ /^\/uk\/p\/replica-smoke-/ { if ($3 != 404) print; next } $3 != 200' "$WORK/roll-requests.log" >&2
    echo "--- curl errors ---" >&2
    tail -20 "$WORK/roll-curl.log" >&2 || true
    echo "--- edge errors and 5xx ---" >&2
    compose logs --no-color edge 2>&1 | grep -E '\[error\]|" 5[0-9][0-9] ' | tail -30 >&2 || true
    fail "$1 traffic: api/storefront/cold/refused/bad = $counts"
  fi
  [[ "$allow_edge_refusals" == true || "$edge_refused" == 0 ]] || fail "$1 interrupted the edge ($edge_refused refused connections)"
  # Refusals belong to one edge restart only: all within a few seconds, never spread over the application rollout.
  local refusal_span
  refusal_span=$(awk '$2 == 7 || $2 == 35 { if (min == "" || $4 < min) min = $4; if ($4 > max) max = $4 }
    END { print (min == "" ? 0 : max - min) }' "$WORK/roll-requests.log")
  [[ "$refusal_span" -le 10 ]] || fail "$1: refused or cut connections spread over ${refusal_span}s, more than one edge restart"

  pass "$1 traffic: $api_ok API 200s, $storefront_ok storefront 200s, $cold_ok cold product 404s, $edge_refused refused or cut connections (edge restart), zero 5xx or other curl failures"
}
assert_roll_traffic "successful release" true
assert_replicas api "$NEXT_SHA"
API_IDS=$(running_api_ids)
assert_api_database_role "$DB_APP_ROLE" "$API_IDS"
assert_replicas storefront "$NEXT_SHA"
[[ "$(readlink "$HOST_ROOT/current")" == "$HOST_ROOT/releases/$NEXT_RELEASE" ]] || fail "current did not switch"
pass "rolling deploy leaves exactly two healthy api and storefront containers on the new tag, no old containers"

# The real backup and restore drill against the released stack (infra/backup): local set only, no off-host backend.
# The host tree is root-owned here, so run them as root like the timer does.
as_root /usr/bin/env FLUXKIT_ROOT="$HOST_ROOT" FLUXKIT_ENV_FILE="$host_env" \
  FLUXKIT_MEILI_ENV_FILE="$PWD/$WORK/meilisearch.env" FLUXKIT_BACKUP_DIR="$HOST_ROOT/backups" \
  FLUXKIT_BACKUP_ENV_FILE="$HOST_ROOT/no-backup.env" \
  bash -c 'bash infra/backup/fluxkit-backup && bash infra/backup/fluxkit-restore-drill' ||
  fail "backup or restore drill against the released smoke stack failed"
# shellcheck disable=SC2016 # Expanded by the root shell, which can read the private backup directory.
as_root sh -c 'tar -tzf "$1"/media-*.tar.gz' sh "$HOST_ROOT/backups" >"$WORK/backup-media-files" ||
  fail "could not list the media archive"
grep -Fxq "./$MEDIA_PATH" "$WORK/backup-media-files" || fail "uploaded media missing from the backup"
pass "backup and restore drill against the released smoke stack, including uploaded media"

PREVIOUS_API_IDS=$(compose ps -q api | sort)
mv "$WORK/roll-requests.log" "$WORK/successful-roll-requests.log"
# Each phase reports its own curl errors: the edge restart's refusals above are not the failed release's.
mv "$WORK/roll-curl.log" "$WORK/successful-roll-curl.log"
rm "$WORK/stop-requests"
request_loop &
REQUEST_PID=$!
BROKEN_STATUS=0
host_deploy "$BROKEN_SHA" >"$WORK/broken-deploy.out" 2>&1 || BROKEN_STATUS=$?
[[ "$BROKEN_STATUS" == 1 ]] || fail "the broken API release returned $BROKEN_STATUS instead of 1"
touch "$WORK/stop-requests"
wait "$REQUEST_PID"
REQUEST_PID=
if grep -qv '^fluxkit deploy: ' "$WORK/broken-deploy.out"; then fail "the client received detailed deployment output"; fi
BROKEN_LOG=$(sed -n 's/^fluxkit deploy: detailed log: //p' "$WORK/broken-deploy.out")
[[ "$BROKEN_LOG" == "$HOST_ROOT/logs/"*.log ]] || fail "the client did not name the detailed log"
as_root test -f "$BROKEN_LOG" || fail "the client named a missing detailed log"
[[ "$(as_root stat -c %a "$HOST_ROOT/logs") $(as_root stat -c %a "$BROKEN_LOG") $(as_root stat -c %a "$BROKEN_LOG.summary")" == "700 600 600" ]] ||
  fail "the deploy log directory or files are not private"
as_root grep -Eq '^(api|migrate)-[0-9]+[[:space:]]*\|' "$BROKEN_LOG" || fail "container output is missing from the detailed log"
cat "$WORK/broken-deploy.out"
assert_roll_traffic "failed release" false
[[ "$(compose ps -q api | sort)" == "$PREVIOUS_API_IDS" ]] || fail "rollback recreated the old serving api replicas"
assert_replicas api "$NEXT_SHA"
assert_replicas storefront "$NEXT_SHA"
grep -qx "FLUXKIT_IMAGE_TAG=$NEXT_SHA" "$WORK/production.env" || fail "rollback did not restore the env tag"
[[ "$(readlink "$HOST_ROOT/current")" == "$HOST_ROOT/releases/$NEXT_RELEASE" ]] || fail "rollback did not restore current"
request GET /store/config
expect_status 200 "GET /store/config after the failed release"
pass "broken release fails, removes new replicas, preserves both serving old api containers and restores env/current"

# Redeploy the first commit under its full image tag, leaving the output pipe after the first worker status line.
(set +o pipefail; host_deploy "$BASE_SHA" | head -n 1) >"$WORK/disconnected-deploy.out"
DISCONNECTED_LOG=$(sed -n 's/^fluxkit deploy: detailed log: //p' "$WORK/disconnected-deploy.out")
[[ "$DISCONNECTED_LOG" == "$HOST_ROOT/logs/"*.log ]] || fail "the disconnect test did not reach the worker"
as_root flock -w 600 "$HOST_ROOT/deploy.lock" true || fail "the disconnected deployment did not release the lock"
as_root grep -qx 0 "$DISCONNECTED_LOG.status" || fail "the disconnected deployment did not succeed"
grep -qx "FLUXKIT_IMAGE_TAG=$BASE_SHA" "$WORK/production.env" || fail "the disconnected deployment did not switch the env tag"
[[ "$(readlink "$HOST_ROOT/current")" == "$BASE_RELEASE" ]] || fail "the disconnected deployment did not switch current"
assert_replicas api "$BASE_SHA"
assert_replicas storefront "$BASE_SHA"
request GET /store/config
expect_status 200 "GET /store/config after the disconnected release"
request GET /uk
expect_status 200 "GET /uk after the disconnected release"
pass "the worker completes the release and both applications serve after the client disconnects"

# The project name stays in the live file. Export both host file paths for the driver's final Compose cleanup.
export FLUXKIT_ENV_FILE="$host_env" FLUXKIT_MEILI_ENV_FILE="$PWD/$WORK/meilisearch.env"
(
  as_root chown 0:0 "$host_env"
  as_root chmod 600 "$host_env"
  marker=$(openssl rand -hex 32)
  live=$FLUXKIT_ENV_FILE
  manifest=infra/deploy/runtime-env.list
  old_env=$(as_root cat "$live")
  render_smoke() (
    local name kind setting
    export DEPLOY_ENV_BLANK=''
    while read -r name kind _; do
      [[ -n "$name" && "$name" != \#* && "$kind" != host ]] || continue
      unset "$name"
      while IFS= read -r setting; do
        [[ "$setting" == "$name="* ]] || continue
        export "$name=${setting#*=}"
        if [[ -z "${setting#*=}" ]]; then DEPLOY_ENV_BLANK+=${DEPLOY_ENV_BLANK:+,}$name; fi
      done < <(printf '%s\n' "$old_env")
    done < "$manifest"
    export NOVA_POST_API_KEY="$marker"
    case ${1:-} in
      missing) unset POSTGRES_PASSWORD ;;
      pair) unset POSTGRES_APP_PASSWORD ;;
      invalid-port) export FLUXKIT_HTTP_PORT="invalid-$marker" ;;
      rollback) export FLUXKIT_API_REPLICAS=1 FLUXKIT_STOREFRONT_REPLICAS=1 ;;
    esac
    bash infra/deploy/render-runtime-env.sh
  )
  # The worker installs root:root 0600. The smoke itself can be an unprivileged user with passwordless sudo.
  service_ids() {
    docker ps --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=$1" -q | sort
  }
  file_hash() { as_root sha256sum "$live" | cut -d ' ' -f 1; }
  before_api=$(service_ids api); before_storefront=$(service_ids storefront)
  render_smoke 2>"$WORK/render.stderr" | host_command diff-env "$BASE_SHA" >"$WORK/env.diff" 2>&1
  grep -q '^added: .*NOVA_POST_API_KEY' "$WORK/env.diff" || fail 'preview did not identify added credential'
  render_smoke 2>>"$WORK/render.stderr" | host_command deploy-env "$BASE_SHA" >"$WORK/rendered.out" 2>&1 ||
    fail 'first rendered deploy failed'
  [[ "$(as_root stat -c '%u:%g:%a' "$live")" == 0:0:600 ]] || fail 'installed env has wrong ownership or mode'
  as_root grep -Eq '^# rendered sha256=[0-9a-f]{64}$' "$live" || fail 'installed env lacks marker'
  [[ "$(as_root tail -n 1 "$live")" == "FLUXKIT_IMAGE_TAG=$BASE_SHA" ]] || fail 'missing host tag'
  after_api=$(service_ids api); after_storefront=$(service_ids storefront)
  for service in api storefront; do
    if [[ "$service" == api ]]; then before=$before_api; after=$after_api
    else before=$before_storefront; after=$after_storefront
    fi
    [[ $(printf '%s\n' "$after" | awk 'NF' | wc -l) -eq 2 ]] || fail "wrong rendered $service count"
    [[ -z "$(comm -12 <(printf '%s\n' "$before") <(printf '%s\n' "$after"))" ]] || fail "first render kept old $service"
  done
  baseline=$(file_hash)
  render_smoke 2>>"$WORK/render.stderr" | host_command deploy-env "$BASE_SHA" >>"$WORK/rendered.out" 2>&1 ||
    fail 'identical rendered deploy failed'
  [[ "$baseline" == "$(file_hash)" && "$(service_ids api)" == "$after_api" && "$(service_ids storefront)" == "$after_storefront" ]] ||
    fail 'identical rendered deploy changed env or replicas'
  render_smoke 2>>"$WORK/render.stderr" | host_command diff-env "$BASE_SHA" >>"$WORK/env.diff" 2>&1
  [[ "$(tail -n 4 "$WORK/env.diff")" == $'added:\nremoved:\nchanged:\nunlisted: 3' ]] || fail 'identical render has differences'
  pass 'first rendered deploy replaces both services, identical render keeps their replicas and exact env'

  check_refusal() {
    local reason=$1 previous_hash previous_state start_line
    start_line=$(wc -l < "$WORK/refused-env.out")
    previous_hash=$(file_hash); previous_state=$(release_state)
    case "$reason" in
      truncated) render_smoke 2>>"$WORK/render.stderr" | sed '$d' ;;
      *) render_smoke "$reason" 2>>"$WORK/render.stderr" ;;
    esac | host_command deploy-env "$BASE_SHA" >>"$WORK/refused-env.out" 2>&1
    local statuses=("${PIPESTATUS[@]}")
    [[ "${statuses[1]}" == 1 ]] || fail "host accepted $reason"
    if [[ "$reason" == invalid-port ]]; then
      [[ "${statuses[0]}" == 0 ]] || fail 'renderer rejected the marked port before Compose'
      tail -n "+$((start_line + 1))" "$WORK/refused-env.out" |
        grep -qF 'Compose rejected the candidate environment' || fail 'marked port missed Compose preflight'
    fi
    [[ "$(file_hash)" == "$previous_hash" && "$(release_state)" == "$previous_state" &&
      "$(service_ids api)" == "$after_api" && "$(service_ids storefront)" == "$after_storefront" ]] ||
      fail "refusal changed running state for $reason"
    [[ ! -e "$live.pre-deploy" ]] || fail 'refusal left a snapshot'
    if compgen -G "$live.candidate-*" >/dev/null; then fail 'refusal left a candidate'; fi
  }
  : > "$WORK/refused-env.out"
  for reason in missing truncated pair invalid-port; do check_refusal "$reason" || fail "expected refusal for $reason"; done
  grep -q 'Compose rejected the candidate environment' "$WORK/refused-env.out" || fail 'partial app login missed Compose preflight'
  printf 'MAX_OPEN_ORDERS=4\n' | as_root tee -a "$live" >/dev/null
  check_refusal drift || fail 'expected drift refusal'
  grep -q 'host configuration drift' "$WORK/refused-env.out" || fail 'missing drift diagnostic'
  as_root sed -i "\$d" "$live"
  [[ "$(file_hash)" == "$baseline" ]] || fail 'could not undo fixture hand edit'
  if render_smoke rollback 2>>"$WORK/render.stderr" | host_command deploy-env "$BROKEN_SHA" >>"$WORK/rendered.out" 2>&1; then
    fail 'broken rendered release succeeded'
  fi
  grep -qF 'the previous release runs again' "$WORK/rendered.out" || fail 'missing rollback completion'
  [[ "$(file_hash)" == "$baseline" && "$(readlink "$HOST_ROOT/current")" == "$BASE_RELEASE" && ! -e "$live.pre-deploy" ]] ||
    fail 'rendered rollback did not restore exact env and current'
  for service in api storefront; do
    count=$(service_ids "$service" | awk 'NF {n++} END {print n+0}')
    [[ "$count" == 2 ]] || fail "rendered rollback restored $count running $service replicas, expected 2"
  done
  [[ "$(service_ids api)" == "$after_api" && "$(service_ids storefront)" == "$after_storefront" ]] ||
    fail 'rollback replaced previously healthy replicas while restoring their counts'
  # Only summary sidecars and client-visible streams are public diagnostics. Pass the marker on stdin.
  printf '%s' "$marker" | as_root python3 -c '
from pathlib import Path
import sys
marker = sys.stdin.buffer.read()
logs = list(Path(sys.argv[1]).glob("*.log.summary"))
if not logs:
    sys.exit(1)
files = [*logs, *map(Path, sys.argv[2:])]
sys.exit(any(marker in path.read_bytes() for path in files))
' "$HOST_ROOT/logs" "$WORK/render.stderr" "$WORK/rendered.out" "$WORK/refused-env.out" "$WORK/env.diff" ||
    fail 'generated runtime credential appeared in diagnostics'
  # The same marker must reach the root-only detailed log: the Compose diagnostics are kept, not discarded.
  printf '%s' "$marker" | as_root python3 -c '
from pathlib import Path
import sys
marker = sys.stdin.buffer.read()
sys.exit(not any(marker in path.read_bytes() for path in Path(sys.argv[1]).glob("*.log")))
' "$HOST_ROOT/logs" || fail 'Compose diagnostics did not reach the detailed host log'
  pass 'rendered pre-switch refusals preserve state, failed rollout restores exact bytes, diagnostics contain no marker'
)
