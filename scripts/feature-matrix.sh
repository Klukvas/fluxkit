#!/usr/bin/env bash
# Feature and provider matrix (AGENTS.md section 18).
# Usage: scripts/feature-matrix.sh on|off|deleted|providers-on|providers-off|providers-deleted|providers-nova-post|providers-email-fake|providers-email-none|providers-email-resend|providers-email-brevo|providers-email-failover|providers-email-failover-exhausted|providers-email-failover-pinned|providers-email-suppression|providers-payment-fake|providers-payment-none|providers-payment-monobank|providers-payment-liqpay|providers-payment-wayforpay|search-on|search-off|
#   on      build, migrate and start the API with FEATURES_ENABLED=example,blog: expect /health, /example/ping, the blog's
#           table and migrations table, `features` ["blog","example"] in GET /store/config, the blog's store routes (200, an
#           unknown post 404) and its admin routes with their permissions (every one 401 signed out, where an unknown /admin
#           path is 404; a viewer reads the list 200 and is refused a write 403)
#   off     build, migrate and start the API with no features on a database never migrated with the blog: expect /health, 404
#           on /example/ping and on every blog route (store and admin), no feature in `features`, and neither the `blog_post`
#           table nor `drizzle.__drizzle_migrations_feature_blog` after the migration and after the API ran (no DB side effects)
#   deleted remove the feature packages (packages/features/_example and blog) with the blog's storefront and admin slices and
#           e2e files (the blog README's removal steps), reinstall, generate the storefront registry again (it must name no
#           blog), then lint, typecheck, boundaries and tests (which build every app) must pass (destructive: CI only)
# No mode deletes the features AND the providers: the table guard of apps/api/src/privacy/inventory/source-guards.spec.ts
# needs files in at least one of the two roots to be a real scan.
# The provider modes do the same for the test-only shipping provider packages/providers/_fake (ADR 0029 decision 8). Their
# observable is the line the provider registry logs at startup, "Shipping providers loaded: <codes|none>": it needs no route
# and so no new public contract.
#   providers-on      build, start the API with SHIPPING_PROVIDERS_ENABLED=fake, expect the log line to name fake
#   providers-off     build, start the API with no providers, expect "none" and no mention of fake
#   providers-deleted remove packages/providers/_fake, _fake-email, _fake-payment, nova-post, resend, brevo, monobank,
#                     liqpay and wayforpay, reinstall, then lint, typecheck, boundaries and tests must pass, and an API told
#                     to load fake or nova_post (shipping), or started with EMAIL_PROVIDER=fake or EMAIL_PROVIDER=resend, or
#                     with PAYMENT_PROVIDERS_ENABLED=fake, monobank, liqpay or wayforpay, must refuse to start, loudly
#                     (destructive: CI only)
#   providers-nova-post build; an API with SHIPPING_PROVIDERS_ENABLED=nova_post and no NOVA_POST_API_KEY must refuse to
#                     start naming the variable; with an invented key it must start and report nova_post, never print the
#                     key, and send nothing to Nova Post at startup (the JWT is fetched on first use): the API runs with a
#                     preloaded fetch wrapper that logs and refuses any request to a Nova Post host, and the log must show
#                     the wrapper active and no such request
# The email provider (ADR 0031 decision 4) has the same kind of observable, "Email provider loaded: <code|none>", and the
# public flag `emailDelivery` of GET /store/config:
#   providers-email-none start the API without EMAIL_PROVIDER (none), expect "none", emailDelivery false and no mention of fake
#   providers-email-fake start the API with EMAIL_PROVIDER=fake (and EMAIL_FROM, STOREFRONT_PUBLIC_URL), expect "fake" and
#                     emailDelivery true
#   providers-email-brevo same startup/no-network checks as Resend, with BREVO_API_KEY.
#   providers-email-resend build; an API with EMAIL_PROVIDER=resend and no RESEND_API_KEY must refuse to start naming the
#                     variable; with an invented key it must start, report resend and emailDelivery true, never print the
#                     key, and send nothing to Resend at startup: the API runs with a preloaded fetch wrapper that logs and
#                     refuses any request to a *.resend.com host, and the log must show the wrapper active and no such
#                     request (run it on a database without queued mail: job 9 would otherwise try to send it)
# The payment providers (ADR 0032 decision 3) have the observable "Payment providers loaded: <codes|none>" and the public flag
# `onlinePayment` of GET /store/config (true when any provider is enabled):
#   providers-payment-none start the API without PAYMENT_PROVIDERS_ENABLED, expect "none", onlinePayment false and no
#                     mention of fake
#   providers-payment-fake start the API with PAYMENT_PROVIDERS_ENABLED=fake, expect "fake" and onlinePayment true
#   providers-payment-monobank build; an API with PAYMENT_PROVIDERS_ENABLED=monobank and no MONOBANK_TOKEN must refuse to
#                     start naming the variable; with an invented token it must start, report monobank and onlinePayment
#                     true, never print the token, and send nothing to Monobank at startup (the webhook key is fetched on
#                     the first webhook): the API runs with a preloaded fetch wrapper that logs and refuses any request to
#                     a *.monobank.ua host, and the log must show the wrapper active and no such request
#   providers-payment-liqpay build; an API with PAYMENT_PROVIDERS_ENABLED=liqpay and no LIQPAY_* keys must refuse to start
#                     naming the variable; with invented keys it must start, report liqpay and onlinePayment true, never
#                     print the keys, and send nothing to LiqPay at startup (create is local; status/refund call on demand):
#                     the API runs with a preloaded fetch wrapper that logs and refuses any request to www.liqpay.ua /
#                     liqpay.ua, and the log must show the wrapper active and no such request
#   providers-payment-wayforpay build; ADR 0062 section 7 (stub-tested only; live activation blocked pending S1). An API
#                     with PAYMENT_PROVIDERS_ENABLED=wayforpay missing WAYFORPAY_MERCHANT_ACCOUNT, then missing
#                     WAYFORPAY_SECRET_KEY, must refuse to start naming that variable; SHOP_CURRENCY=USD must refuse (UAH
#                     only); NODE_ENV=production must refuse it as stub-only. With invented credentials it must start, report
#                     wayforpay and the code-only warning wayforpay_stub_only, keep onlinePayment false (never an active
#                     provider), never print the credentials and send nothing to a wayforpay.com host (a preloaded fetch
#                     wrapper logs and refuses any such request); next to liqpay both load and onlinePayment is true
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

