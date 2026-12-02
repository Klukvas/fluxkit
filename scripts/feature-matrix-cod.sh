#!/usr/bin/env bash
# Cash-on-delivery modes of the feature and provider matrix (AGENTS.md section 18; ADR 0063 §1, §7; plan
# docs/plans/2026-11-27-payment-choice.md, "Required tests"), split out of scripts/feature-matrix.sh like the provider modes.
# Sourced, never run: feature-matrix.sh parses the mode, defines the shared helpers (run_api, stop_api, db_value) and
# `port`, then calls run_cod_mode for every payment-cod-* mode. The HTTP steps are scripts/feature-matrix-cod.mjs.
# Each mode migrates and seeds the test fixture (`--dataset test`, its screwdriver costs 18 900 minor units, 120 on hand),
# creates one throwaway owner and starts the API with the test-only `fake` carrier (it collects COD in UAH) and NO online
# payment provider (a COD-only shop). Run each on a database without fake waybills (CI groups recreate it before each
# mode): the fake numbers its waybills from FAKE000001 in every API process and a tracking number is unique, so the modes
# refuse such a database up front. Each step creates its shipping methods with a unique code.
#   payment-cod-on         PAYMENT_COD_ENABLED=true (cap 50 000, ORDER_COD_DISPATCH_TTL_HOURS=48), EMAIL_PROVIDER=fake: a
#                          method with codEnabled; discovery lists only `cod`; the COD placement has no online payment
#                          (canPay false, no `payment` row) and expires_at = placed_at + 48 h; the label sends the order
#                          total as the COD claim and stores the carrier's echo; dispatch (fulfilled_unpaid, the dispatch
#                          shipment pinned); settlement (fulfilled, one cod_payout line; an identical replay is unchanged).
#                          Outbox: the order's domain events are order.placed, shipment.created, order.cod_dispatched and
#                          order.cod_settled, and after `jobs:run-once` the queued mails are the same four templates
#   payment-cod-off        first boot with COD on places two COD orders; the second boot with COD off (PAYMENT_COD_ENABLED
#                          unset, the default): discovery has no `cod` entry and no `cod` reason, an explicit `cod` is 409
#                          payment_method_unavailable, and both orders drain: each gets its label (COD claim and echo) and
#                          is dispatched; one settles (one payout line), the other is closed as lost with evidence
#   payment-cod-ineligible COD on (cap 20 000) with `fake` and `nova_post` (invented key; a preloaded fetch wrapper refuses any
#                          Nova Post request): codEnabled is refused for Nova Post even with a saved payout profile, for no carrier
#                          (409 carrier_no_cod), for store pickup (store_pickup), and moving a COD method to Nova Post is
#                          carrier_no_cod; discovery reasons shipping_not_cod (no method at all, no manual fallback) and
#                          cod_amount_limit; placements are refused (payment_method_unavailable, payment_method_required
#                          without intent, cod_amount_limit) and write no order and no payment
#   payment-cod-manual     same cap and guarded carriers: Nova Post carrier COD is refused, manual COD is offered and placed;
#                          API waybill creation and the wrong manual amount write nothing; record, dispatch and settle with
#                          one payout and the four COD events, without any Nova Post request
# shellcheck disable=SC2154 # mode and port are assigned by feature-matrix.sh before it sources this file

# Build, migrate, seed the test fixture and create the owner the HTTP steps sign in with (credentials only in this
# process's environment, never printed); the API itself is started by each mode.
cod_prepare() {
  cod_require_test_database
  cod_dir="$(mktemp -d)"
  # The seed's demo images (and anything the API stores) go to the mode's temporary directory, removed at the end.
  export MEDIA_DIR="$cod_dir/media"
  mkdir -m 0750 "$MEDIA_DIR"
  pnpm build
  node apps/api/dist/database/migrate.js
  # The fake carrier numbers its waybills from 1 in every API process (FAKE000001, ...), and a tracking number is unique:
  # the modes need a database without fake waybills (CI: a fresh service container per job).
  [ "$(db_value "select count(*) from shipment where provider_code = 'fake'")" = "0" ] \
    || { echo "run $mode on a database without fake waybills (the fake carrier's numbers restart per process)" >&2; exit 1; }
  SEARCH_ENABLED=false node apps/api/dist/seed/seed.js --dataset test
  cod_create_owner
}

