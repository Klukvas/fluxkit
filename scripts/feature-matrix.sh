#!/usr/bin/env bash
# Feature and provider matrix (AGENTS.md section 18).
# Usage: scripts/feature-matrix.sh on|off|deleted|providers-on|providers-off|providers-deleted|providers-nova-post|providers-email-fake|providers-email-none|providers-email-resend|providers-email-brevo|providers-email-failover|providers-email-failover-exhausted|providers-email-failover-pinned|providers-email-suppression|providers-payment-fake|providers-payment-none|providers-payment-monobank|providers-payment-liqpay|providers-payment-wayforpay|payment-cod-on|payment-cod-off|payment-cod-ineligible|search-on|search-off
# Groups: scripts/feature-matrix.sh group <name> runs sequential modes with a service reset before each (CI=true only).
# See scripts/feature-matrix-group.sh for the five groups, coverage guard and failure summary.
#   on      build, migrate and start the API with FEATURES_ENABLED=example,blog,coupons (the combined run): expect /health,
#           /example/ping, the blog's and the coupons' tables and migrations tables, `features` ["blog","coupons","example"] in
#           GET /store/config, the blog's store routes (200, an unknown post 404) and its admin routes with their permissions
#           (every one 401 signed out, where an unknown /admin path is 404; a viewer reads the list 200 and is refused a write
#           403); the coupons' admin routes (every one 401 signed out; the viewer, without orders.read, 403 on the list) and
#           store routes (a malformed code 400 before any lookup, no CSRF header 403)
#   off     build, migrate and start the API with no features on a database never migrated with the blog or the coupons:
#           expect /health, 404 on /example/ping and on every blog and coupon route (store and admin), no feature in
#           `features`, and none of `blog_post`, `coupon` (and its child tables), `drizzle.__drizzle_migrations_feature_blog`,
#           `drizzle.__drizzle_migrations_feature_coupons` after the migration and after the API ran (no DB side effects)
#   deleted first (before any file is removed) build the discounted history: the coupons' historical fixture runs ON then OFF on
#           one disposable database it keeps, and writes a manifest (DISCOUNT_HISTORY_MANIFEST); then remove the feature
#           packages (packages/features/_example, blog and coupons) with the blog's storefront and admin slices and e2e files,
#           the coupons' storefront and admin slices, e2e files (with the admin's blog-and-coupons file
#           features-combined.e2e.ts) and e2e helper (admin support/coupons.ts) and its
#           host specs (apps/api/src/test/feature-coupons) (each feature
#           README's removal steps), reinstall, generate the storefront registry and controls entry again (they must name no
#           feature), then lint, typecheck, boundaries and tests (which
#           build every app) must pass and the built admin must name neither feature; then the coupons' down script (README removal step 2; copied to the temporary
#           directory before the package is deleted) runs on the kept database; last, the core history check
#           (apps/api/vitest.history.config.ts) asserts the coupon tables are gone and their migrations table records nothing,
#           reads the kept history with the coupons code gone (refunds capped by the discounted total) and drops the database
#           (destructive: CI only)
# No mode deletes the features AND the providers: the table guard of apps/api/src/privacy/inventory/source-guards.spec.ts
# needs files in at least one of the two roots to be a real scan.
# The provider modes (providers-*) live in scripts/feature-matrix-providers.sh, sourced for those modes only; its header
# documents each of them.
# The cash-on-delivery modes (payment-cod-on, payment-cod-off, payment-cod-ineligible; ADR 0063) live in
# scripts/feature-matrix-cod.sh (HTTP steps in scripts/feature-matrix-cod.mjs), sourced for those modes only; its header
# documents each of them.
# Catalog search (ADR 0034) has the observable "Search: <disabled|enabled (<prefix>)>" and the public flag `search` of
# GET /store/config:
#   search-off   migrate and seed the test fixture with SEARCH_ENABLED=false, start the API the same way: expect "Search: disabled",
#                search false, 404 on every search route (store and admin), and not one row written to the search tables
#                by the seed's catalog writes, its demo synonym groups or the scheduler's first tick (no DB side effects).
#                SQL listing mode returns seven distinct clothing colour cards; product/default modes still return three.
#   search-on    start the API with SEARCH_ENABLED=true, an engine that is NOT reachable and an invented key: it must start
#                (no engine call at startup), report "Search: enabled (<prefix>)", search true, and never print the key.
#                Then, against the real engine (MEILI_URL, MEILI_MASTER_KEY): create a key scoped to a fresh prefix,
#                migrate and seed the test fixture (`--dataset test`; the catalog writes mark products in the queue, the demo synonym groups are written),
#                `search:reindex` (builds, swaps, drains the queue, applies the groups), start the API and find a seeded
#                product with GET /store/search (also by a partial last word, ADR 0037, and by a demo synonym, `spanner`)
#                and its suggest. Listing-mode identities/counts match SQL (seven clothing cards vs three products);
#                colour + size filters select the right groups without collapsing their multi-size purchase state.
#                The key and the prefix's indexes are deleted at the end.
set -euo pipefail

