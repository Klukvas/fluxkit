#!/usr/bin/env bash
# Provider modes of the feature and provider matrix (AGENTS.md section 18), split out of scripts/feature-matrix.sh to keep
# each file under the size limit. Sourced, never run: feature-matrix.sh parses the mode, defines the shared helpers
# (run_api, stop_api, expect_status) and `port`, then calls run_provider_mode for every providers-* mode. Mode names and
# the usage text stay in feature-matrix.sh.
# CI groups reset services before each mode; single-mode runs still need their own throwaway services.
# shellcheck disable=SC2154 # mode and port are assigned by feature-matrix.sh before it sources this file
# The provider modes do for the test-only shipping provider packages/providers/_fake (ADR 0029 decision 8) what the feature
# modes of feature-matrix.sh do for features. Their observable is the line the provider registry logs at startup, "Shipping
# providers loaded: <codes|none>": it needs no route and so no new public contract.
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
#                     the wrapper active and no such request, including after a saved synthetic COD payout profile.
#                     Freight settings expose profile readiness, but COD methods stay refused.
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

# Runs the providers-* mode named by `mode` (set by feature-matrix.sh); an unknown one is refused like any unknown mode.
run_provider_mode() {
case "$mode" in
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
    # shellcheck source=scripts/feature-matrix-cod.sh
    . "$(dirname "${BASH_SOURCE[0]}")/feature-matrix-cod.sh"
    cod_require_test_database
    node apps/api/dist/database/migrate.js
    cod_create_owner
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
    cod_dir="$guard_dir"
    PAYMENT_COD_ENABLED=true PAYMENT_COD_MAX_AMOUNT=20000 NOVA_POST_API_KEY="$invented_key" \
      MATRIX_NODE_IMPORT="$guard_dir/no-nova-post.mjs" run_api "" "nova_post"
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
    cod_step nova-post-profile
    ! grep -F "matrix-guard: refused" /tmp/fluxkit-matrix-api.log \
      || { echo "the API sent a request to Nova Post" >&2; exit 1; }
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
    NODE_ENV='test' pnpm --filter @fluxkit/api exec vitest run src/email/outbox/email-fallback.spec.ts --testNamePattern "$pattern"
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
      STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 RESEND_WEBHOOK_SECRET='' BREVO_WEBHOOK_SECRET='' MATRIX_NODE_IMPORT="$guard_dir/no-resend.mjs" run_api "" "" "resend"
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
      STOREFRONT_PUBLIC_URL=http://127.0.0.1:3001 RESEND_WEBHOOK_SECRET='' BREVO_WEBHOOK_SECRET='' MATRIX_NODE_IMPORT="$guard_dir/no-brevo.mjs" run_api "" "" "brevo"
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
    ! echo "$config" | grep -qF -e "$invented_merchant" -e "$invented_secret" \
      || { echo "store/config contains a WayForPay credential" >&2; exit 1; }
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
  *)
    echo "unknown mode: $mode" >&2
    exit 2
    ;;
esac
}