# Shared with providers-nova-post, which needs the owner but no catalog seed.
cod_create_owner() {
  MATRIX_COD_ADMIN_EMAIL="matrix-cod-$(date +%s)-${RANDOM}@fluxkit.test"
  export MATRIX_COD_ADMIN_EMAIL
  MATRIX_COD_ADMIN_PASSWORD="matrix-cod-$(node -e 'process.stdout.write(require("node:crypto").randomUUID())')"
  export MATRIX_COD_ADMIN_PASSWORD
  ADMIN_PASSWORD="$MATRIX_COD_ADMIN_PASSWORD" node apps/api/dist/auth/create-admin.js --email "$MATRIX_COD_ADMIN_EMAIL" --role owner
}

cod_require_test_database() {
  local database
  node -e 'if (!URL.canParse(process.env.DATABASE_URL) || !new URL(process.env.DATABASE_URL).pathname.endsWith("_test")) {
    throw new Error("This COD feature-matrix mode needs a disposable _test database.");
  }' || return 1
  # For socket URLs the pathname can be a directory, not the database that pg connects to.
  if ! database="$(db_value "select current_database()")" || [[ "$database" != *_test ]]; then
    echo "This COD feature-matrix mode must connect to a disposable database ending in _test." >&2
    return 1
  fi
}