mode="${1:?usage: scripts/feature-matrix.sh <mode>|group <name> (modes listed in the header)}"
if [ "$mode" = "group" ]; then
  exec bash "$(dirname "${BASH_SOURCE[0]}")/feature-matrix-group.sh" "${2:?usage: scripts/feature-matrix.sh group <name>}"
fi
: "${DATABASE_URL:?DATABASE_URL must be set}"
port="${MATRIX_PORT:-3999}"
# The API refuses to start without it (ADR 0023); this one is throwaway and only lives in the process started below.
export ORDER_TOKEN_SECRET="${ORDER_TOKEN_SECRET:-feature-matrix-throwaway-secret-0123456789}"

# Rows in the three search tables of migration 0010 (queue, index state, synonyms), read with the API package's pg.
search_rows() {
  # shellcheck disable=SC2016 # JavaScript source: node expands the template literal, not bash
  pnpm --silent --filter @fluxkit/api exec node --input-type=module -e '
import pg from "pg";
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const { rows } = await client.query(
  "select (select count(*) from search_sync_queue)::int as queue, (select count(*) from search_index_state)::int as state, (select count(*) from search_synonym_group)::int as synonyms",
);
console.log(`queue=${rows[0].queue} state=${rows[0].state} synonyms=${rows[0].synonyms}`);
await client.end();
' | tail -n 1
}

# One value from the database (the first column of the first row), read with the API package's pg:
# db_value "<sql>" [parameters for $1, $2, ...].
db_value() {
  pnpm --silent --filter @fluxkit/api exec node --input-type=module -e '
import pg from "pg";
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const { rows } = await client.query(process.argv[1], process.argv.slice(2));
console.log(String(Object.values(rows[0])[0]));
await client.end();
' "$@" | tail -n 1
}

# "<blog_post> <the blog's migrations table>", each "present" or "absent".
blog_tables() {
  db_value "select concat_ws(' ',
    case when to_regclass('public.blog_post') is null then 'absent' else 'present' end,
    case when to_regclass('drizzle.__drizzle_migrations_feature_blog') is null then 'absent' else 'present' end)"
}

# "<coupon tables> <the coupons' migrations table>": "present" when all five coupon tables exist, "absent" when none
# does, "partial" otherwise; the migrations table "present" (with its one row of 0000_coupons) or "absent".
coupon_tables() {
  db_value "select concat_ws(' ',
    case (select count(*) from unnest(array['coupon','coupon_currency','coupon_category','coupon_product','coupon_variant']) as t(name)
            where to_regclass('public.' || name) is not null)
      when 5 then 'present' when 0 then 'absent' else 'partial' end,
    case when to_regclass('drizzle.__drizzle_migrations_feature_coupons') is null then 'absent' else 'present' end)"
}

# run_history_down <absolute .sql path>: a feature's hand-written down script on the database the discounted-history fixture
# kept (DISCOUNT_HISTORY_MANIFEST names it; a _test database only), in one implicit transaction (one simple query).
run_history_down() {
  pnpm --silent --filter @fluxkit/api exec node --input-type=module -e '
import { readFileSync } from "node:fs";
import pg from "pg";
const manifest = JSON.parse(readFileSync(process.env.DISCOUNT_HISTORY_MANIFEST, "utf8"));
if (!new URL(manifest.databaseUrl).pathname.endsWith("_test")) {
  throw new Error("the kept history database is not a disposable _test database");
}
const client = new pg.Client({ connectionString: manifest.databaseUrl });
await client.connect();
try {
  await client.query(readFileSync(process.argv[1], "utf8"));
} finally {
  await client.end();
}
' "$1"
}