mode="${1:?usage: scripts/feature-matrix.sh on|off|deleted|providers-on|providers-off|providers-deleted|providers-nova-post|providers-email-fake|providers-email-none|providers-email-resend|providers-email-brevo|providers-payment-fake|providers-payment-none|providers-payment-monobank|providers-payment-liqpay|providers-payment-wayforpay|search-on|search-off}"
: "${DATABASE_URL:?DATABASE_URL must be set}"
port="${MATRIX_PORT:-3999}"
# The API refuses to start without it (ADR 0023); this one is throwaway and only lives in the process started below.
export ORDER_TOKEN_SECRET="${ORDER_TOKEN_SECRET:-feature-matrix-throwaway-secret-0123456789}"

# Rows in the three search tables of migration 0010 (queue, index state, synonyms), read with the API package's pg.
search_rows() {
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

# One value from the database (the first column of the first row), read with the API package's pg: db_value "<sql>".
db_value() {
  pnpm --silent --filter @fluxkit/api exec node --input-type=module -e '
import pg from "pg";
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const { rows } = await client.query(process.argv[1]);
console.log(String(Object.values(rows[0])[0]));
await client.end();
' "$1" | tail -n 1
}

# "<blog_post> <the blog's migrations table>", each "present" or "absent".
blog_tables() {
  db_value "select concat_ws(' ',
    case when to_regclass('public.blog_post') is null then 'absent' else 'present' end,
    case when to_regclass('drizzle.__drizzle_migrations_feature_blog') is null then 'absent' else 'present' end)"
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
    FEATURES_ENABLED=example,blog node apps/api/dist/database/migrate.js
    tables="$(blog_tables)"
    echo "blog tables after the migration: $tables"
    [ "$tables" = "present present" ] || { echo "expected blog_post and its migrations table with the blog enabled" >&2; exit 1; }
    run_api "example,blog"
    body="$(curl -fsS "http://127.0.0.1:${port}/example/ping")"
    echo "example/ping -> $body"
    echo "$body" | grep -q '"feature":"example"' || { echo "expected the example feature route" >&2; exit 1; }
    config="$(curl -fsS "http://127.0.0.1:${port}/store/config")"
    echo "store/config -> $config"
    echo "$config" | grep -qF '"features":["blog","example"]' || { echo "expected both enabled features in GET /store/config" >&2; exit 1; }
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
    rm -f "$jar"
    ;;
  off)
    # The proof needs a database the blog never touched (CI: a fresh service container).
    tables="$(blog_tables)"
    [ "$tables" = "absent absent" ] || { echo "run 'off' on a database never migrated with the blog (found: $tables)" >&2; exit 1; }
    pnpm build
    FEATURES_ENABLED='' node apps/api/dist/database/migrate.js
    tables="$(blog_tables)"
    echo "blog tables after the migration: $tables"
    [ "$tables" = "absent absent" ] || { echo "the migration without the blog created its tables ($tables)" >&2; exit 1; }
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
    # Give the scheduler's first tick a moment to run before the tables are checked again.
    sleep 3
    tables="$(blog_tables)"
    echo "blog tables after the API ran: $tables"
    [ "$tables" = "absent absent" ] || { echo "the API without the blog created its tables ($tables)" >&2; exit 1; }
    ;;
  deleted)
    [ "${CI:-}" = "true" ] || { echo "refusing to delete files outside CI (set CI=true on a throwaway copy)" >&2; exit 1; }
    # The blog README's removal steps: the package, its storefront and admin slices and their e2e files. Nothing else of the
    # template may need them.
    rm -rf packages/features/_example packages/features/blog \
      "apps/storefront/src/app/[locale]/(feature-blog)" apps/admin/src/features/blog \
      apps/storefront/e2e/tests/blog.e2e.ts apps/storefront/e2e/tests/blog-off.e2e.ts apps/admin/e2e/tests/blog.e2e.ts
    pnpm install --no-frozen-lockfile
    # The storefront's registry comes from the slices on disk (its prebuild, pretypecheck and pretest below run this too).
    node scripts/generate-feature-registry.mjs
    # A missing or foreign file must fail too: `! grep` alone would pass on grep's "no such file" exit code.
    grep -q "generatedFeatures" apps/storefront/src/features/registry.generated.ts \
      || { echo "the storefront registry was not generated" >&2; exit 1; }
    ! grep -qi "blog" apps/storefront/src/features/registry.generated.ts \
      || { echo "the generated storefront registry still names the blog" >&2; cat apps/storefront/src/features/registry.generated.ts >&2; exit 1; }
    pnpm lint
    pnpm typecheck
    pnpm check:boundaries
    pnpm test
    ;;
  providers-on)
    run_api "" "fake"
    grep -F "Shipping providers loaded: fake" /tmp/fluxkit-matrix-api.log \
      || { echo "expected the registry to report the fake provider" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    ;;
  providers-off)
    run_api "" ""
    grep -F "Shipping providers loaded: none" /tmp/fluxkit-matrix-api.log \
      || { echo "expected the registry to report no provider" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    ! grep -qi "fake" /tmp/fluxkit-matrix-api.log \
      || { echo "the fake provider must leave no trace when it is not enabled" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    ;;
  providers-deleted)
    [ "${CI:-}" = "true" ] || { echo "refusing to delete files outside CI (set CI=true on a throwaway copy)" >&2; exit 1; }
    rm -rf packages/providers/_fake packages/providers/_fake-email packages/providers/_fake-payment packages/providers/nova-post packages/providers/resend packages/providers/brevo packages/providers/monobank packages/providers/liqpay packages/providers/wayforpay
    pnpm install --no-frozen-lockfile
    pnpm lint
    pnpm typecheck
    pnpm check:boundaries
    pnpm test
    # A provider that is enabled but gone must stop the startup, not be skipped. The check runs before any connection.
    for code in fake nova_post; do
      if SHIPPING_PROVIDERS_ENABLED="$code" NOVA_POST_API_KEY=matrix-invented-key-0000000000000000 PORT="$port" \
        timeout 60 node apps/api/dist/main.js > /tmp/fluxkit-matrix-api.log 2>&1; then
        echo "the API started although the enabled $code provider is deleted" >&2
        exit 1
      fi
      grep -F "Shipping provider \"$code\" is enabled" /tmp/fluxkit-matrix-api.log \
        || { echo "expected a loud startup error naming the missing provider $code" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    done
    # The same for the email providers: the one EMAIL_PROVIDER names is gone.
    for code in fake resend brevo; do
      if EMAIL_PROVIDER="$code" EMAIL_FROM="Fluxkit Demo Shop <shop@mail.example>" STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 \
        RESEND_API_KEY=re_matrix_invented_key_0000000000 PORT="$port" \
        timeout 60 node apps/api/dist/main.js > /tmp/fluxkit-matrix-api.log 2>&1; then
        echo "the API started although the selected email provider $code is deleted" >&2
        exit 1
      fi
      grep -F "Email provider \"$code\" is enabled in EMAIL_PROVIDER" /tmp/fluxkit-matrix-api.log \
        || { echo "expected a loud startup error naming the missing email provider $code" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    done
    # And for the payment providers: an enabled one that is gone stops the startup.
    for code in fake monobank liqpay wayforpay; do
      if PAYMENT_PROVIDERS_ENABLED="$code" MONOBANK_TOKEN=matrix-invented-monobank-token-0000000000 \
        LIQPAY_PUBLIC_KEY=matrixpk LIQPAY_PRIVATE_KEY=matrixsk \
        WAYFORPAY_MERCHANT_ACCOUNT=matrix-merchant-0000 WAYFORPAY_SECRET_KEY=matrix-secret-0000000000 PORT="$port" \
        timeout 60 node apps/api/dist/main.js > /tmp/fluxkit-matrix-api.log 2>&1; then
        echo "the API started although the enabled payment provider $code is deleted" >&2
        exit 1
      fi
      grep -F "Payment provider \"$code\" is enabled in PAYMENT_PROVIDERS_ENABLED" /tmp/fluxkit-matrix-api.log \
        || { echo "expected a loud startup error naming the missing payment provider $code" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    done
    ;;
  providers-nova-post)
    pnpm build
    # Without the key: a loud refusal that names the variable, before anything listens.
    if env -u NOVA_POST_API_KEY SHIPPING_PROVIDERS_ENABLED=nova_post PORT="$port" \
      timeout 60 node apps/api/dist/main.js > /tmp/fluxkit-matrix-api.log 2>&1; then
      echo "the API started with nova_post enabled and no NOVA_POST_API_KEY" >&2
      exit 1
    fi
    grep -F "NOVA_POST_API_KEY is required" /tmp/fluxkit-matrix-api.log \
      || { echo "expected a startup error naming NOVA_POST_API_KEY" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    # With an invented key: it starts, reports nova_post and the sandbox, never prints the key. No call is made at startup:
    # a preloaded wrapper of fetch (the plugin's only way to the network) logs and refuses any request to a Nova Post host.
    guard_dir="$(mktemp -d)"
    cat > "$guard_dir/no-nova-post.mjs" <<'GUARD'
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const host = new URL(url).hostname;
  if (host.endsWith("novapost.com")) {
    console.log(`matrix-guard: refused a request to ${host}`);
    return Promise.reject(new TypeError("matrix-guard: no Nova Post request at startup"));
  }
  return realFetch(input, init);
};
console.log("matrix-guard: active");
GUARD
    invented_key="matrix-invented-key-$(date +%s)-0000000000"
    NOVA_POST_API_KEY="$invented_key" MATRIX_NODE_IMPORT="$guard_dir/no-nova-post.mjs" run_api "" "nova_post"
    # Give anything started in the background at boot a moment to run before the log is read.
    sleep 3
    grep -F "Shipping providers loaded: nova_post" /tmp/fluxkit-matrix-api.log \
      || { echo "expected the registry to report nova_post" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    grep -F "Nova Post environment: sandbox" /tmp/fluxkit-matrix-api.log \
      || { echo "expected the sandbox environment by default" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    ! grep -qF "$invented_key" /tmp/fluxkit-matrix-api.log \
      || { echo "the API log contains the Nova Post key" >&2; exit 1; }
    grep -F "matrix-guard: active" /tmp/fluxkit-matrix-api.log \
      || { echo "the fetch wrapper was not loaded into the API" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    ! grep -F "matrix-guard: refused" /tmp/fluxkit-matrix-api.log \
      || { echo "the API sent a request to Nova Post at startup" >&2; exit 1; }
    rm -rf "$guard_dir"
    ;;
  providers-email-failover|providers-email-failover-exhausted|providers-email-failover-pinned|providers-email-suppression)
    # Explicit NODE_ENV=test fixtures mount two independent authenticated in-process provider modules.
    # Every send stays inside the fixture; these modes never load real provider credentials or call remote HTTP.
    pnpm build
    case "$mode" in
      providers-email-failover) pattern="advances after proven|deferred B|single recovery probe" ;;
      providers-email-failover-exhausted) pattern="exhausted routes" ;;
      providers-email-failover-pinned) pattern="ambiguous acceptance|never advances" ;;
      providers-email-suppression) pattern="shared suppression again" ;;
    esac
    NODE_ENV=test pnpm --filter @fluxkit/api exec vitest run src/email/outbox/email-fallback.spec.ts --testNamePattern "$pattern"
    ;;
  providers-email-none)
    run_api "" "" "none"
    expect_status 404 POST /webhooks/email/resend -H 'Content-Type: application/json' -d '{}'
    expect_status 404 POST /webhooks/email/brevo -H 'Content-Type: application/json' -d '{}'
    grep -F "Email provider loaded: none" /tmp/fluxkit-matrix-api.log \
      || { echo "expected the email registry to report no provider" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    ! grep -qi "fake" /tmp/fluxkit-matrix-api.log \
      || { echo "the fake email provider must leave no trace when EMAIL_PROVIDER is none" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    config="$(curl -fsS "http://127.0.0.1:${port}/store/config")"
    echo "store/config -> $config"
    echo "$config" | grep -q '"emailDelivery":false' || { echo "expected emailDelivery false with no email provider" >&2; exit 1; }
    ;;
  providers-email-fake)
    EMAIL_FROM="Fluxkit Demo Shop <shop@mail.example>" STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 run_api "" "" "fake"
    grep -F "Email provider loaded: fake" /tmp/fluxkit-matrix-api.log \
      || { echo "expected the email registry to report the fake provider" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    config="$(curl -fsS "http://127.0.0.1:${port}/store/config")"
    echo "store/config -> $config"
    echo "$config" | grep -q '"emailDelivery":true' || { echo "expected emailDelivery true with the email provider loaded" >&2; exit 1; }
    ;;
  providers-email-resend)
    pnpm build
    # Without the key: a loud refusal that names the variable, before anything listens.
    if env -u RESEND_API_KEY EMAIL_PROVIDER=resend EMAIL_FROM="Fluxkit Demo Shop <shop@mail.example>" \
      STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 PORT="$port" \
      timeout 60 node apps/api/dist/main.js > /tmp/fluxkit-matrix-api.log 2>&1; then
      echo "the API started with EMAIL_PROVIDER=resend and no RESEND_API_KEY" >&2
      exit 1
    fi
    grep -F "RESEND_API_KEY is required when EMAIL_PROVIDER=resend" /tmp/fluxkit-matrix-api.log \
      || { echo "expected a startup error naming RESEND_API_KEY" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    # With an invented key: it starts, reports resend, never prints the key. No call is made at startup: a preloaded
    # wrapper of fetch (the plugin's only way to the network) logs and refuses any request to a Resend host.
    guard_dir="$(mktemp -d)"
    cat > "$guard_dir/no-resend.mjs" <<'GUARD'
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const host = new URL(url).hostname;
  if (host === "resend.com" || host.endsWith(".resend.com")) {
    console.log(`matrix-guard: refused a request to ${host}`);
    return Promise.reject(new TypeError("matrix-guard: no Resend request at startup"));
  }
  return realFetch(input, init);
};
console.log("matrix-guard: active");
GUARD
    invented_key="re_matrix_invented_$(date +%s)_0000000000"
    RESEND_API_KEY="$invented_key" EMAIL_FROM="Fluxkit Demo Shop <shop@mail.example>" \
      STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 RESEND_WEBHOOK_SECRET= BREVO_WEBHOOK_SECRET= MATRIX_NODE_IMPORT="$guard_dir/no-resend.mjs" run_api "" "" "resend"
    expect_status 404 POST /webhooks/email/resend -H 'Content-Type: application/json' -d '{}'
    expect_status 404 POST /webhooks/email/brevo -H 'Content-Type: application/json' -d '{}'
    # Give anything started in the background at boot (the scheduler's first tick) a moment to run.
    sleep 3
    grep -F "Email provider loaded: resend" /tmp/fluxkit-matrix-api.log \
      || { echo "expected the email registry to report resend" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    config="$(curl -fsS "http://127.0.0.1:${port}/store/config")"
    echo "store/config -> $config"
    echo "$config" | grep -q '"emailDelivery":true' || { echo "expected emailDelivery true with resend loaded" >&2; exit 1; }
    ! grep -qF "$invented_key" /tmp/fluxkit-matrix-api.log \
      || { echo "the API log contains the Resend key" >&2; exit 1; }
    grep -F "matrix-guard: active" /tmp/fluxkit-matrix-api.log \
      || { echo "the fetch wrapper was not loaded into the API" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    ! grep -F "matrix-guard: refused" /tmp/fluxkit-matrix-api.log \
      || { echo "the API sent a request to Resend at startup" >&2; exit 1; }
    stop_api
    RESEND_API_KEY="$invented_key" RESEND_WEBHOOK_SECRET="whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw" \
      EMAIL_FROM="Fluxkit Demo Shop <shop@mail.example>" STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 \
      MATRIX_NODE_IMPORT="$guard_dir/no-resend.mjs" run_api "" "" "resend"
    node --input-type=module - "$port" "resend" <<'EMAIL_WEBHOOK'
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
const [port, provider] = process.argv.slice(2);
const body = provider === "resend" ? '{"type":"email.delivered"}' : '{"event":"delivered"}';
const headers = {"content-type": "application/json"};
if (provider === "resend") {
  const id = "msg_matrix_authenticated";
  const timestamp = String(Math.floor(Date.now()/1000));
  const signature = createHmac("sha256", Buffer.from("MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "base64"))
    .update(`${id}.${timestamp}.${body}`).digest("base64");
  Object.assign(headers, {"svix-id": id, "svix-timestamp": timestamp, "svix-signature": `v1,${signature}`});
} else headers.authorization = "Bearer matrix_webhook_public_test_token_01234567890123456789";
const url = `http://127.0.0.1:${port}/webhooks/email/${provider}`;
const result = await fetch(url, {method:"POST", headers, body});
assert.equal(result.status, 204, await result.text());
const rejected = await fetch(url, {method:"POST", headers:{"content-type":"application/json"}, body});
assert.equal(rejected.status, 401);
console.log(`${provider} authenticated ignored webhook -> 204; missing auth -> 401`);
EMAIL_WEBHOOK
    rm -rf "$guard_dir"
    ;;
  providers-email-brevo)
    pnpm build
    # Without the key: a loud refusal that names the variable, before anything listens.
    if env -u BREVO_API_KEY EMAIL_PROVIDER=brevo EMAIL_FROM="Fluxkit Demo Shop <shop@mail.example>" \
      STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 PORT="$port" \
      timeout 60 node apps/api/dist/main.js > /tmp/fluxkit-matrix-api.log 2>&1; then
      echo "the API started with EMAIL_PROVIDER=brevo and no BREVO_API_KEY" >&2
      exit 1
    fi
    grep -F "BREVO_API_KEY is required when EMAIL_PROVIDER=brevo" /tmp/fluxkit-matrix-api.log \
      || { echo "expected a startup error naming BREVO_API_KEY" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    # With an invented key: it starts, reports brevo, never prints the key. No call is made at startup: a preloaded
    # wrapper of fetch (the plugin's only way to the network) logs and refuses any request to a Brevo host.
    guard_dir="$(mktemp -d)"
    cat > "$guard_dir/no-brevo.mjs" <<'GUARD'
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const host = new URL(url).hostname;
  if (host === "brevo.com" || host.endsWith(".brevo.com")) {
    console.log(`matrix-guard: refused a request to ${host}`);
    return Promise.reject(new TypeError("matrix-guard: no Brevo request at startup"));
  }
  return realFetch(input, init);
};
console.log("matrix-guard: active");
GUARD
    invented_key="matrix_invented_$(date +%s)_0000000000"
    BREVO_API_KEY="$invented_key" EMAIL_FROM="Fluxkit Demo Shop <shop@mail.example>" \
      STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 RESEND_WEBHOOK_SECRET= BREVO_WEBHOOK_SECRET= MATRIX_NODE_IMPORT="$guard_dir/no-brevo.mjs" run_api "" "" "brevo"
    expect_status 404 POST /webhooks/email/resend -H 'Content-Type: application/json' -d '{}'
    expect_status 404 POST /webhooks/email/brevo -H 'Content-Type: application/json' -d '{}'
    # Give anything started in the background at boot (the scheduler's first tick) a moment to run.
    sleep 3
    grep -F "Email provider loaded: brevo" /tmp/fluxkit-matrix-api.log \
      || { echo "expected the email registry to report brevo" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    config="$(curl -fsS "http://127.0.0.1:${port}/store/config")"
    echo "store/config -> $config"
    echo "$config" | grep -q '"emailDelivery":true' || { echo "expected emailDelivery true with brevo loaded" >&2; exit 1; }
    ! grep -qF "$invented_key" /tmp/fluxkit-matrix-api.log \
      || { echo "the API log contains the Brevo key" >&2; exit 1; }
    grep -F "matrix-guard: active" /tmp/fluxkit-matrix-api.log \
      || { echo "the fetch wrapper was not loaded into the API" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    ! grep -F "matrix-guard: refused" /tmp/fluxkit-matrix-api.log \
      || { echo "the API sent a request to Brevo at startup" >&2; exit 1; }
    stop_api
    BREVO_API_KEY="$invented_key" BREVO_WEBHOOK_SECRET="matrix_webhook_public_test_token_01234567890123456789" \
      EMAIL_FROM="Fluxkit Demo Shop <shop@mail.example>" STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 \
      MATRIX_NODE_IMPORT="$guard_dir/no-brevo.mjs" run_api "" "" "brevo"
    node --input-type=module - "$port" "brevo" <<'EMAIL_WEBHOOK'
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
const [port, provider] = process.argv.slice(2);
const body = provider === "resend" ? '{"type":"email.delivered"}' : '{"event":"delivered"}';
const headers = {"content-type": "application/json"};
if (provider === "resend") {
  const id = "msg_matrix_authenticated";
  const timestamp = String(Math.floor(Date.now()/1000));
  const signature = createHmac("sha256", Buffer.from("MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "base64"))
    .update(`${id}.${timestamp}.${body}`).digest("base64");
  Object.assign(headers, {"svix-id": id, "svix-timestamp": timestamp, "svix-signature": `v1,${signature}`});
} else headers.authorization = "Bearer matrix_webhook_public_test_token_01234567890123456789";
const url = `http://127.0.0.1:${port}/webhooks/email/${provider}`;
const result = await fetch(url, {method:"POST", headers, body});
assert.equal(result.status, 204, await result.text());
const rejected = await fetch(url, {method:"POST", headers:{"content-type":"application/json"}, body});
assert.equal(rejected.status, 401);
console.log(`${provider} authenticated ignored webhook -> 204; missing auth -> 401`);
EMAIL_WEBHOOK
    rm -rf "$guard_dir"
    ;;
  providers-payment-none)
    run_api "" "" "none" ""
    grep -F "Payment providers loaded: none" /tmp/fluxkit-matrix-api.log \
      || { echo "expected the payment registry to report no provider" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    ! grep -qi "fake" /tmp/fluxkit-matrix-api.log \
      || { echo "the fake payment provider must leave no trace when PAYMENT_PROVIDERS_ENABLED is empty" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    config="$(curl -fsS "http://127.0.0.1:${port}/store/config")"
    echo "store/config -> $config"
    echo "$config" | grep -q '"onlinePayment":false' || { echo "expected onlinePayment false with no payment provider" >&2; exit 1; }
    ;;
  providers-payment-fake)
    run_api "" "" "none" "fake"
    grep -F "Payment providers loaded: fake" /tmp/fluxkit-matrix-api.log \
      || { echo "expected the payment registry to report the fake provider" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    config="$(curl -fsS "http://127.0.0.1:${port}/store/config")"
    echo "store/config -> $config"
    echo "$config" | grep -q '"onlinePayment":true' || { echo "expected onlinePayment true with the payment provider loaded" >&2; exit 1; }
    ;;
  providers-payment-monobank)
    pnpm build
    # Without the token: a loud refusal that names the variable, before anything listens.
    if env -u MONOBANK_TOKEN PAYMENT_PROVIDERS_ENABLED=monobank STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 PORT="$port" \
      timeout 60 node apps/api/dist/main.js > /tmp/fluxkit-matrix-api.log 2>&1; then
      echo "the API started with PAYMENT_PROVIDERS_ENABLED=monobank and no MONOBANK_TOKEN" >&2
      exit 1
    fi
    grep -F "MONOBANK_TOKEN is required when monobank is in PAYMENT_PROVIDERS_ENABLED" /tmp/fluxkit-matrix-api.log \
      || { echo "expected a startup error naming MONOBANK_TOKEN" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    # With an invented token: it starts, reports monobank, never prints the token. No call is made at startup: a preloaded
    # wrapper of fetch (the plugin's only way to the network) logs and refuses any request to a Monobank host.
    guard_dir="$(mktemp -d)"
    cat > "$guard_dir/no-monobank.mjs" <<'GUARD'
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const host = new URL(url).hostname;
  if (host === "monobank.ua" || host.endsWith(".monobank.ua")) {
    console.log(`matrix-guard: refused a request to ${host}`);
    return Promise.reject(new TypeError("matrix-guard: no Monobank request at startup"));
  }
  return realFetch(input, init);
};
console.log("matrix-guard: active");
GUARD
    invented_token="matrix-invented-monobank-$(date +%s)-0000000000"
    MONOBANK_TOKEN="$invented_token" STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 \
      MATRIX_NODE_IMPORT="$guard_dir/no-monobank.mjs" run_api "" "" "none" "monobank"
    # Give anything started in the background at boot (the scheduler's first tick) a moment to run.
    sleep 3
    grep -F "Payment providers loaded: monobank" /tmp/fluxkit-matrix-api.log \
      || { echo "expected the payment registry to report monobank" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    config="$(curl -fsS "http://127.0.0.1:${port}/store/config")"
    echo "store/config -> $config"
    echo "$config" | grep -q '"onlinePayment":true' || { echo "expected onlinePayment true with monobank loaded" >&2; exit 1; }
    ! grep -qF "$invented_token" /tmp/fluxkit-matrix-api.log \
      || { echo "the API log contains the Monobank token" >&2; exit 1; }
    grep -F "matrix-guard: active" /tmp/fluxkit-matrix-api.log \
      || { echo "the fetch wrapper was not loaded into the API" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    ! grep -F "matrix-guard: refused" /tmp/fluxkit-matrix-api.log \
      || { echo "the API sent a request to Monobank at startup" >&2; exit 1; }
    rm -rf "$guard_dir"
    ;;
  providers-payment-liqpay)
    pnpm build
    # Without the keys: a loud refusal that names the variable, before anything listens.
    if env -u LIQPAY_PUBLIC_KEY -u LIQPAY_PRIVATE_KEY PAYMENT_PROVIDERS_ENABLED=liqpay \
      STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 PORT="$port" \
      timeout 60 node apps/api/dist/main.js > /tmp/fluxkit-matrix-api.log 2>&1; then
      echo "the API started with PAYMENT_PROVIDERS_ENABLED=liqpay and no LIQPAY_* keys" >&2
      exit 1
    fi
    grep -E "LIQPAY_(PUBLIC|PRIVATE)_KEY is required when liqpay is in PAYMENT_PROVIDERS_ENABLED" /tmp/fluxkit-matrix-api.log \
      || { echo "expected a startup error naming LIQPAY_PUBLIC_KEY or LIQPAY_PRIVATE_KEY" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    # With invented keys: it starts, reports liqpay, never prints the keys. Create is local; status/refund would
    # call on demand. A preloaded wrapper of fetch logs and refuses any request to a LiqPay host.
    guard_dir="$(mktemp -d)"
    cat > "$guard_dir/no-liqpay.mjs" <<'GUARD'
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const host = new URL(url).hostname;
  if (host === "liqpay.ua" || host.endsWith(".liqpay.ua")) {
    console.log(`matrix-guard: refused a request to ${host}`);
    return Promise.reject(new TypeError("matrix-guard: no LiqPay request at startup"));
  }
  return realFetch(input, init);
};
console.log("matrix-guard: active");
GUARD
    invented_public="matrix-invented-liqpay-pk-$(date +%s)"
    invented_private="matrix-invented-liqpay-sk-$(date +%s)"
    LIQPAY_PUBLIC_KEY="$invented_public" LIQPAY_PRIVATE_KEY="$invented_private" \
      STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 \
      MATRIX_NODE_IMPORT="$guard_dir/no-liqpay.mjs" run_api "" "" "none" "liqpay"
    sleep 3
    grep -F "Payment providers loaded: liqpay" /tmp/fluxkit-matrix-api.log \
      || { echo "expected the payment registry to report liqpay" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    config="$(curl -fsS "http://127.0.0.1:${port}/store/config")"
    echo "store/config -> $config"
    echo "$config" | grep -q '"onlinePayment":true' || { echo "expected onlinePayment true with liqpay loaded" >&2; exit 1; }
    ! grep -qF "$invented_public" /tmp/fluxkit-matrix-api.log \
      || { echo "the API log contains the LiqPay public key" >&2; exit 1; }
    ! grep -qF "$invented_private" /tmp/fluxkit-matrix-api.log \
      || { echo "the API log contains the LiqPay private key" >&2; exit 1; }
    grep -F "matrix-guard: active" /tmp/fluxkit-matrix-api.log \
      || { echo "the fetch wrapper was not loaded into the API" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    ! grep -F "matrix-guard: refused" /tmp/fluxkit-matrix-api.log \
      || { echo "the API sent a request to LiqPay at startup" >&2; exit 1; }
    rm -rf "$guard_dir"
    ;;
  providers-payment-wayforpay)
    pnpm build
    invented_merchant="matrix-wfp-merchant-$(date +%s)"
    invented_secret="matrix-wfp-secret-$(date +%s)-0000000000"
    # Each credential missing on its own: a loud refusal that names that variable (never a value), before anything listens.
    for missing in WAYFORPAY_MERCHANT_ACCOUNT WAYFORPAY_SECRET_KEY; do
      if env WAYFORPAY_MERCHANT_ACCOUNT="$invented_merchant" WAYFORPAY_SECRET_KEY="$invented_secret" \
        env -u "$missing" PAYMENT_PROVIDERS_ENABLED=wayforpay STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 PORT="$port" \
        timeout 60 node apps/api/dist/main.js > /tmp/fluxkit-matrix-api.log 2>&1; then
        echo "the API started with PAYMENT_PROVIDERS_ENABLED=wayforpay and no $missing" >&2
        exit 1
      fi
      grep -F "$missing must contain" /tmp/fluxkit-matrix-api.log \
        || { echo "expected a startup error naming $missing" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
      ! grep -qF -e "$invented_merchant" -e "$invented_secret" /tmp/fluxkit-matrix-api.log \
        || { echo "the API log contains a WayForPay credential" >&2; exit 1; }
    done
    # UAH only: another shop currency stops the startup at the registry.
    if WAYFORPAY_MERCHANT_ACCOUNT="$invented_merchant" WAYFORPAY_SECRET_KEY="$invented_secret" SHOP_CURRENCY=USD \
      PAYMENT_PROVIDERS_ENABLED=wayforpay STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 PORT="$port" \
      timeout 60 node apps/api/dist/main.js > /tmp/fluxkit-matrix-api.log 2>&1; then
      echo "the API started with wayforpay and SHOP_CURRENCY=USD" >&2
      exit 1
    fi
    grep -F 'Payment provider "wayforpay" does not take the shop currency USD' /tmp/fluxkit-matrix-api.log \
      || { echo "expected a startup error for the unsupported currency" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    # Stub-only: production refuses it in code, whatever the credentials (no variable lifts this).
    if NODE_ENV=production WAYFORPAY_MERCHANT_ACCOUNT="$invented_merchant" WAYFORPAY_SECRET_KEY="$invented_secret" \
      PAYMENT_PROVIDERS_ENABLED=wayforpay STOREFRONT_PUBLIC_URL=https://shop.example PORT="$port" \
      timeout 60 node apps/api/dist/main.js > /tmp/fluxkit-matrix-api.log 2>&1; then
      echo "the API started with the stub-only wayforpay provider and NODE_ENV=production" >&2
      exit 1
    fi
    grep -F '"wayforpay" is stub-tested only; live activation is blocked pending S1' /tmp/fluxkit-matrix-api.log \
      || { echo "expected the stub-only refusal under NODE_ENV=production" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    ! grep -qF -e "$invented_merchant" -e "$invented_secret" /tmp/fluxkit-matrix-api.log \
      || { echo "the API log contains a WayForPay credential" >&2; exit 1; }
    # With invented credentials: it loads and makes no request. A preloaded fetch wrapper refuses any WayForPay host.
    guard_dir="$(mktemp -d)"
    cat > "$guard_dir/no-wayforpay.mjs" <<'GUARD'
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const host = new URL(url).hostname;
  if (host === "wayforpay.com" || host.endsWith(".wayforpay.com") || host === "liqpay.ua" || host.endsWith(".liqpay.ua")) {
    console.log(`matrix-guard: refused a request to ${host}`);
    return Promise.reject(new TypeError("matrix-guard: no payment provider request at startup"));
  }
  return realFetch(input, init);
};
console.log("matrix-guard: active");
GUARD
    WAYFORPAY_MERCHANT_ACCOUNT="$invented_merchant" WAYFORPAY_SECRET_KEY="$invented_secret" \
      STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 \
      MATRIX_NODE_IMPORT="$guard_dir/no-wayforpay.mjs" run_api "" "" "none" "wayforpay"
    sleep 3
    grep -F "Payment providers loaded: wayforpay" /tmp/fluxkit-matrix-api.log \
      || { echo "expected the payment registry to report wayforpay" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    grep -F "wayforpay_stub_only" /tmp/fluxkit-matrix-api.log \
      || { echo "expected the code-only warning wayforpay_stub_only" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    config="$(curl -fsS "http://127.0.0.1:${port}/store/config")"
    echo "store/config -> $config"
    echo "$config" | grep -q '"onlinePayment":false' \
      || { echo "expected onlinePayment false: a stub-only provider is never active" >&2; exit 1; }
    ! grep -qF -e "$invented_merchant" -e "$invented_secret" /tmp/fluxkit-matrix-api.log \
      || { echo "the API log contains a WayForPay credential" >&2; exit 1; }
    grep -F "matrix-guard: active" /tmp/fluxkit-matrix-api.log \
      || { echo "the fetch wrapper was not loaded into the API" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    ! grep -F "matrix-guard: refused" /tmp/fluxkit-matrix-api.log \
      || { echo "the API sent a request to WayForPay at startup" >&2; exit 1; }
    stop_api
    # Coexistence: next to LiqPay both load, and the shop still takes online payments through LiqPay.
    WAYFORPAY_MERCHANT_ACCOUNT="$invented_merchant" WAYFORPAY_SECRET_KEY="$invented_secret" \
      LIQPAY_PUBLIC_KEY="matrix-invented-liqpay-pk-$(date +%s)" LIQPAY_PRIVATE_KEY="matrix-invented-liqpay-sk-$(date +%s)" \
      STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 \
      MATRIX_NODE_IMPORT="$guard_dir/no-wayforpay.mjs" run_api "" "" "none" "liqpay,wayforpay"
    sleep 3
    grep -F "Payment providers loaded: liqpay,wayforpay" /tmp/fluxkit-matrix-api.log \
      || { echo "expected the payment registry to report liqpay and wayforpay" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    config="$(curl -fsS "http://127.0.0.1:${port}/store/config")"
    echo "store/config -> $config"
    echo "$config" | grep -q '"onlinePayment":true' \
      || { echo "expected onlinePayment true with liqpay next to the stub-only wayforpay" >&2; exit 1; }
    ! grep -qF -e "$invented_merchant" -e "$invented_secret" /tmp/fluxkit-matrix-api.log \
      || { echo "the API log contains a WayForPay credential" >&2; exit 1; }
    grep -F "matrix-guard: active" /tmp/fluxkit-matrix-api.log \
      || { echo "the fetch wrapper was not loaded into the API" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
    ! grep -F "matrix-guard: refused" /tmp/fluxkit-matrix-api.log \
      || { echo "the API sent a request to a payment provider at startup" >&2; exit 1; }
    rm -rf "$guard_dir"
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