# cod_step <phase>: one phase of scripts/feature-matrix-cod.mjs against the running API; the API log on failure.
cod_step() {
  node scripts/feature-matrix-cod.mjs "$1" "$port" "$cod_dir/state.json" \
    || { echo "COD phase $1 failed; API log:" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
}

# cod_state <key>: a value the last phase wrote to the state file.
cod_state() {
  node -e 'const s=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(JSON.stringify(s[process.argv[2]]))' \
    "$cod_dir/state.json" "$1"
}

# expect_db <expected> <label> <sql> [params...]: one database value, compared exactly.
expect_db() {
  local expected="$1" label="$2" actual
  shift 2
  actual="$(db_value "$@")"
  echo "$label: $actual"
  [ "$actual" = "$expected" ] || { echo "expected $label to be '$expected'" >&2; exit 1; }
}

# The COD-only shop of every mode: COD with the given cap, no online payment provider (PAYMENT_PROVIDERS_ENABLED empty).
start_cod_api() {
  local cap="$1" shipping="$2" email="${3:-none}"
  PAYMENT_COD_ENABLED=true PAYMENT_COD_MAX_AMOUNT="$cap" ORDER_COD_DISPATCH_TTL_HOURS=48 run_api "" "$shipping" "$email" ""
  grep -F "Payment providers loaded: none" /tmp/fluxkit-matrix-api.log \
    || { echo "expected no online payment provider" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
}

cod_mode_on() {
  cod_prepare
  export EMAIL_FROM="Fluxkit Demo Shop <shop@mail.example>" STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001
  start_cod_api 50000 fake fake
  config="$(curl -fsS "http://127.0.0.1:${port}/store/config")"
  echo "$config" | grep -q '"onlinePayment":false' || { echo "expected onlinePayment false in a COD-only shop" >&2; exit 1; }
  MATRIX_COD_TTL_HOURS=48 cod_step on
  stop_api
  order_id="$(cod_state orderId | tr -d '"')"
  expect_db 0 "payment attempts of the COD order" "select count(*) from payment where order_id = \$1" "$order_id"
  expect_db 1 "payout lines of the COD order" "select count(*) from cod_payout where order_id = \$1" "$order_id"
  expect_db "order.cod_dispatched,order.cod_settled,order.placed,shipment.created" "domain events of the COD order" \
    "select string_agg(type, ',' order by type) from domain_event where payload->>'orderId' = \$1" "$order_id"
  # The same environment, every scheduler job once: the events are delivered and their mails queued (fake email, no network).
  PAYMENT_COD_ENABLED=true PAYMENT_COD_MAX_AMOUNT=50000 SHIPPING_PROVIDERS_ENABLED=fake EMAIL_PROVIDER=fake \
    PAYMENT_PROVIDERS_ENABLED='' SEARCH_ENABLED=false node apps/api/dist/jobs/run-once.js
  expect_db "order.cod_dispatched,order.cod_settled,order.placed,shipment.created" "mails of the COD order" \
    "select string_agg(template_key, ',' order by template_key) from email_message where order_id = \$1" "$order_id"
}

cod_mode_off() {
  cod_prepare
  start_cod_api 50000 fake
  cod_step off-prepare
  stop_api
  # COD off is the default: the variables are absent, not set to false.
  unset PAYMENT_COD_ENABLED PAYMENT_COD_MAX_AMOUNT
  run_api "" "fake" "none" ""
  cod_step off-drain
  stop_api
  ids="$(cod_state orderIds | node -e 'let t="";process.stdin.on("data",(c)=>{t+=c}).on("end",()=>{process.stdout.write(JSON.parse(t).join(","))})')"
  expect_db "cancelled,fulfilled" "statuses of the drained orders" \
    "select string_agg(status, ',' order by status) from sales_order where id = any(string_to_array(\$1, ',')::uuid[])" "$ids"
  expect_db 1 "payout lines of the drained orders" \
    "select count(*) from cod_payout where order_id = any(string_to_array(\$1, ',')::uuid[])" "$ids"
}

cod_write_nova_post_guard() {
  cat > "$cod_dir/no-nova-post.mjs" <<'GUARD'
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const host = new URL(url).hostname;
  if (host.endsWith("novapost.com")) {
    console.log(`matrix-guard: refused a request to ${host}`);
    return Promise.reject(new TypeError("matrix-guard: no Nova Post request"));
  }
  return realFetch(input, init);
};
console.log("matrix-guard: active");
GUARD
}

start_guarded_nova_post_cod_api() {
  cod_write_nova_post_guard
  NOVA_POST_API_KEY="matrix-invented-key-$(date +%s)-0000000000" MATRIX_NODE_IMPORT="$cod_dir/no-nova-post.mjs" \
    start_cod_api 20000 "fake,nova_post"
}

expect_no_nova_post_requests() {
  grep -F "matrix-guard: active" /tmp/fluxkit-matrix-api.log \
    || { echo "the fetch wrapper was not loaded into the API" >&2; cat /tmp/fluxkit-matrix-api.log >&2; exit 1; }
  if grep -F "matrix-guard: refused" /tmp/fluxkit-matrix-api.log; then
    echo "expected no Nova Post requests, including waybill creation" >&2
    exit 1
  fi
  echo "Nova Post requests observed by the fetch wrapper: none"
}

cod_mode_ineligible() {
  cod_prepare
  orders_before="$(db_value "select count(*) from sales_order")"
  payments_before="$(db_value "select count(*) from payment")"
  start_guarded_nova_post_cod_api
  cod_step ineligible
  stop_api
  expect_no_nova_post_requests
  expect_db "$orders_before" "orders after the refusals" "select count(*) from sales_order"
  expect_db "$payments_before" "payments after the refusals" "select count(*) from payment"
}

cod_mode_manual() {
  local order_id
  cod_prepare
  # Test the synchronous flow only. The tracking job is allowed to query a manual waybill once it is due.
  SCHEDULER_ENABLED=false start_guarded_nova_post_cod_api
  cod_step manual-prepare
  order_id="$(cod_state orderId | tr -d '"')"
  expect_db 0 "shipments after the refusals" "select count(*) from shipment where order_id = \$1" "$order_id"
  expect_db 0 "audit entries for recording after the refusals" \
    "select count(*) from admin_audit_event where target_id = \$1 and action = 'shipment.manual_recorded'" "$order_id"
  expect_db "active:false" "reservation after the refusals" \
    "select r.status || ':' || r.expiry_held::text from order_item i
     join order_item_reservation l on l.order_item_id = i.id join reservation r on r.id = l.reservation_id
     where i.order_id = \$1" "$order_id"
  expect_db awaiting_payment "order status after the refusals" "select status from sales_order where id = \$1" "$order_id"
  expect_db order.placed "domain events after the refusals" \
    "select string_agg(type, ',' order by type) from domain_event where payload->>'orderId' = \$1" "$order_id"

  cod_step manual-complete
  stop_api
  expect_no_nova_post_requests
  expect_db 1 "payout lines of the manual COD order" "select count(*) from cod_payout where order_id = \$1" "$order_id"
  expect_db "order.cod_dispatched,order.cod_settled,order.placed,shipment.created" "domain events of the manual COD order" \
    "select string_agg(type, ',' order by type) from domain_event where payload->>'orderId' = \$1" "$order_id"
}

# Runs the payment-cod-* mode named by `mode` (set by feature-matrix.sh).
run_cod_mode() {
  case "$mode" in
    payment-cod-on) cod_mode_on ;;
    payment-cod-off) cod_mode_off ;;
    payment-cod-ineligible) cod_mode_ineligible ;;
    payment-cod-manual) cod_mode_manual ;;
    *)
      echo "unknown mode: $mode" >&2
      exit 2
      ;;
  esac
  rm -rf "$cod_dir"
}