# expect_status <code> <method> <path> [curl args...]: the API must answer with that status.
expect_status() {
  local expected="$1" method="$2" path="$3"
  shift 3
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' -X "$method" "$@" "http://127.0.0.1:${port}${path}")"
  echo "$method $path -> HTTP $code"
  [ "$code" = "$expected" ] || { echo "expected $expected on $method $path" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
}

# The blog's routes (docs/api/features-blog.md); the id is any well-formed uuid, the slug any slug.
blog_store_paths=("/store/blog/posts?locale=uk" "/store/blog/posts/matrix-post?locale=uk" "/store/blog/sitemap")
blog_id=00000000-0000-4000-8000-000000000000
blog_admin_routes=("GET /admin/blog/posts" "GET /admin/blog/posts/${blog_id}" "POST /admin/blog/posts"
  "PATCH /admin/blog/posts/${blog_id}" "POST /admin/blog/posts/${blog_id}/publish"
  "POST /admin/blog/posts/${blog_id}/unpublish" "DELETE /admin/blog/posts/${blog_id}")
# The coupons' routes (docs/api/features-coupons.md); the id is any well-formed uuid.
coupon_store_routes=("PUT /store/cart/coupon" "DELETE /store/cart/coupon")
coupon_admin_routes=("GET /admin/coupons" "GET /admin/coupons/report?from=2045-01-01T00:00:00Z&to=2045-02-01T00:00:00Z"
  "GET /admin/coupons/${blog_id}" "GET /admin/coupons/${blog_id}/uses" "POST /admin/coupons"
  "PATCH /admin/coupons/${blog_id}" "DELETE /admin/coupons/${blog_id}" "POST /admin/coupons/code-suggestions")

# Calls the engine with the master key: meili_master <method> <path> [json body]; prints the answer.
meili_master() {
  : "${MEILI_URL:?MEILI_URL must be set}" "${MEILI_MASTER_KEY:?MEILI_MASTER_KEY must be set}"
  curl -fsS -X "$1" "${MEILI_URL}$2" -H "Authorization: Bearer ${MEILI_MASTER_KEY}" \
    -H "Content-Type: application/json" ${3:+-d "$3"}
}

stop_api() {
  kill "$api_pid" 2>/dev/null || true
  wait "$api_pid" 2>/dev/null || true
}

run_api() {
  local features="$1"
  local providers="${2:-}"
  # EMAIL_FROM and STOREFRONT_PUBLIC_URL are only read with a provider; a mode that needs them sets them for the call.
  local email="${3:-none}"
  # PAYMENT_PROVIDERS_ENABLED is set for every call (empty means none), so a value in the caller's shell never leaks in.
  local payments="${4:-}"
  pnpm build
  # MATRIX_NODE_IMPORT: an optional module preloaded into the API process only (not into the build).
  # SEARCH_ENABLED is set for every call too (MATRIX_SEARCH_ENABLED, default false); the search modes set the MEILI_* values.
  FEATURES_ENABLED="$features" SHIPPING_PROVIDERS_ENABLED="$providers" EMAIL_PROVIDER="$email" \
    PAYMENT_PROVIDERS_ENABLED="$payments" SEARCH_ENABLED="${MATRIX_SEARCH_ENABLED:-false}" PORT="$port" \
    node ${MATRIX_NODE_IMPORT:+--import "$MATRIX_NODE_IMPORT"} apps/api/dist/main.js > /tmp/fluxkit-matrix-api.log 2>&1 &
  api_pid=$!
  trap 'kill "$api_pid" 2>/dev/null || true' EXIT
  for _ in $(seq 1 30); do
    if curl -fsS "http://127.0.0.1:${port}/health" > /dev/null 2>&1; then return 0; fi
    sleep 1
  done
  echo "API did not become healthy; log:" >&2
  cat /tmp/fluxkit-matrix-api.log >&2
  exit 1
}

# The same SQL identities are required with search on and off; index mode must agree after reindex.
assert_split_listings() {
  node --input-type=module - "$port" "$1" <<'SPLIT'
import assert from "node:assert/strict";
const base = `http://127.0.0.1:${process.argv[2]}`;
async function get(path, params = {}) {
  const response = await fetch(`${base}${path}?${new URLSearchParams({ locale: "en", ...params })}`);
  assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
  return response.json();
}
const detail = await get("/store/products/demo-t-shirt");
const category = detail.categories.find((category) => category.slug === "demo-clothing");
assert.ok(category);
const sql = await get("/store/products", { category: "demo-clothing", groupBy: "listing", limit: "100" });
const expected = { "demo-t-shirt": ["black", "red", "white"], "demo-hoodie": ["black", "blue"], "demo-linen-shirt": ["blue", "white"] };
assert.equal(sql.total, 7);
assert.equal(sql.items.length, 7);
assert.equal(new Set(sql.items.map((item) => item.listingKey)).size, 7);
for (const [slug, values] of Object.entries(expected)) {
  const cards = sql.items.filter((item) => item.slug === slug);
  assert.deepEqual(cards.map((item) => item.listingOption?.valueCode).sort(), values);
  for (const card of cards) {
    assert.equal(card.listingOption.optionCode, "color");
    assert.equal(card.listingKey, `${card.id}:color:${card.listingOption.valueCode}`);
    assert.equal(card.defaultVariantId, null, "size variants remain inside each card");
  }
}
const products = await get("/store/products", { category: "demo-clothing", groupBy: "product", limit: "100" });
const defaultMode = await get("/store/products", { category: "demo-clothing", limit: "100" });
assert.equal(products.total, 3);
assert.deepEqual(defaultMode, products);
for (const item of products.items) {
  assert.equal(item.listingKey, item.id);
  assert.equal(item.listingOption, null);
}
if (process.argv[3] === "search") {
  const params = { f: `category:${category.id}`, groupBy: "listing", limit: "24" };
  const indexed = await get("/store/search", params);
  assert.equal(indexed.total, sql.total);
  assert.deepEqual(indexed.items.map((item) => item.listingKey).sort(), sql.items.map((item) => item.listingKey).sort());
  const legacy = await get("/store/search", { ...params, groupBy: "product" });
  assert.equal(legacy.total, 3);
  assert.deepEqual(legacy.items.map((item) => item.id).sort(), products.items.map((item) => item.id).sort());
  for (const item of legacy.items) {
    assert.equal(item.listingOption, null);
    assert.equal(item.listingKey, item.id);
  }
  const filteredParams = new URLSearchParams({ locale: "en", groupBy: "listing", limit: "24" });
  for (const value of [`category:${category.id}`, "opt.color:black", "opt.size:l"]) filteredParams.append("f", value);
  const response = await fetch(`${base}/store/search?${filteredParams}`);
  assert.equal(response.status, 200);
  const filtered = await response.json();
  assert.equal(filtered.total, 2);
  assert.deepEqual(filtered.items.map((item) => item.listingKey).sort(), sql.items.filter((item) => item.listingOption.valueCode === "black").map((item) => item.listingKey).sort());
  for (const item of filtered.items) {
    assert.equal(item.match.variantCount, 1);
    assert.deepEqual(item.match.optionValues, [{ optionCode: "color", valueCode: "black" }, { optionCode: "size", valueCode: "l" }]);
    assert.equal(item.defaultVariantId, null);
  }
  const color = indexed.facets.find((facet) => facet.key === "opt.color");
  assert.ok(color);
  assert.equal(color.counted, false);
  assert.ok(color.values.every((value) => value.count === null));
}
console.log(`split listings (${process.argv[3]}): 7 colour cards, 3 legacy products; identities agree`);
SPLIT
}

case "$mode" in
  on)
    # Enabling a feature (docs/deployment.md): the same FEATURES_ENABLED for the migration and the API, the migration first
    # (the API refuses to start while an enabled feature's migrations are missing).
    pnpm build
    FEATURES_ENABLED=example,blog,coupons node apps/api/dist/database/migrate.js
    tables="$(blog_tables)"
    echo "blog tables after the migration: $tables"
    [ "$tables" = "present present" ] || { echo "expected blog_post and its migrations table with the blog enabled" >&2; exit 1; }
    tables="$(coupon_tables)"
    echo "coupon tables after the migration: $tables"
    [ "$tables" = "present present" ] || { echo "expected the coupon tables and their migrations table with coupons enabled" >&2; exit 1; }
    [ "$(db_value "select count(*) from drizzle.__drizzle_migrations_feature_coupons")" = "1" ] \
      || { echo "expected the one coupons migration (0000_coupons) recorded" >&2; exit 1; }
    run_api "example,blog,coupons"
    body="$(curl -fsS "http://127.0.0.1:${port}/example/ping")"
    echo "example/ping -> $body"
    echo "$body" | grep -q '"feature":"example"' || { echo "expected the example feature route" >&2; exit 1; }
    config="$(curl -fsS "http://127.0.0.1:${port}/store/config")"
    echo "store/config -> $config"
    echo "$config" | grep -qF '"features":["blog","coupons","example"]' || { echo "expected the three enabled features in GET /store/config" >&2; exit 1; }
    expect_status 200 GET "/store/blog/posts?locale=uk"
    expect_status 200 GET "/store/blog/sitemap"
    expect_status 404 GET "/store/blog/posts/matrix-post?locale=uk"
    # Signed out, every admin route is 401; an unknown /admin path is 404, so this shows the routes exist and are guarded.
    for route in "${blog_admin_routes[@]}"; do
      expect_status 401 "${route%% *}" "${route#* }" -H 'X-Fluxkit-CSRF: 1'
    done
    # A viewer (catalog.read only) reads the list and is refused a write (catalog.write).
    jar="$(mktemp)"
    viewer_password="matrix-viewer-$(date +%s)-0123456789"
    ADMIN_PASSWORD="$viewer_password" node apps/api/dist/auth/create-admin.js --email matrix-viewer@fluxkit.test --role viewer
    expect_status 200 POST /admin/auth/login -c "$jar" -H 'Content-Type: application/json' -H 'X-Fluxkit-CSRF: 1' \
      --data "{\"email\":\"matrix-viewer@fluxkit.test\",\"password\":\"${viewer_password}\"}"
    expect_status 200 GET /admin/blog/posts -b "$jar"
    expect_status 403 POST /admin/blog/posts -b "$jar" -H 'Content-Type: application/json' -H 'X-Fluxkit-CSRF: 1' \
      --data '{"title":{"uk":"Matrix"}}'
    # The coupons: every admin route 401 signed out (it exists and is guarded); the viewer has no orders.read: 403.
    for route in "${coupon_admin_routes[@]}"; do
      expect_status 401 "${route%% *}" "${route#* }" -H 'X-Fluxkit-CSRF: 1'
    done
    expect_status 403 GET /admin/coupons -b "$jar"
    expect_status 403 POST /admin/coupons -b "$jar" -H 'Content-Type: application/json' -H 'X-Fluxkit-CSRF: 1' \
      --data '{"code":"MATRIX10","type":"percentage","basisPoints":1000,"scope":"order"}'
    rm -f "$jar"
    # The coupon store routes exist: a malformed code is 400 before any lookup (no cart needed); without the CSRF header 403.
    expect_status 400 PUT /store/cart/coupon -H 'Content-Type: application/json' -H 'X-Fluxkit-CSRF: 1' --data '{"code":"ab"}'
    expect_status 403 DELETE /store/cart/coupon
    ;;
  off)
    # The proof needs a database the blog and the coupons never touched (CI: a fresh service container).
    tables="$(blog_tables) $(coupon_tables)"
    [ "$tables" = "absent absent absent absent" ] \
      || { echo "run 'off' on a database never migrated with the blog or the coupons (found: $tables)" >&2; exit 1; }
    pnpm build
    FEATURES_ENABLED='' node apps/api/dist/database/migrate.js
    tables="$(blog_tables)"
    echo "blog tables after the migration: $tables"
    [ "$tables" = "absent absent" ] || { echo "the migration without the blog created its tables ($tables)" >&2; exit 1; }
    tables="$(coupon_tables)"
    echo "coupon tables after the migration: $tables"
    [ "$tables" = "absent absent" ] || { echo "the migration without the coupons created their tables ($tables)" >&2; exit 1; }
    run_api ""
    code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${port}/example/ping")"
    echo "example/ping -> HTTP $code"
    [ "$code" = "404" ] || { echo "expected 404 with the feature disabled" >&2; exit 1; }
    config="$(curl -fsS "http://127.0.0.1:${port}/store/config")"
    echo "store/config -> $config"
    echo "$config" | grep -qF '"features":[]' || { echo "expected no enabled feature in GET /store/config" >&2; exit 1; }
    for path in "${blog_store_paths[@]}"; do
      expect_status 404 GET "$path"
    done
    for route in "${blog_admin_routes[@]}"; do
      expect_status 404 "${route%% *}" "${route#* }" -H 'X-Fluxkit-CSRF: 1'
    done
    # The coupon routes answer like an unknown path, with a well-formed request (CSRF header, a valid code).
    for route in "${coupon_store_routes[@]}"; do
      expect_status 404 "${route%% *}" "${route#* }" -H 'Content-Type: application/json' -H 'X-Fluxkit-CSRF: 1' \
        --data '{"code":"MATRIX10"}'
    done
    for route in "${coupon_admin_routes[@]}"; do
      expect_status 404 "${route%% *}" "${route#* }" -H 'X-Fluxkit-CSRF: 1'
    done
    # Give the scheduler's first tick a moment to run before the tables are checked again.
    sleep 3
    tables="$(blog_tables)"
    echo "blog tables after the API ran: $tables"
    [ "$tables" = "absent absent" ] || { echo "the API without the blog created its tables ($tables)" >&2; exit 1; }
    tables="$(coupon_tables)"
    echo "coupon tables after the API ran: $tables"
    [ "$tables" = "absent absent" ] || { echo "the API without the coupons created their tables ($tables)" >&2; exit 1; }
    ;;
  deleted)
    [ "${CI:-}" = "true" ] || { echo "refusing to delete files outside CI (set CI=true on a throwaway copy)" >&2; exit 1; }
    # Before anything is deleted: the coupons' historical fixture places discounted orders with the feature on, reads them
    # with it off, and keeps its disposable database for the deleted build (discounts plan 13, PR 3). The manifest holds
    # throwaway test credentials and order tokens of that database only; it lives in a temporary directory.
    pnpm build
    history_dir="$(mktemp -d)"
    export DISCOUNT_HISTORY_MANIFEST="${history_dir}/discount-history.json"
    pnpm --filter @fluxkit/api exec vitest run src/test/feature-coupons/coupons-history.spec.ts
    [ -s "$DISCOUNT_HISTORY_MANIFEST" ] || { echo "the historical fixture wrote no manifest" >&2; exit 1; }
    # The coupons' down script goes with the package: keep a copy for README removal step 2 on the kept database below.
    coupons_down="${history_dir}/0000_coupons.down.sql"
    cp packages/features/coupons/drizzle/0000_coupons.down.sql "$coupons_down"
    # Each feature README's removal steps: the blog's package, its storefront and admin slices and their e2e files; the
    # coupons' package, its storefront slice (control-only) and admin slice, their e2e files and helper (the admin's SQL
    # and order helper) and its host specs. The storefront's second-stack helper (support/extra-stack.ts) is core: the cash on
    # delivery spec uses it too. Nothing else of the template may need them. (Its helper methods in apps/storefront/e2e/support/api.ts
    # are part of a shared file: README removal step 3 deletes them by hand; left in place they call only the API.)
    rm -rf packages/features/_example packages/features/blog packages/features/coupons \
      "apps/storefront/src/app/[locale]/(feature-blog)" apps/admin/src/features/blog \
      apps/storefront/e2e/tests/blog.e2e.ts apps/storefront/e2e/tests/blog-off.e2e.ts apps/admin/e2e/tests/blog.e2e.ts \
      "apps/storefront/src/app/[locale]/(feature-coupons)" \
      apps/storefront/e2e/tests/coupons.e2e.ts apps/storefront/e2e/tests/coupons-off.e2e.ts \
      apps/api/src/test/feature-coupons \
      apps/admin/src/features/coupons apps/admin/e2e/tests/coupons.e2e.ts apps/admin/e2e/support/coupons.ts \
      apps/admin/e2e/tests/features-combined.e2e.ts
    # The build above (for the historical fixture) left Next's generated route types in apps/storefront/.next; they still
    # name the deleted slices' pages and would fail the storefront typecheck, so the stale build output goes too.
    rm -rf apps/storefront/.next
    pnpm install --no-frozen-lockfile
    # The install rewrote pnpm-lock.yaml after the history spec above ran Vitest. Vitest 5 clears its shared fs module cache
    # (node_modules/.vitest-cache) when the lockfile hash differs from the one it recorded, and the parallel `pnpm test`
    # below would have every package's run remove the same directory at once (ENOTEMPTY, a random package fails).
    # Removing it here leaves no recorded hash, so each run only writes a fresh one.
    rm -rf node_modules/.vitest-cache
    # The storefront's registry comes from the slices on disk (its prebuild, pretypecheck and pretest below run this too).
    node scripts/generate-feature-registry.mjs
    # A missing or foreign file must fail too: `! grep` alone would pass on grep's "no such file" exit code.
    grep -q "generatedFeatures" apps/storefront/src/features/registry.generated.ts \
      || { echo "the storefront registry was not generated" >&2; exit 1; }
    ! grep -qi "blog" apps/storefront/src/features/registry.generated.ts \
      || { echo "the generated storefront registry still names the blog" >&2; cat apps/storefront/src/features/registry.generated.ts >&2; exit 1; }
    ! grep -qi "coupon" apps/storefront/src/features/registry.generated.ts \
      || { echo "the generated storefront registry still names the coupons" >&2; exit 1; }
    # The controls entry (discounts plan 4.1) is written next to it: present, and without any slice's import.
    grep -q "generatedControls" apps/storefront/src/features/controls.generated.tsx \
      || { echo "the storefront controls entry was not generated" >&2; exit 1; }
    ! grep -q "import(" apps/storefront/src/features/controls.generated.tsx \
      || { echo "the generated storefront controls entry still imports a slice" >&2; cat apps/storefront/src/features/controls.generated.tsx >&2; exit 1; }
    pnpm lint
    pnpm typecheck
    pnpm check:boundaries
    pnpm test
    # The admin finds its slices with a glob at build time (no generated registry file): the admin built by `pnpm test`
    # must name neither feature (no route, entry, message or discount-source link).
    [ -f apps/admin/dist/index.html ] || { echo "the admin was not built" >&2; exit 1; }
    ! grep -rqE "features\.(blog|coupons)\.|/features/(blog|coupons)" apps/admin/dist/assets \
      || { echo "the built admin still names the blog or the coupons" >&2; exit 1; }
    # Coupons README removal step 2 on the kept database: the definitions go, the order history (core tables) stays.
    run_history_down "$coupons_down"
    # The discounted history, read by this build without the coupons code and their tables (core only; asserts the down
    # script's effect, drops the kept database).
    pnpm --filter @fluxkit/api exec vitest run -c vitest.history.config.ts
    rm -rf "$history_dir"
    ;;
  providers-*)
    # shellcheck source=scripts/feature-matrix-providers.sh
    . "$(dirname "${BASH_SOURCE[0]}")/feature-matrix-providers.sh"
    run_provider_mode
    ;;
  payment-cod-*)
    # shellcheck source=scripts/feature-matrix-cod.sh
    . "$(dirname "${BASH_SOURCE[0]}")/feature-matrix-cod.sh"
    run_cod_mode
    ;;
  search-off)
    # The commands run from the built output without the root .env (like run_api): only the variables set here count.
    pnpm build
    node apps/api/dist/database/migrate.js
    before="$(search_rows)"
    echo "search tables before: $before"
    # The seed writes the test fixture catalog through the same services as the admin API (marks would happen here).
    SEARCH_ENABLED=false node apps/api/dist/seed/seed.js --dataset test
    MATRIX_SEARCH_ENABLED=false run_api "" "" "none" ""
    grep -F "Search: disabled" /tmp/fluxkit-matrix-api.log \
      || { echo "expected the search module to report disabled" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    config="$(curl -fsS "http://127.0.0.1:${port}/store/config")"
    echo "store/config -> $config"
    echo "$config" | grep -q '"search":false' || { echo "expected search false with SEARCH_ENABLED=false" >&2; exit 1; }
    for path in "/store/search?q=shirt" "/store/search/suggest?q=sh" "/admin/search/status" "/admin/search/synonyms"; do
      code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${port}${path}")"
      echo "$path -> HTTP $code"
      [ "$code" = "404" ] || { echo "expected 404 on $path with search off" >&2; exit 1; }
    done
    assert_split_listings sql
    # Give the scheduler's first tick (jobs 13 and 14 included) a moment to run.
    sleep 3
    after="$(search_rows)"
    echo "search tables after seed and API: $after"
    [ "$after" = "$before" ] || { echo "search off must not write the search tables ($before -> $after)" >&2; exit 1; }
    ;;
  search-on)
    # An engine address nothing listens on and an invented key: the API must start without calling the engine.
    invented_key="matrix-invented-search-key-$(date +%s)"
    MEILI_URL=http://127.0.0.1:9 MEILI_API_KEY="$invented_key" MEILI_INDEX_PREFIX=matrix_ \
      MATRIX_SEARCH_ENABLED=true run_api "" "" "none" ""
    grep -F "Search: enabled (matrix_)" /tmp/fluxkit-matrix-api.log \
      || { echo "expected the search module to report enabled" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    config="$(curl -fsS "http://127.0.0.1:${port}/store/config")"
    echo "store/config -> $config"
    echo "$config" | grep -q '"search":true' || { echo "expected search true with SEARCH_ENABLED=true" >&2; exit 1; }
    ! grep -qF "$invented_key" /tmp/fluxkit-matrix-api.log \
      || { echo "the API log contains the search key" >&2; exit 1; }
    stop_api

    # The real engine: a key scoped to a fresh prefix, as an operator creates it (README, Catalog search).
    prefix="matrix$(date +%s)_"
    key_json="$(meili_master POST /keys "{\"description\":\"feature matrix\",\"indexes\":[\"${prefix}*\"],\"expiresAt\":null,\"actions\":[\"search\",\"documents.add\",\"documents.delete\",\"indexes.create\",\"indexes.delete\",\"indexes.swap\",\"settings.update\",\"settings.get\",\"tasks.get\",\"tasks.delete\",\"stats.get\"]}")"
    scoped_key="$(printf '%s' "$key_json" | node -e 'let t="";process.stdin.on("data",(c)=>{t+=c}).on("end",()=>{process.stdout.write(JSON.parse(t).key)})')"
    key_uid="$(printf '%s' "$key_json" | node -e 'let t="";process.stdin.on("data",(c)=>{t+=c}).on("end",()=>{process.stdout.write(JSON.parse(t).uid)})')"
    cleanup_search() {
      stop_api
      meili_master DELETE "/keys/${key_uid}" > /dev/null || true
      for uid in $(meili_master GET "/indexes?limit=1000" | node -e 'let t="";process.stdin.on("data",(c)=>{t+=c}).on("end",()=>{for(const i of JSON.parse(t).results){if(i.uid.startsWith(process.argv[1]))console.log(i.uid)}})' "$prefix"); do
        meili_master DELETE "/indexes/${uid}" > /dev/null || true
      done
    }
    trap cleanup_search EXIT
    export SEARCH_ENABLED=true MEILI_API_KEY="$scoped_key" MEILI_INDEX_PREFIX="$prefix"
    node apps/api/dist/database/migrate.js
    # The test fixture dataset (`pnpm seed:test`): the checks below look for its screwdriver and its wrench/spanner group.
    node apps/api/dist/seed/seed.js --dataset test
    marked="$(search_rows)"
    echo "search tables after the seed: $marked"
    case "$marked" in
      "queue=0 "*) echo "expected the seed's catalog writes to mark products for the index" >&2; exit 1 ;;
    esac
    case "$marked" in
      *" synonyms=0") echo "expected the seed to write the demo synonym groups with search on" >&2; exit 1 ;;
    esac
    node apps/api/dist/search/reindex.js
    drained="$(search_rows)"
    echo "search tables after search:reindex: $drained"
    case "$drained" in
      "queue=0 "*) ;;
      *) echo "expected search:reindex to drain the queue" >&2; exit 1 ;;
    esac
    MATRIX_SEARCH_ENABLED=true run_api "" "" "none" ""
    trap cleanup_search EXIT
    assert_split_listings search
    results="$(curl -fsS "http://127.0.0.1:${port}/store/search?q=screwdriver&locale=en")"
    echo "store/search?q=screwdriver -> $results"
    echo "$results" | grep -q '"title":"Demo Screwdriver"' \
      || { echo "expected the seeded screwdriver in the search results" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    # A word the shopper did not finish, sent from the results page (Enter): the prefix pass finds it (ADR 0037).
    partial="$(curl -fsS "http://127.0.0.1:${port}/store/search?q=screw&locale=en")"
    echo "store/search?q=screw -> $partial"
    echo "$partial" | grep -q '"title":"Demo Screwdriver"' \
      || { echo "expected the seeded screwdriver for the partial word 'screw'" >&2; exit 1; }
    echo "$partial" | grep -q '"relaxed":true' \
      || { echo "expected the partial word to be answered by the relaxed pass" >&2; exit 1; }
    # A demo synonym group of the seed (wrench/spanner), applied by search:reindex: a word no product has finds the wrench.
    synonym="$(curl -fsS "http://127.0.0.1:${port}/store/search?q=spanner&locale=en")"
    echo "store/search?q=spanner -> $synonym"
    echo "$synonym" | grep -q '"title":"Demo Adjustable Wrench"' \
      || { echo "expected the seeded synonym group wrench/spanner to find the wrench" >&2; exit 1; }
    suggestions="$(curl -fsS "http://127.0.0.1:${port}/store/search/suggest?q=screw&locale=en")"
    echo "store/search/suggest?q=screw -> $suggestions"
    echo "$suggestions" | grep -q '"title":"Demo Screwdriver"' \
      || { echo "expected the seeded screwdriver among the suggestions" >&2; exit 1; }
    ! grep -qF "$scoped_key" /tmp/fluxkit-matrix-api.log \
      || { echo "the API log contains the search key" >&2; exit 1; }
    ;;
  *)
    echo "unknown mode: $mode" >&2
    exit 2
    ;;
esac
echo "feature/provider matrix '$mode': OK"
