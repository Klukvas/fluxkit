# Plan: checkout payment choice, WayForPay and Nova Post cash on delivery

Status: approved by the owner on 2026-11-28 with the recommended answer to every quiz question (see "Owner quiz"); implementation in four PRs (1, 2, 3a, 3b)

## Goal and boundaries

- Three deliverables, four implementation PRs (1, 2, 3a, 3b) after approval: A checkout choice, B WayForPay, C cash on delivery (COD).
- Live calls (S1 money movement, refunds, waybills) still need a separate owner approval each.
- Resolves owner decision 3 in [storefront UI polish](2026-11-02-storefront-ui-polish.md): deferred “online vs cash on delivery”.
- Payments, orders and shipping remain core; online payment and carrier adapters remain removable provider packages.
- No coupons, pricing-pipeline implementation, partial shipments, automated returns, PRRO, subscriptions, widget or new npm dependency.
- Free orders remain manual: an admin marks total-0 orders paid (owner 2026-10-30, `docs/HANDOFF.md` §3).
- Orchestrator decisions in this revision constrain the design; owner quiz/activation approvals remain pending. Approval does not authorize S1 money movement or deployment.

## Evidence and instruction review

- Code baseline: this worktree at `4ff58978`; remote-tracking refs are inspected locally, without fetch.
- Vendor evidence: supplied `payment-choice-research-2026-11-27.txt`, read 2026-11-27; agents' readings, not live verification.
- Research location: `~/Library/Application Support/Claude/side-session-notes/local_74436eb1-9b69-4148-a66c-5be79a145e6f/`.
- Review verification also reads the official WayForPay invoice/refund/status pages (linked below), 2026-11-27; documentation is not live S1 evidence. Nova Post claims still inherit the supplied-research limitation. NOT STATED means UNKNOWN.
- Rules: `AGENTS.md` (architecture, security, TDD, migrations, red zones), `docs/HANDOFF.md`. Independent review by a second model: verdict rework (F1–F14), applied in "Review fixes" below.
- Style reference: [LiqPay plan](2026-11-18-liqpay-payment-provider.md); its historical “today” descriptions are checked against current code.

## What exists (checked; reuse over reinvent)

| Piece | Evidence path | Reuse / gap |
|---|---|---|
| Multi-provider loading | `docs/adr/0032-online-payments.md` §3; `apps/api/src/payments/registry/` | Manifest discovery; enabled missing/broken providers fail startup; registry list is code-sorted, not merchandising order |
| Payment port and capabilities | `packages/core/src/payments/provider-port.ts` | Money in minor units; seven fact statuses; form handoff; no provider acknowledgement member |
| Attempt / refund rules | `packages/core/src/payments/attempt.ts`, `status.ts`, `apply.ts`, `refund.ts` | One live attempt; terminal success; ambiguity blocks retries; late success remains observable |
| Invoice and order deadlines | `packages/core/src/payments/validity.ts`, `expiry.ts`; `packages/core/src/orders/expiry.ts` | Invoice ends 3 minutes before order, minimum invoice window 5 minutes; default order TTL 30 minutes |
| Order state and stock | `packages/core/src/orders/status.ts`; `apps/api/src/orders/orders.service.ts` | `awaiting_payment -> paid -> fulfilled`; stock commits at payment, remaining backorders at fulfilment; `fulfilled` is terminal |
| Order schema | `apps/api/src/database/schema/orders.ts`; `apps/api/src/orders/orders.schemas.ts` | Table is `sales_order`; no intended payment-method column |
| Checkout orchestration | `apps/api/src/orders/checkout.service.ts`, `checkout-input.ts`, `checkout-fingerprint.ts` | Server totals, shipping consent, idempotent placement and atomic reservations; extend, do not duplicate |
| Payment creation | `apps/api/src/payments/payment-create.service.ts` | Accepts `providerCode?`; missing code selects only when exactly one provider exists; amount comes from locked order |
| Webhook ingress | `apps/api/src/payments/webhook/payment-webhook.controller.ts`, `webhook-raw-body.ts` | Raw 64-KiB body, JSON/urlencoded gate, verified facts, SHA-256 dedupe, empty HTTP 200 today |
| Reconciliation | `apps/api/src/payments/payment-reconcile.service.ts`; `apps/api/src/jobs/reconcile-payments.job.ts` | Job 11; a `create_unknown` row without provider ID is closed locally, not polled by reference |
| Online plugins | `packages/providers/monobank/`, `packages/providers/liqpay/` | Port, HTTP wrapper, signatures, contract tests, stub and no-network guards; LiqPay has the ADR 0059 POST bridge |
| Test driver | `packages/providers/_fake-payment/` | Keep fake online provider for storefront/admin e2e; production refuses it |
| Checkout UI | `apps/storefront/src/components/checkout-page.tsx` | Payment note only (`checkout.payment.note` / `noteOnline`); no method choice |
| Order payment UI | `apps/storefront/src/components/payment-section.tsx`, `order-payment.tsx`; `apps/storefront/src/lib/payment-model.ts` | Post-placement provider radio; `payment.provider.option` interpolates raw code; Pay/continue/retry already exist |
| Delivery UI / API | `apps/storefront/src/components/delivery-section.tsx`; `apps/api/src/shipping/store/` | Shipping selection and eligibility context; preserve existing total-confirmation flow |
| Nova Post | `packages/providers/nova-post/src/nova-post-provider.ts`, `settings.ts`, `status-map.ts` | New REST v1.0, createWaybill/track, strict sender settings; no COD capability/request yet |
| Shipment lifecycle | `apps/api/src/shipping/shipments/shipments.service.ts`, `shipment-tracking.service.ts` | Creation requires paid order and stock dry-run; tracking does not fulfil orders; delivered stops ordinary polling |
| Admin order view | `apps/admin/src/areas/orders/order-detail-view.tsx`; `apps/admin/src/areas/payments/` | Summary and separate attempt panel; add intended method without replacing actual attempt history |
| Order email | `apps/api/src/email/handlers/order-mail-variables.ts`; `apps/api/src/email/templates/order-placed.template.ts` | Typed variables and payment deadline; no selected method; COD must not receive “pay online before” wording |
| Public config | `apps/api/src/catalog/store/store.service.ts`; `docs/contracts/api.md` | Current `onlinePayment` boolean, not the historical ADR's proposed `onlinePayments.providers` object |
| Managed credentials | `docs/adr/0058-managed-integration-credentials.md`; `packages/providers/monobank/package.json`, `packages/providers/liqpay/package.json` | Secret declarations exist; payment/shipping runtime activation is separate sibling work |
| Privacy / matrix | `apps/api/src/privacy/inventory/`; `scripts/feature-matrix.sh` | Exhaustive column classification; existing payment modes and provider-deletion checks |

Design references: ADR 0004 (snapshot, integer money), 0017/0019 (orders and journals), 0022 (release unsold only), 0029/0030 (shipping/new REST), 0032 §4 (COD needs its own ADR), 0058/0059 (credentials/handoff).

## Part A — choose before placing an order (PR1)

### Method vocabulary and discovery

- Method code is an online provider code (`monobank`, `liqpay`, later `wayforpay`) or reserved core code `cod`.
- Reject a payment plugin declaring code `cod`; COD is not an online acquiring provider.
- PR1 introduces the vocabulary and online methods; PR3 adds the COD implementation and activation flag.
- Add `POST /store/checkout/payment-methods`: read-only cart-context calculation, store CSRF and existing cart identity, no reservation or provider payment call.
- Body contains proposed shipping selection/destination context only; amount, currency, merchant identity and credentials are never accepted.
- Reuse checkout pricing and prepared shipping facts; return ordered `methods: [{code, kind, labelKey}]`, `manualFallback` and server eligibility reasons.
- `kind` is `online` or `cod`; `labelKey` is a bounded translation key, never provider-supplied HTML or a label containing a raw code.
- `manualFallback=true` means no payment method is configured, or a total-0 order; an unavailable configured method is not an empty-shop fallback.
- COD-only shop with ineligible shipping gets no selectable method and an explicit delivery/amount reason; placement is blocked in both UI and API.
- Share one effective-online-eligibility predicate between discovery, placement, order views and attempt creation: enabled/active runtime provider, supported currency, the existing trusted public URL rule (HTTPS in production; the current local/e2e HTTP path in `env.ts` and `apps/storefront/e2e/support/env.ts` stays as is) and applicable readiness gates; recheck admission under the order lock.
- Keep `GET /store/config.onlinePayment` and existing `payment.providers` semantics for old consumers; new choice comes from this endpoint.
- Defer `PAYMENT_METHOD_ORDER`: registry order for online methods, `cod` last. No new merchant ordering configuration in PR1.
- Before publishing a method, require uk/en display mappings in the application message dictionaries; future plugins document this integration step.
- No translated name is stored on an order: code is durable, translation remains replaceable; removed methods retain historical label keys.

### Store and validate the intent

- Add nullable `sales_order.payment_method` text, exposed as additive `paymentMethod` on store/admin order details and relevant summaries.
- NULL means legacy/manual-unspecified, not COD and not proof that payment is absent. Do not backfill old orders from their latest attempt.
- A syntax CHECK allows bounded provider codes and `cod`; no FK to installed packages, so plugin deletion does not break history.
- Migration A adds only the column/CHECK; handwritten down and privacy inventory updates are mandatory. No method-change journal table.
- Add optional `paymentMethod` to checkout input; new storefront always submits a selected method for positive eligible orders.
- Preserve legacy omitted-member replays before current availability checks, with their original fingerprint. For a new positive-total checkout in a COD-only configuration, omission is 409 `payment_method_required`, even if COD is ineligible for that destination.
- Elsewhere old clients may omit intent only when an effective online path exists or the genuine manual fallback applies; configured-but-unavailable methods do not silently create unpayable orders. Document this deliberate validation tightening.
- Explicit selection is validated against effective enabled methods at placement, not only against a stale UI list.
- Validate after authoritative totals/shipping are calculated, before reservations/insertion; COD additionally checks PR3 eligibility and limits.
- No network under checkout locks. Prepared carrier eligibility is rechecked against the locked shipping/settings snapshot and current activation state.
- Total 0 canonicalizes intent to NULL, hides the selector, makes no online attempt and follows existing manual paid/expiry behavior.
- Include explicit method intent in checkout fingerprint; preserve the old serialization when the member is omitted so pending legacy replays survive deployment.
- Same placement key plus changed method is `idempotency_key_reused`; a replay returns the existing order even if current availability changed.
- Changing method after placement does not rewrite the original checkout fingerprint or create another order.
- No separate history/replay table: use the existing transactional `domain_event` outbox via `OrdersRepository.insertEvent` for additive `order.payment_method_changed`, payload `{orderId, orderNumber, fromMethod, toMethod}` (bounded codes/IDs only). Do not misuse the status journal for a non-status change.

### Change method on an unpaid order

| Case | Decision |
|---|---|
| No attempt, or latest failed/expired with no older collectible attempt | Allow online choice under order/attempt locks; target eligible and enough invoice time remains |
| `awaiting_customer` | Continue the existing invoice; refuse switching AND same-provider new attempts until it ends or cancellation is confirmed |
| `creating`, `processing`, `create_unknown` or unconfirmed local `invalidated` | Refuse `payment_in_progress`; retain reconciliation/attention |
| Proven `invalidateUnpaid` capability | Existing invalidation flow may request cancellation; replacement waits for durable confirmed `invalidated:true`, never local status alone |
| Online <-> COD, including legacy NULL -> COD | Refuse after placement in v1; safe cancellation and new checkout |
| Paid, dispatched, cancelled or expired order | Refuse intent changes |
| Selected provider disabled | Keep history/continue evidence; alternatives only after the same safe-attempt gate |

- Simplest PR1: no new post-invoice switch/cancel UI. A terminal attempt is safe only with conclusive non-collection evidence; a local elapsed timer or invalidation is insufficient. Keep observing late success and use existing late/duplicate refund handling.
- Gate **every** create path, including same-provider retry and legacy `provider?`; inspecting only the latest attempt is insufficient if older pre-upgrade locally invalidated invoices remain unresolved. Missing providers/ambiguous history fail closed.
- Add guest `POST /store/orders/payment-method` (number/accessToken in body) and customer `POST /store/account/orders/{number}/payment-method`.
- Accept target code and expected current method, a current-state compare-and-set. Same target is a no-op with a fresh view; stale expected method is 409. No durable idempotency-key history or historical replay guarantee for this setter; payment creation keeps its existing keys.
- Reuse ownership/CSRF/rate limits and indistinguishable 404 for foreign orders. Atomically update the column and emit the code-only event; never renew TTL/reservations.
- Ordinary Pay resolves the stored method; legacy `provider?` performs the same guarded selection atomically with creation. Omitted provider on NULL keeps single-provider selection; an existing attempt-key replay never creates/replaces an invoice.
- Order-row -> attempt/refund -> inventory lock order; switching versus payment has one coherent result. A late accepting provider remains visible separately from intent.
- Existing invalidation job must distinguish `invalidated:true` from false and persist confirmation in existing attempt evidence before admitting replacement; false/unknown keeps polling/attention. Use a bounded system cancellation-confirmed entry in the existing payment journal (no new table); a cleared schedule alone is not evidence. No capability means no cancellation proof and no retry unlock.
- Drain/reconcile outstanding invoices/refunds before removing an online plugin; hiding it is not invalidation. Review legacy invalidated attempts at upgrade rather than assuming they are remotely closed.

### Storefront, admin and email

- Checkout shows payment after delivery; recompute eligible methods when shipping, cart or authoritative total changes; discard stale choices visibly.
- Multiple methods: accessible fieldset/legend/radios, explicit selection; one method: selected text and explanation, no radio.
- Loading/retry are separate from a valid empty response; a fetch error never shows “no methods enabled”.
- No methods configured: keep today's contact/manual text and placement behavior. Free order: manual text without an online-payment promise.
- On 409 disabled/ineligible/stale choice, retain contact fields, refresh choices, focus the payment error and request a fresh selection.
- Keep total/shipping consent errors separate; never auto-confirm a changed price because a payment method changed.
- Order page shows stored method, Pay/continue/retry for online, and a “Change payment method” control replacing the initial provider radio.
- COD order page has delivery-payment instructions and no online Pay button; old NULL orders retain the legacy selection path.
- Admin detail/list summary shows intended method and due/settled state; existing attempt panel remains the source of actual online-provider evidence.
- Order placed/paid/cancelled/expired email variables gain optional `paymentMethod` and method-specific payment instructions; older queued variables still render.
- PR3a makes `order-details.tsx` and mails method-aware: `expiresAt` is a dispatch deadline for COD, hidden as an automatic-release promise while a carrier hold exists.
- COD label-created mail says “label prepared”, not “on its way”; dispatch mail follows the explicit dispatch event. Settlement mail confirms collection without “preparing your order”; cancellation/expiry text distinguishes undispatched stock from sold stock. Preserve old queued mail rendering.
- Keep localized method display in storefront, admin and API email dictionaries; no `{code}` fallback exposed to shoppers.
- Touch `apps/storefront/src/messages/{uk,en}/checkout.json` and `payment.json`, admin `messages/{uk,en}/orders.json`, and existing API email message dictionaries; preserve old mail-variable versions.

| Proposed key / family | uk | en |
|---|---|---|
| `payment.method.monobank` | Карткою через monobank | Card via monobank |
| `payment.method.liqpay` | Карткою через LiqPay | Card via LiqPay |
| `payment.method.wayforpay` | Карткою через WayForPay | Card via WayForPay |
| `payment.method.cod` | Оплата при отриманні | Pay on delivery |
| `payment.method.change` | Змінити спосіб оплати | Change payment method |
| `payment.method.required` | Виберіть спосіб оплати | Choose a payment method |
| `payment.method.unavailable` | Цей спосіб оплати більше недоступний | This payment method is no longer available |
| `payment.cod.feeNote` | Комісія за переказ сплачується окремо за тарифами перевізника | The money-transfer fee is paid separately at the carrier's rates |

- Add uk/en keys for loading/retry, COD-ineligible delivery, limit exceeded, switching blocked, dispatch due and shipped-unpaid status.
- Fake has an explicitly test-only translated name. Components use existing tokens and separate state/model from presentational controls.

## Part B — WayForPay plugin (PR2)

### Handoff decision and scope

| Option | Decision / evidence from supplied research |
|---|---|
| `CREATE_INVOICE` | Recommended: returns GET-navigable `invoiceUrl`, fitting existing `redirectUrl`; omit optional `clientEmail`, documented to send no mail |
| Purchase form POST | Valid alternative through ADR 0059 bridge; extra form/CSP surface, no benefit established for v1 |
| Widget | Deferred: third-party browser script and larger security/UI surface |

- `packages/providers/wayforpay`, code `wayforpay`, kind `payment`, `providerModule` and metadata follow Monobank/LiqPay.
- Use constant `https://api.wayforpay.com/api`; allow returned invoice URLs only on `https://secure.wayforpay.com`, standard HTTPS port, no credentials.
- `fetch`, schema validation and `node:crypto` HMAC-MD5 only; no SDK or new crypto dependency.
- Match existing transport guards: caller abort signal/time budget, `redirect:"error"`, bounded streamed responses, local stub-only test origin, no requests at startup and no body/secret logging.
- `currencies: ["UAH"]`, `partialRefunds: false`, `multipleRefunds: false`, `invalidateUnpaid: false`, `webhooks: true`, `formHandoff: false` initially.
- `buildCheckoutHandoff` returns the existing unsupported local refusal. Purchase `behavior=offline` is not used on one line of unverified documentation.
- Hold/settle, recurring, tokenization, alternativeCurrency, split and PRRO stay out of v1.
- Do not send shopper name/email/phone; merchant domain, order description, attempt reference, amount and display basket are sufficient for the proposed request.

### Signatures, amounts and operations

Fields join with `;`, UTF-8, HMAC-MD5 using the merchant secret, hex output; arrays expand in their documented order, not interleaved by line.

| Operation | Signature field order |
|---|---|
| Purchase / `CREATE_INVOICE` | merchantAccount; merchantDomainName; orderReference; orderDate; amount; currency; all productName; all productCount; all productPrice |
| `CHECK_STATUS` request | merchantAccount; orderReference |
| `REFUND` request | merchantAccount; orderReference; amount; currency |
| `REMOVE_INVOICE` request | merchantAccount; orderReference |
| Webhook and `CHECK_STATUS` response | merchantAccount; orderReference; amount; currency; authCode; cardPan; transactionStatus; reasonCode |
| `REFUND` response | merchantAccount; orderReference; transactionStatus; reasonCode |
| Webhook acknowledgement | orderReference; status; time |

- Constant-time digest comparison after validating encoding/length; never log signatures, raw bodies, PAN or merchant secrets.
- `orderReference` and `providerPaymentId` are our attempt UUID for the entire attempt, including status/refund/webhook paths.
- Pin `apiVersion: 1` in create/status/refund requests; set `serviceUrl` from trusted `CreatePaymentInput.webhookUrl`. Explicit `paymentSystems: "card;applePay;googlePay"`; `privat24` eligibility is UNKNOWN and excluded. Never inherit all merchant-enabled systems. [Invoice contract](https://wiki.wayforpay.com/en/view/608996852).
- Invoice `returnUrl` support is UNKNOWN (absent from that request table); omit until verified. Keep the shop status page accessible before handoff, explain returning to it manually, and poll authenticated order status with bounded backoff/visibility pause; browser return never proves payment.
- `orderDate` is Unix seconds. Invoice timeout is explicit and bounded by `CreatePaymentInput.expiresAt`, never the vendor's default one hour.
- UAH conversion uses integer quotient/remainder to produce two decimal places; inbound decimal text is parsed exactly to minor units, no float multiplication/rounding.
- Preserve the vendor's signed scalar representation; numeric vs string amounts, absent/empty fields and signature normalization remain S1 checks.
- Reuse core `buildPaymentLines`; WayForPay requires product arrays, so when lines do not sum to server total use one generic localized order-description line, count 1, exact total.
- This fallback handles discount/tax adjustments without inventing negative product prices or recomputing totals; display basket is not fiscal reporting.
- Create timeout/malformed response is `create_unknown`, never retry CREATE_INVOICE blindly; duplicate-reference code 1112 is not proof of a safe replay.
- Add optional capability `referenceLookup` (absent=false): for WayForPay prebind provider ID to attempt UUID before the outbound call.
- This lets job 11 use `getPayment(id)` after a lost response; update `recordLate`, which currently discards a prebound ID. Under order/attempt locks, accept a late allow-listed URL only for the same attempt/reference/credential and still-unpaid live state; never resurrect expired/succeeded/invalidated attempts or overwrite a newer result.
- Recover URL + awaiting-customer state atomically when safe; if polling already found processing, retain processing and no handoff. A worker crash polls the prebound reference without a second CREATE. Paid follows normal fact handling; proven expired/conclusively absent becomes terminal; ambiguous not-found remains held/attention. Wall-clock expiry alone cannot close an accepted but unresolved invoice.
- Send fence (re-review blocker): a prebound attempt can be polled before CREATE leaves the process. Lookups (job 11, storefront status read, admin resync) never conclude "absent" for a prebound attempt before its `expiresAt` plus a safety margin (at least the create call budget); until then not-found keeps it `creating`/`create_unknown`. The worker computes `orderTimeout` from the attempt's `expiresAt` at send time and does not send when the remaining window is below the minimum, so an invoice sent late still ends no later than the attempt. Replacement is admitted only after that horizon. Tests cover poll-before-send on all three lookup paths and a worker resuming after closure.
- Registry/contract checks accept absent new capability on old plugins; retain current recovery behavior for Monobank/fake/LiqPay unless deliberately opted in.
- `CHECK_STATUS` verifies its response signature and identity/amount/currency before producing a fact; use existing backoff/attention, never browser return parameters.
- Not-found shape is UNKNOWN (1127 appears in the catalogue); do not convert a generic vendor error into proof of non-payment.
- `REFUND` includes required comment (fixed code-only purpose text), amount/currency and orderReference; no documented field carries our refund UUID.
- Full single refund only; freeze further refunds while one is `unknown`/`processing`. Only a validated definitive signed response settles the one in-flight request. Timeout, malformed/unclear replies and WayForPay `rate_limited` map to uncertainty (`unavailable`), not core’s resendable `rate_limited`, unless S1 proves non-acceptance.
- Resend/new refund is allowed only after proof the prior request was not accepted. [Refund contract](https://wiki.wayforpay.com/en/view/852115) has no local refund UUID; never infer acceptance/non-acceptance from silence.
- Never synthesize `refunds[].refundId` from aggregate `refundAmount`. Existing resync/attention-clear cannot resolve the refund row; add minimal `POST /admin/payments/{paymentId}/refunds/{refundId}/resolve` (`payments.refund`, CSRF/rate limits).
- Resolve only the bound full uncertain refund, under order -> attempt -> refund locks, with expected state, outcome (`succeeded` or `not_accepted`), bounded evidence reference, actor and time. Same outcome/evidence replays; conflicts refuse. Provider portal/support/bank evidence must identify merchant, attempt, amount/currency and outcome; clearing attention alone cannot release the amount.
- Persist resolution evidence on nullable refund fields (migration B; preserve automatic-refund invariants), journal via existing payment/refund events. `not_accepted` closes failed and permits a separately requested retry; `succeeded` closes the same row without another send. Do not fabricate providerModifiedAt.
- Reduced successful `finalAmount` currently fails binding without matching provider-listed refund facts: the WayForPay-only rule may accept finalAmount=0 against the ONE full refund durably succeeded by validated direct response or operator evidence, with exact bound identity/amount/currency and corroborating provider status. Pass that accounted refund into binding without synthesizing a provider refund ID/list or timestamp. Every other aggregate decrease/contradiction stays attention/frozen. Operator workflow and this rule are S1 activation gates.
- Automatic late/duplicate full refunds retain existing safety rules and the same unknown-outcome attention; no fabricated success from aggregate refunded totals.
- `REMOVE_INVOICE` exists, but safe unpaid cancellation conditions are UNKNOWN: v1 `invalidatePayment` returns `{invalidated:false}` locally.
- Implement/enable remote removal only after S1 proves conditions, response shape and races; invoice expiry and late-success handling remain necessary even then.

### Signed webhook acknowledgement (minimal additive port change)

- Add optional `webhookAcknowledgement(verifiedFact, now)` returning a bounded JSON object; no method means today's empty 200.
- Provider implementation signs `{orderReference, status:"accept", time, signature}`; `time` is injected Unix seconds, orderReference comes from the verified fact.
- Verify schema/signature inside the plugin from the exact captured raw JSON bytes; parse those bytes for the vendor's field-based HMAC, never a reserialized body.
- Parsing to extract signed fields is necessary here: no fact is trusted or applied until verification succeeds. Monobank raw-byte verification is unchanged.
- Keep raw-body SHA-256 dedupe and transactional `PaymentFactsService`; generate acknowledgement using the same credential-bound provider instance as verification.
- Send acknowledgement only after successful fact handling/commit; duplicates and existing accepted unknown-attempt disposition also get a valid signed acknowledgement.
- An unknown attempt is ignored under current policy, not falsely described as a stored payment; existing bound-mismatch attention stays intact.
- Database or acknowledgement construction failure returns retryable 503; invalid signature returns 401 with no signed success body.
- A duplicate request after a lost response receives a newly signed valid acknowledgement without replaying stock/payment effects; S1 verifies retry acceptance.
- Optional member does not become required in `PORT_METHODS`; bound JSON-only result avoids arbitrary headers, status overrides or redirects.
- Existing JSON/urlencoded ingress remains; WayForPay callback Content-Type is UNKNOWN. Do not globally accept missing/text content types without live evidence and review.

### Status mapping proposal (fact statuses, not order statuses)

| Vendor status | Port fact status | Rule |
|---|---|---|
| `InProcessing` | `processing` | Wait; no payment applied |
| `WaitingAuthComplete` | `authorized` | Current core leaves attempt status unchanged and raises unexpected-provider-status attention; no capture support |
| `Pending` | `processing` | Antifraud review is not payment success |
| `Approved` | `succeeded` | Only with valid signed binding and exact amount/currency |
| `Expired` | `expired` | May later receive a late success under existing rules |
| `Declined` | `failed` | Preserve bounded reason code only |
| `RefundInProcessing` | `status:null` initially | Preserve raw status/attention; do not regress a succeeded attempt or invent a completed refund |
| `Refunded` / `Voided` | `reversed`, conditional | Only after S1 confirms full reversal/amount semantics; otherwise `status:null` and attention |
| Other / casing not validated | `status:null` | Unknown-provider-status attention, no guessed successful settlement |

- `modifiedAt` is required by the port; authoritative change time/order guarantee is UNKNOWN in this research. `settlementDate` is not assumed to be that clock.
- S1 must establish a safe timestamp mapping; missing/invalid ordering evidence must not be replaced with receipt time and presented as provider chronology.
- `processingDate` is outside the documented callback HMAC and may be blank; it is not an authenticated ordering source. Core currently rejects older facts before success and advances the clock for unknown statuses (`apply.ts`, `payment-facts.service.ts`). [Status contract](https://wiki.wayforpay.com/en/view/852117).
- Activation requires either an authenticated clock or an explicitly reviewed WayForPay-specific ordering/reconciliation rule (ADR 0062 if needed). It must accept reordered verified Approved after Expired, prevent unknown/unsigned timestamps suppressing success, and reconcile refund notifications without regressing settlement. Do not change all providers or pretend receipt time is provider chronology.
- Stub-tested code may merge with limitations labelled; live enablement remains blocked until S1 proves clock/rule, callback transport/ack, create recovery and full-refund/operator resolution. Env and managed activation follow the same gate; no live-readiness claim from stubs.
- `refundAmount`, `finalAmount` and reversal interpretation are independently verified; card storage stays system/last4 only, never full mask/authCode.

### Configuration and managed integrations

| Setting | Proposal |
|---|---|
| `WAYFORPAY_MERCHANT_ACCOUNT` | Required when enabled; server only; manifest field `merchant_account`, purpose `outbound` |
| `WAYFORPAY_SECRET_KEY` | Required when enabled; manifest field `secret_key`, purpose `outbound`; same credential verifies/signs callbacks |
| Merchant domain | Derive `merchantDomainName` from trusted `STOREFRONT_PUBLIC_URL.hostname`; no new `WAYFORPAY_MERCHANT_DOMAIN` in v1 |
| `PAYMENT_PROVIDERS_ENABLED` | Add `wayforpay`; supports coexistence with Monobank/LiqPay |

- Match current LiqPay manifest precedent for multiple outbound fields; export value-redacting `validateIntegrationSecret` and localized setup help.
- Follow the slice 2 provider-package contract (`docs/plans/2026-11-27-integrations-slice2-payments-shipping.md` section 0, branch `feature/integrations-slice2-core`; types in `packages/core/src/integrations/provider-runtime.ts`): `fluxkit.secrets` with both fields under purpose `outbound` (several fields per purpose allowed there), env names starting `WAYFORPAY_`; export `createOutboundClient(secrets, context)` returning the port with no network in construction and every request through `context.transport.start(signal, ...)`; export pure `locateWebhook(input)` returning `{reference?, providerPaymentId?}` or null; optional `checkCredentials` (read-only CHECK_STATUS of an unknown reference is UNKNOWN as a probe, S1); no `accountIdentity` in v1.
- The signed acknowledgement must be built by the same bound credential version that verified the callback (slice 2 selects the version per webhook).
- If registered merchant domain must differ from the shop hostname, that remains UNKNOWN/S1 and needs an explicitly approved configuration extension.
- Env runtime works independently of integrations slice 2. Stored keys remain candidates until that subsystem supports safe activation for this provider.
- Do not create a second credential resolver; after slice 2, reuse its env precedence, immutable versions, attempt binding and revocation gate.
- Account/key changes must not verify, refund or acknowledge old attempts with a new merchant identity; keep referenced credentials available under that subsystem's rules.
- Add matrix `providers-payment-wayforpay`: missing either field refuses startup; dummy credentials load without network; unsupported currency fails.
- Extend `providers-deleted` to remove WayForPay and prove core/API do not import it; explicit request for the deleted provider fails startup.
- Add processor/dependency records and plugin README with honest stub-only/S1 status, capabilities, removal instructions and all unresolved facts.

## Part C — cash on delivery (PR3a core; PR3b Nova Post)

### Model and ADR decision

- Recommend a separate core payment method `cod`, realized through a shipping-provider COD capability, with no `PaymentProviderPort` plugin and no fake online attempt.
- An invoice URL, online expiry, signature verification and online refunds do not describe collection by a carrier; forcing those operations into `cod` would create misleading no-ops.
- Shipping alone cannot own the choice: checkout intent, stock, deadlines, order status, admin settlement and email belong to core orders/payment-method policy.
- New ADR partially supersedes ADR 0032 §4 and ADR 0017/0029: adds a COD-only `fulfilled_unpaid` order status and settlement transition.
- Keep existing online `awaiting_payment -> paid -> fulfilled`; do not add general `fulfilled -> paid` or redefine existing fulfilled orders as unpaid.
- `fulfilled_unpaid` means dispatched/fulfilled operationally, collection not confirmed; paid and fulfilled timestamps remain distinct.
- This is a deliberately bounded state-machine extension, not the complete derived payment/fulfilment model envisioned in ADR 0004.

| Transition | Actor / precondition | Stock and money effect |
|---|---|---|
| New -> `awaiting_payment` | Checkout, eligible COD | Reserve; paid_at NULL; method cod |
| `awaiting_payment` -> `fulfilled_unpaid` | Admin dispatch; COD, confirmed active waybill, no cancellation claim, all stock ready | Commit ALL reservations atomically or roll back; fulfilled_at set; paid_at NULL |
| `fulfilled_unpaid` -> `fulfilled` | Admin confirms gross collection against total and payout evidence | Stock effect `none`; paid_at/reference set, fulfilled_at preserved; one COD settlement event |
| `awaiting_payment` -> `cancelled` | Existing actors, only after safe waybill cancellation/reconciliation | Release active reservations; no refund |
| `awaiting_payment` -> `expired` | System, dispatch deadline, no live/uncertain waybill | Release active reservations; no online expiry deferral |
| `fulfilled_unpaid` -> `cancelled` | Admin closes confirmed refusal/return, reason required | `release_unsold`; committed stock stays sold until explicit return adjustment |

- Reuse `OrdersService` as sole status writer, append-only status journal and outbox; method-aware guards prevent online/manual orders entering COD transitions.
- ADR 0061 explicitly adds `order.cod_dispatched` with `{orderId, orderNumber, status:"fulfilled_unpaid"}` and `order.cod_settled` with `{orderId, orderNumber, status:"fulfilled"}`. COD emits these once, NOT existing `order.paid`/`order.fulfilled`; their payload/status/timing contracts stay intact for online/manual orders.
- Select stock effects, timestamps and events by transition + method, not just target/source status. COD dispatch rejects every shortage/non-active reservation and rolls back the whole stock/status/event transaction; do not inherit the awaiting-payment backorder-deferral branch. Settlement changes payment fields/status/journal only, never fulfilledAt or stock. Mail handlers subscribe explicitly to COD events.
- COD “mark paid” is refused before dispatch in v1; prepayment requires cancelling/reordering, not rewriting a COD shipment.
- Generic `markPaidIn` refuses **every COD order** under its order lock with `order_not_payable`, including pre-dispatch. Attempt creation also refuses COD under that lock, irrespective of provider override.
- A verified online success bound to COD still commits the attempt fact/journal; `order_not_payable` routes it through existing late-payment/full-refund attention (or duplicate handling when applicable), without COD settlement or stock. Never return `invalid_transition`, which would roll the fact back.
- Add dedicated `POST /admin/orders/{id}/cod-settlement` under `orders.write`, with the same row lock; do not relax generic mark-paid. Admin “Confirm COD payout” collects the fields below and is offered only after dispatch.
- Do not run its old “paid commits active reservations” branch for dispatched COD; tests prove payment cannot commit stock twice.
- Admin “Dispatch COD order” uses the existing fulfilment endpoint with method-aware admission; “Prepare COD label” keeps the existing label route guard `orders.write` (`shipments.controller.ts`); no permission change. “Confirm COD payout” and “Close COD refusal/return” remain in order detail after terminal tracking stops; financial closure never means physical restock. Server guards mirror these UI hints.
- For COD, waybill preparation admits eligible awaiting-payment orders and uses a COD stock dry-run; online orders still require paid.
- Generic terminal-status, account/admin filters, export, retention/anonymisation and email guards must recognize `fulfilled_unpaid` as unresolved operational work.

### Reservations, deadlines and switching

- Choose a separate pre-dispatch deadline: `ORDER_COD_DISPATCH_TTL_HOURS`, default 72, integer 1..720; snapshot it into existing expires_at at placement.
- It is not a payment deadline. Online TTL/three-minute margin/30-minute deferral never apply to COD; free orders keep existing behavior.
- Until a waybill claim, reservations expire after that deadline plus existing grace; MAX_OPEN_ORDERS still counts awaiting COD orders.
- Choose ONE reservation mechanism: persisted `reservation.expiry_held` (default false), checked in `expireOne` under the same inventory/reservation locks as status/expiry. Candidate-query exclusion is only an optimization; no order lookup while holding inventory locks. This is smaller than rerouting the generic sweep and protects stale selected candidates.
- COD lock order is order -> shipment -> inventory (existing product/variant/level/reservation order within inventory) for create, dispatch, reconcile, cancel and their result transactions; carrier I/O is always outside transactions.
- Before create I/O, check deadline/all reservations active, set their hold markers and persist a pending shipment operation claim/token in one transaction. If the sweep expired a reservation first, claim creation fails and no carrier call occurs. A hold has no automatic time limit; a long-hold timestamp is not the safety mechanism.
- Before cancel I/O, persist a cancellation claim/token under order -> shipment locks. It blocks dispatch, another create and competing cancel/reconcile results. A crash leaves a visible recoverable claim, not permission to send again.
- Dispatch-first: the cancellation claim is admitted only for a COD order still `awaiting_payment`, checked under the order lock; once dispatched (`fulfilled_unpaid`) the generic waybill cancel path refuses (the shipment may still read `created`), and only "Close COD refusal/return" applies. Tests cover dispatch winning and cancellation winning.
- Fence create/reconcile/cancel/tracking completions by shipment ID, operation token and expected state; stale responses may trigger reconciliation/attention but cannot clear a newer claim/hold or restore a cancelled waybill. Do not repeat an uncertain external write without proof of non-acceptance.
- Definitive create failure or confirmed cancellation clears holds under inventory locks; expired orders release active reservations in that transaction, otherwise restore original dispatch-deadline expiry eligibility. Dispatch commits held stock and clears markers atomically.
- For COD, a missing waybill after five minutes is NOT conclusive failure: suppress the current generic age-based fallback. Ambiguous create/cancel/lookup retains claim/holds until authoritative carrier evidence confirms absence/cancellation or the active waybill is recovered.
- Order expiry and customer/admin cancellation refuse release while a live/uncertain waybill or cancellation claim exists; only confirmed safe resolution or dispatch clears the hold. Job 1 skips blocked orders; the generic sweep rechecks the hold even after its candidate read and after any long-hold date. `fulfilled_unpaid` has no active reservations to expire.
- Overdue claims stay in an admin operational queue; shipping staff reconcile the carrier, order staff close/dispatch. The 72-hour deadline stops automatic release at the durable claim; elapsed time never substitutes for carrier evidence.
- Keep online<->COD switching disabled after placement (§A); no deadline reset, no outstanding invoice versus carrier collection race.

### Settlement, refusal and returns

- Recommend manual confirmation against payout/bank evidence in v1. Tracking 10 means transfer sent, 11 received; neither response includes a COD amount in the supplied research.
- Codes 9/10/11 currently all normalize to delivered in `status-map.ts`; delivered is terminal and polling stops, so observing 9 does not guarantee later observation of 11.
- Show carrier code/time as evidence, not settlement; ordinary tracking remains unchanged for v1. Automatic settlement needs a later amount-aware payout source/polling design.
- Admin enters payout reference and gross collected amount/currency; gross must equal the order total. Persist optional net remitted separately (minor units, same currency); carrier fees must not make a fully collected order appear underpaid.
- One durable payout line per COD order, bound to shipment/waybill: database uniqueness on `(carrier, payout_reference, waybill)` and on order ID. Canonicalize bounded references; derive carrier/waybill from the locked shipment, never caller-selected unrelated parcels. The same batch reference may have different waybills, but a line cannot settle two orders.
- Same line/amounts replay; conflicting data refuses. Payout write, status/payment fields and COD settlement event commit atomically under order -> shipment locks; no stock action. References/banking evidence stay out of event payloads and logs.

| Tracking signal | v1 action |
|---|---|
| 102 return ordered / 103 refusal | Show return attention; admin confirms carrier return/cancellation; never auto-restock |
| 111 failed delivery attempt | Retry/attention; not proof of refusal, cancellation or physical return |
| 113 / 141 / 144 storage expired | Show exception/attention; verify return disposition; not proof goods reached the warehouse |
| 106 received and return created | Reconciliation required; no inferred financial reversal |
| 110 / 149 storage; 155 disposal | Operational attention; no paid/refund/restock inference |

- Before dispatch: cancel the remote waybill safely before releasing reservations; timeout/unknown keeps the hold and asks admin to reconcile.
- Refusal alone raises attention: keep the COD receivable open until payout or confirmed no-collection plus resolved return/loss disposition. “Close COD refusal/return” requires that evidence; physical stock adjustment remains separate.
- After dispatch: cancelled order records closure, not stock arrival. Admin inspects returned goods and uses existing inventory `return` adjustment per variant/location.
- Decision: keep returns/restock OUT of v1 order flow. An idempotent quantity-bounded receipt needs a return-line ledger and is not small enough for this scope. Existing inventory `return` adjustment has no deduplication: retries or two operators can double-adjust.
- Admin closure checklist states: verify physical receipt, inspect sellable quantity, search existing stock movements by order/waybill, then make one manual adjustment with order reference/reason; verify its result before retrying. No “restock” button or automatic quantity write in COD closure. Partial/damaged/lost returns stay operator decisions; document the known double-adjust risk in the guide.
- No automated return shipment, payout reversal or online refund for COD in this scope; a settled order's later return stays the existing manual process.

### Carrier request, eligibility and fee

- Extend shipping port additively: optional COD capability metadata and optional `WaybillRequest.cod` with integer `amount`/currency; absent means unsupported/no COD.
- Add `shipping_method.cod_enabled` default false; true requires an enabled COD-capable provider, configured agreement/profile, supported destination/service and UAH.
- v1 Nova Post: domestic UA eligible branches only after S1 validates them; postomat/PUDO/address eligibility is UNKNOWN and excluded until proven.
- Reject digital-only, store pickup, unrelated carrier, zero total, disabled method, incomplete COD settings and out-of-limit orders server-side.
- `PAYMENT_COD_ENABLED=false` by default; `cod` never goes in `PAYMENT_PROVIDERS_ENABLED` and is independent of `FEATURES_ENABLED`. Disabling it hides/refuses NEW COD checkouts only; all existing COD orders drain through preparation/dispatch/settlement/cancellation with pinned data, including those not yet dispatched. Keep their carrier/profile available; disabling/removing the carrier is a separate drain operation.
- `PAYMENT_COD_MAX_AMOUNT` is integer UAH minor units, required when COD is enabled; no permissive default inferred from the payout ceiling.
- Enforce positive total <= configured cap <= verified agreement/destination/payout-route limit, within core money bounds. The researched 399,999 UAH cash ceiling does NOT establish the IBAN limit. Units, agreement limits and eligible services are S1 activation gates; no permissive production cap until verified.
- COD amount is the locked server `sales_order.total_amount`, including shop-charged shipping/discounts/taxes; exclude carrier-on-delivery charges and carrier commission already outside that total.
- COD amount is not `declaredValue`: current shipment creation defaults declared value to subtotal and allows admin override; keep those concepts distinct.
- Pin the immutable COD profile version ID on the ORDER at placement (PR3b column on `sales_order`), so an order without a label drains with the profile it was placed under; the shipment copies the order's pin and snapshots COD amount/currency before carrier I/O; no per-shipment IBAN/TIN copy. A pinned version that is no longer usable fails closed with attention, never falls back to the current profile. Runtime resolves the pinned version, so edits cannot retarget in-flight work; keep referenced versions until closure/retention permits removal.

| Nova Post v1.0 field | Proposed source / rule |
|---|---|
| `services[].serviceCode` | `COD` |
| `services[].serviceName` | `PaymentControl` (“Контроль оплати”), not a silent fallback to MoneyTransfer |
| `serviceId`, `shipmentParcelRowNumber` | Required serviceId/value UNKNOWN; whole-shipment row uses null only after S1 confirms request validity |
| `services[].amount` | Snapshot server total; wire units UNKNOWN, so no use of declared-value round-up helper |
| `payerType` | `Recipient`, the only allowed value stated by the API research |
| `contractNumber` | New COD-specific contract setting; do not assume existing freight payerContractNumber is interchangeable |
| `additionalParameters.cod.bankAccount.amount` / `currencyCode` | Same collection total, exact wire units and contract currency confirmed in S1 |
| `bankAccountId` / `bankAccountName` | Merchant EDRPOU/TIN / IBAN from validated COD settings |
| `description` / `commissionPayer` | Bounded order-reference purpose / explicitly `Recipient` for v1, subject to agreement confirmation |

- Proposed Nova Post settings object `cod`: contractNumber, bankAccountId, bankAccountName, currencyCode, verified serviceId if required; server-only, never storefront config.
- Bank-profile read/write is owner-only using the existing `integrations.manage` policy, with its sensitive-write protections; never return it through generic `shipping.manage` settings. Shipping staff receive readiness and profile version ID only.
- Coordinate storage/versioning with integrations slice 2 shipping-settings move; reuse its immutable version store and restricted API. If absent at PR3b merge, that storage/access prerequisite must land first; do not temporarily put bank data into today’s broadly readable settings blob.
- Shop bank/business data is not shopper data, but a sole proprietor's IBAN/TIN can be personal: extend existing D22 personal sender-profile classification, never classify all business data as non-personal.
- Profile versions have D22 restrictions; the shipment FK does not grant banking access. Customer exports include method/collection amounts, not IBAN/TIN. Unsettled COD remains retention-ineligible; age settled COD from settlement (`paidAt`), cancelled/expired COD from closure, never dispatch (`fulfilledAt`); unresolved return/payout work prevents erasure.
- Research public tariff is 2% + 20 UAH, with card/business exceptions; API calculation does not provide a commission quote in the readings.
- Show the localized text note above, with tariff link when the exact owner-approved page is confirmed; do not compute/add an amount or call it a guaranteed tariff.
- Research explicitly leaves the default commission payer UNKNOWN. Recipient payment is our proposed explicit configuration, not a verified vendor default.
- Owner must confirm COD agreement, destination eligibility, bank account, tariff/payer and settlement evidence before enabling COD.

## Cross-cutting contracts, migrations and verification

| PR | Migration / reversible change | Inventory |
|---|---|---|
| PR1 | A: nullable sales_order.payment_method only, plus syntax CHECK | Method D8 accounting; code-only method event uses existing outbox |
| PR2 | B: nullable refund resolution outcome/evidence reference/actor/time; existing refund row and journal retained | D14 evidence restricted; staff FK SET NULL; no raw bank statements or provider secrets |
| PR3a | C: COD status CHECKs, shipping_method.cod_enabled, reservation expiry_held, shipment operation claim/token and collection amount/currency, unique COD payout lines | D8/D13 accounting; internal hold/token IDs excluded; all columns classified |
| PR3b | Next free migration: COD profile-version pin on `sales_order` (copied to the shipment), settings extension, coordinated with slice 2 | Bank profiles D22 personal/restricted; no banking copies in shipments |

- Numbering agreed with the integrations sibling (2026-11-27): it takes migrations 0022 (integrations core), 0023 (payment bindings), 0024 (shipment bindings), 0025 (slice 3 master-key rewrap; updated later on 2026-11-27) and ADR 0060. This plan uses migrations from 0026 (A) and the next free one for C, and ADR 0061 (COD) plus 0062 if the WayForPay acknowledgement needs its own ADR; re-check on rebase. Never edit old ADRs/migrations.
- With the added refund-resolution migration B, allocate A=0026, then B and C/PR3b sequentially from the next free numbers; the sibling’s 0022–0025 and ADR 0060 reservations above stay untouched. ADR 0061 remains COD, 0062 remains the optional WayForPay port/ordering ADR.
- Every migration has generated up + handwritten down, removing only its journal row by exact `_journal.json.when` timestamp; test up/down/up/down on a disposable `_test` database.
- Down guards refuse loss of stored method intent, refund-resolution evidence, COD payout/profile/claim history, active holds or new statuses old code cannot represent; test clean reversal and populated refusal separately.
- Before PR3 schema finalization inspect current CHECKs/triggers for assumptions that fulfilment implies paid_at; relax only COD-specific cases with explicit invariant tests.
- Customer/account privacy erasure cannot orphan a live COD delivery/receivable; include new open-state checks, retention/export tests and code-only outbox/audit payloads.

| Contract / documentation | Required update |
|---|---|
| `docs/contracts/api.md`, `docs/api/orders.md`, `docs/api/payments.md`, `docs/api/shipping.md` | Discovery/change routes, optional placement field, intent views, COD state/action errors, signed acknowledgement |
| `docs/contracts/config.md`, `.env.example` | WayForPay vars/manifest, COD flag/cap/deadline, restricted versioned shipping COD settings and safe defaults |
| `docs/contracts/events.md`, `docs/contracts/email-templates.md` | Method-change event and distinct COD dispatch/settlement events, existing paid/fulfilled contracts preserved, compatible mail variables |
| `docs/contracts/README.md` | Register additive payment acknowledgement/referenceLookup and shipping COD extension members |
| `docs/contracts/personal-data-export.md`, privacy inventory and `docs/privacy/` | New accounting fields, banking exclusions, unresolved COD erasure guards and processors |
| `docs/api/openapi.json`, `packages/api-client/` | Export schemas and update handwritten types/methods plus contract tests; preserve old queued/client payloads |
| `docs/files/`, module/plugin/app READMEs, `docs/dependencies.md`, `CHANGELOG.md`, `docs/HANDOFF.md` | Scope-specific files, setup/removal, limitations, state, S1 evidence; these are future PR edits, not this task |

- SemVer minor only for genuinely additive fields/routes/optional members. Explicitly record the COD-only omission rejection and tightened invoice retry admission as validation/behavior changes; legacy replays survive, but do not describe all old-client behavior as unchanged.
- PR3 adds a member to the public order-status type: treat as potentially breaking for exhaustive clients, not automatically “minor because opt-in”.
- Current contract says unreleased/pre-first-release; record that explicitly. After a release, a type-breaking change needs major + migration guide under §17, or a separately approved versioned compatibility design.
- Deployment order: schema/API capable of additions, then clients, then COD activation; old binaries must not process new COD statuses; no destructive downgrade.

### Required tests after approval (not run for this plan)

- TDD with failing-then-passing evidence: exact minor/major conversion, signed amount representations, basket fallback sums, COD caps and server-total selection after discounts.
- TDD: reservation reserve/commit/release, COD dispatch/settlement/expiry states, no double commit, backorder readiness, no release while remote create/cancel is uncertain.
- TDD: method switch/payment/expiry races, CAS/no-op setters, payment/checkout key replays, zero totals, invalid currency, amount mismatch, late success and unknown refund preservation.
- API integration uses real Postgres/Redis/Meilisearch where applicable; mock only provider HTTP boundaries, not services under test.
- PR1 tests old/new checkout clients, no/one/many methods, disabled race, CAS switch, stale choices, ownership/CSRF and unchanged legacy fingerprints.
- PR2 runs provider contract suite, synthetic signature vectors, local stub, no-network and secrets guards; test JSON acknowledgement for first/duplicate/unknown fact and DB failure.
- Preserve empty 200 for Monobank/LiqPay/fake; malformed/forged/oversized webhook, raw-byte dedupe, unsupported Content-Type and merchant mismatch have regressions.
- PR2 interleavings: crash before/after create, late URL before/after poll/webhook/expiry, prebound same-ID recovery, conclusive absent vs ambiguous not-found; never duplicate CREATE or resurrect a handoff.
- Refund tests: rate-limited/unclear answer freezes funds; aggregate decrease cannot invent a refund ID; evidence resolution/replay/conflict, not-accepted retry and reduced-finalAmount binding; attention-clear cannot resolve money.
- Ordering/transport tests: unsigned future/blank processingDate, unknown status then Approved, reordered Expired/Approved/refund notifications, ties, callback Content-Type, DB failure and post-commit signed ack.
- PR1 tests awaiting-customer same-provider/other-provider/legacy attempts refused while continue survives; local invalidation/false cancellation never unlocks; confirmed terminal unlocks; COD-only omitted new checkout refuses while legacy replay survives.
- PR3a races: cancellation claim vs dispatch/create/reconcile, stale result token, missing carrier lookup after five minutes, stale sweep candidate after hold, and claim beyond long-hold date. Assert no release/call on unsafe admission.
- PR3a tests all-or-nothing dispatch with late shortage, settlement preserving fulfilledAt/stock, unchanged legacy event payloads, new COD events/mails once, COD generic markPaid refusal and bound online-success refund without fact rollback.
- Payout tests: same line across two orders refuses, batch reference with distinct waybills allowed, gross vs net, concurrent replay/closure; return closure never restocks; restricted profile API and retention measured from settlement/closure.
- Storefront/admin Playwright stay on fake online provider; fake shipping gains COD capability for network-free COD placement/dispatch/settlement/return scenarios.
- UI coverage includes uk/en names, keyboard radios, single-method text, errors/retry, free/manual orders and stored-method Pay/change/continue flow.
- Matrix adds `providers-payment-wayforpay`, `payment-cod-on`, `payment-cod-off`, `payment-cod-ineligible`; COD on uses fake shipping and also runs without online providers.
- Re-run existing providers-payment-none/fake/monobank/liqpay, providers-nova-post and providers-deleted; deletion runs only in the CI disposable copy.
- Matrix asserts disabling COD refuses new COD placement but drains existing undispatched/dispatched orders including their waybills; missing carrier/profile capability fails closed with attention, never reroutes money.
- Update `.github/workflows/ci.yml` matrix; owner handles any required-check ruleset change separately (external write).
- Commands confirmed in root package.json: `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm check:boundaries`, `pnpm check:env`, `pnpm test`, `pnpm test:e2e`, `pnpm check:docs`, `pnpm check:licenses`, `pnpm audit:prod`, `pnpm openapi:export`, `pnpm feature-matrix <mode>`.
- Run relevant visual gate for checkout/order UI; independent QA plus payment/migration risk review precede merge. Record exact results, skipped checks and live UNKNOWNs.

## PR order and sibling coordination

| PR | Scope / merge prerequisite | Parallel work |
|---|---|---|
| 1 — Checkout payment choice | Vocabulary/discovery, column-only intent, safe pre-invoice/terminal choice, UI/admin/mail, tests/docs | First merge; no COD activation or WayForPay runtime |
| 2 — WayForPay | Plugin, ack/reference recovery, refund resolution, S1 activation gates, labels/matrix/docs | Plugin work may parallel PR1; integrate after rebase; stub merge does not enable live use |
| 3a — COD core | ADR 0061, state/stock/claims/holds, payout/admin/UI/mail, fake shipping and matrix | After PR1 (recommended after PR2); proves races without Nova Post uncertainty |
| 3b — Nova Post COD | Request fields, restricted profile/settings, units/limits and S1 gates | After 3a and slice 2 profile-version prerequisite; live activation separate |

- PR3a uses fake shipping with no banking profile; PR3b adds the Nova Post profile FK and restricted runtime resolution.
- Split PR3: core race/stock tests and review stand alone; carrier agreement and banking-profile uncertainty cannot hide failures in core. No production COD activation with only 3a.

- PR boundaries are acceptance boundaries; shared files (`provider-port.ts`, checkout, OpenAPI, manifests/config, HANDOFF, matrix) have one writer at a time.
- Integrations source: [admin integrations plan §12](2026-11-16-admin-integrations.md#12-implementation-slices-orchestrator-2026-11-16), ADR 0058, local refs `origin/feature/admin-integrations-runtime` and `origin/feature/admin-integrations-activate`.
- Observed cached heads: runtime `8381945c`, activate `f913f6fe`; these do not establish current sibling progress or payment/shipping readiness; no network verification here.
- Sibling `integrations-pay-ship` edits `apps/api/src/payments` registry (managed facade), create admission (binds a credential version), webhook (selects the bound version), refunds/reconcile/handoff. This plan touches create (stored method), webhook (acknowledgement) and handoff allow-list (WayForPay needs none with CREATE_INVOICE): those PRs rebase on the sibling's payments PR and coordinate before editing these files. Agree manifest fields and binding interfaces; PR1/B/C must not wait for slice 2 just to run env-backed providers.
- The named slice 2 plan and `provider-runtime.ts` are absent from this worktree at review time: preserved as orchestrator-supplied sibling contracts, not locally verified implementation. Verify both on the sibling branch/rebase before development. PR3b banking profiles explicitly depend on its versioned restricted store.
- If slice 2 lands first, rebase onto its resolver/client factories/settings ownership and use those paths; do not restore env-only clients over managed runtime.
- If these PRs land first, provide env-backed behavior plus manifests; sibling slice 2 adopts them and must bind WayForPay verification/ack/refund and COD shipment settings before managed activation.
- Discounts sibling touches checkout totals; its branch/head is UNKNOWN locally. Agree the authoritative priced-total interface and fingerprint compatibility before touching checkout.
- After either sibling merges, rebase the implementing branch, regenerate only its new migration metadata/OpenAPI, inspect combined changes, rerun total/expiry/idempotency/binding regressions.
- Never alter applied migrations or merge conflict resolutions by blindly taking one side; no sibling artifacts are edited by this planning task.

## Red zones requiring approval (AGENTS.md §14)

1. Payments: checkout intent, provider switching, WayForPay signatures/refunds/recovery/acknowledgement and COD settlement.
2. Data model: migrations A/B/C and carrier extension, refund evidence, hold/claim fields, payout uniqueness, status CHECKs/profile-version links, privacy and down guards.
3. Public contracts: routes, input/output fields, status type, port members, config schema, email variables and event semantics.
4. Order/stock/deadline logic: unpaid dispatch, no-effect settlement, expiry and cancellation guards; no broader totals rewrite.
5. New COD enablement flag and shipping capability; keep core/provider boundary, no optional-feature package or static plugin import.
6. External processors/data: WayForPay and Nova Post/NovaPay COD business/banking payload; owner confirms contracts and privacy notice.
7. Dependencies: no new npm dependency proposed; any addition needs separate reason/license/size/alternatives review.
8. Destructive DB tests only with explicit approved test scope on `_test`; real migrations, keys, live money/waybills, commit/push/deploy and external writes remain separately authorized actions.

## Risks

| Risk | Mitigation / release gate |
|---|---|
| Code/old ADR wording diverges | Current-code evidence table; never copy historical claims as present functionality |
| Choice races provider disabling or payment | Placement/current-state checks, order locks, CAS/idempotency, separate intent vs actual payment |
| New status breaks old clients/jobs | ADR, explicit SemVer decision, upgrade guide, exhaustive consumer/schema/retention tests |
| COD label exists while reservation expires | Durable operation claim + expiry_held checked under inventory locks; safe carrier resolution only |
| Tracking falsely proves payout/return | Unique referenced payout line; separate manual return checklist; repeated inventory adjustment remains a documented v1 risk |
| COD amount/commission units wrong | S1 unit gate; integer server total; no commission calculation or declared-value rounding reuse |
| WayForPay timestamp/refund behavior absent | UNKNOWN gates; no invented facts, IDs or refund success; operator attention |
| Lost create cannot be reconciled | Optional referenceLookup, prebound UUID, CHECK_STATUS, no blind replay |
| Signed ack stops retries before commit | Reply only after handling; duplicate-safe regeneration; same bound credential instance |
| Managed credentials or discounts land concurrently | Shared-file ownership, rebase checkpoints and combined regression suite |

## Review fixes (2026-11-27)

All F1–F14 were checked against the cited code (and WayForPay docs for F5/F7/F8); accepted, with F10’s explicitly chosen manual-return limitation.

| Finding | Verified evidence -> revision |
|---|---|
| F1 | `payment-create.service.ts` invalidateOpen; `payment-reconcile.service.ts` invalidate -> continue existing invoice; replacement waits for proven terminal/cancellation, including legacy retries |
| F2 | create admission + `orders.service.ts` markPaidIn + `payments/outcome.ts` -> locked COD rejection; verified success recorded/refunded without COD/stock effect |
| F3 | `shipments.service.ts` cancel/reconcile -> pre-I/O cancellation claim, fenced results, order-first locks, no age-only absence proof |
| F4 | `reservations.service.ts` expireOne -> persisted expiry_held final-lock check; stale-candidate and beyond-long-hold tests |
| F5 | `binding.ts`, `refund.ts`, payment facts/admin -> full refund freeze, uncertainty mapping, evidence resolution action and binding/S1 gate |
| F6 | create recordLate + payment schedule -> fenced prebound-ID late URL recovery; explicit paid/expired/absent exits and crash tests |
| F7 | `apply.ts` stale check + facts clock update -> authenticated clock or reviewed provider rule; reordered/unknown facts and transport gate |
| F8 | trusted providerRequest URLs + invoice contract -> apiVersion 1, serviceUrl, explicit paymentSystems, UNKNOWN returnUrl and status polling |
| F9 | order stock/effects/record + events contract -> all-stock atomic dispatch, payment-only settlement, distinct COD events preserving old payloads |
| F10 | admin mark-paid schema + inventory adjustment -> unique carrier/reference/waybill payout lines, gross/net; manual restock checklist and double-adjust risk |
| F11 | checkout replay + store payment views -> COD-only omission 409, replay preserved, shared eligibility and existing-order drain |
| F12 | shipping settings response + privacy retention -> verified cap/units, owner-only versioned profiles, shipment version pin, settlement/closure aging |
| F13 | email messages + order-details + admin order-actions -> method-aware deadline/label/settlement copy and named operational controls |
| F14 | Part A/quiz -> no method journal or ordering variable; safe current-state setter, eight aligned questions, PR3 split |

### Re-review (same model, 2026-11-27)

Verdict rework with F1–F9, F11–F13 resolved; F10 and F14 partly (manual restock risk and post-terminal switching are deliberate, owner quiz 2 and 5). Fixed by the orchestrator: prebound send fence (blocker), dispatch-first cancel admission, COD profile pinned on the order at placement, existing trusted-URL rule (HTTP local/e2e kept), label route keeps `orders.write`, quiz wording (Q2, Q3, Q4, Q5, Q7).

## Owner quiz (по одному вопросу, три варианта; ответы до реализации)

1. **Как моделируем COD и делим реализацию?**
   - **Метод ядра, `fulfilled_unpaid`, PR3a ядро/fake и PR3b Nova Post (Рекомендуется).** Сначала проверяем склад и гонки, затем договор/адаптер; порядок PR1 → PR2 → PR3a → PR3b.
   - Отдельные статусы оплаты/исполнения. Гибче, но существенно шире этой задачи.
   - COD как платёжный плагин. Потребуется переосмыслить онлайн-порт.

2. **Когда разрешаем менять онлайн-метод?**
   - **До счёта или после доказанного несписания денег по прошлой попытке (Рекомендуется).** Активный счёт продолжаем; переход online ↔ COD после оформления исключён.
   - Только до первой попытки вообще. Проще, но после отказа нужен новый заказ.
   - Добавить отмену активного счёта. Отдельный объём после S1; смена только после подтверждения провайдера.

3. **Что делать со старым клиентом без paymentMethod в COD-only магазине?**
   - **Новый заказ с суммой больше 0 — 409, старый повтор — прежний заказ (Рекомендуется).** Не создаём заказ без выбранного способа получения денег.
   - Автоматически выбирать COD при допустимой доставке. Меняет согласие клиента; потребуется пересмотр плана.
   - Отключить COD-only режим до обновления клиентов. Сохраняет старый API ценой ограничения запуска.

4. **Как подтверждаем выплату COD?**
   - **Администратор вводит идентификатор выплаты и валовую сумму (Рекомендуется).** Доказательство: строка выплаты Nova Post/NovaPay или банковская выписка с номером накладной и суммой; строка привязана к накладной и уникальна; чистую выплату храним отдельно, если известна.
   - По коду трекинга 11. Сейчас нет достаточного доказательства суммы; запуск блокируется до нового исследования.
   - По автоматическому реестру выплат. Нужен отдельный API и план сверки.

5. **Оставляем возврат товара на склад ручным в v1?**
   - **Да, текущая корректировка склада с чек-листом (Рекомендуется).** Отказ закрывается по статусу возврата у перевозчика и физической приёмке; закрытие COD не пополняет склад; риск двойной ручной корректировки явно остаётся.
   - Добавить идемпотентную приёмку возврата. Нужны строки возврата, ограничения количества и отдельное расширение объёма.
   - Не пополнять склад до отдельного модуля возвратов. Безопаснее для повторов, но задерживает продажу возвращённых товаров.

6. **Как открываем и допускаем WayForPay к работе?**
   - **CREATE_INVOICE; live только после S1 (Рекомендуется).** Переход по invoiceUrl, возврат на статус заказа вручную при отсутствии returnUrl; неопределённый refund закрывает оператор по доказательствам.
   - Purchase через POST-мост. Больше контрактов/CSP; S1 и правила неопределённых возвратов всё равно обязательны.
   - Отложить WayForPay, выполнить PR1 и COD. Отдельный запуск после исследования.

7. **Сколько держим COD до подготовки накладной?**
   - **72 часа до сохранённой заявки перевозчику (Рекомендуется).** Настраиваемый срок; удержание начинается с локальной записи заявки ДО запроса к перевозчику, после неё автоматическое освобождение прекращается, зависший резерв разбирают сотрудники доставки/заказов.
   - 24 часа до заявки. Быстрее освобождение; после заявки те же обязательные блокировки и ответственные.
   - Без срока до заявки. Больше зависших резервов; после заявки всё равно нужна ручная сверка перевозчика.

8. **Как показываем комиссию COD?**
   - **«Отдельно по тарифам перевозчика» (Рекомендуется).** Лимит суммы включаем только после проверки единиц и договора S1.
   - Справочный тариф с оговоркой. Нужны актуальные условия конкретного договора.
   - Рассчитанная комиссия в итогах. Расширяет денежную логику; нужен проверенный тариф/API.

## UNKNOWN — live S1 with owner's credentials

### WayForPay

- W1: merchant-account/key sandbox versus production rules, actual account/domain binding and required activation/website conditions.
- W2: orderReference maximum length/UUID acceptance; duplicate 1112 behavior; create idempotency and lost-response lookup semantics.
- W3: apiVersion 1, trusted serviceUrl delivery, invoice URL/lifetime, explicit card/applePay/googlePay allow-list, privat24 UNKNOWN; invoice returnUrl UNKNOWN and manual-return status polling; no-email behavior.
- W4: conflicting EN/UK signature example; actual scalar/array encoding, numeric amount canonicalization, empty/missing fields and response signatures.
- W5: callback Content-Type, full required field set, retry cadence/acknowledgement timing, IP ranges, rate limits and Retry-After.
- W6: CHECK_STATUS not-found response (1127), authoritative modifiedAt source/ordering/ties, settlementDate meaning and late/expired events.
- W7: full single refund response/attribution, uncertain rate-limit/non-acceptance proof, operator resolution evidence and reduced finalAmount binding; 1128 and Refunded/Voided semantics. Partial/multiple refunds remain out of scope.
- W8: REMOVE_INVOICE eligibility, response, already-paid/expired races, repeat removal and whether invalidation really prevents collection.
- W9: full currency list (UAH only proposed), amount/timeout min/max, limits, merchant settlement/PRRO obligations and processor terms.
- Activation gate (not stub-merge gate): S1 evidence for identity/signature/scalar money, callback transport/ack, safe ordering, lost-create/late-URL exits, full refund uncertainty/operator resolution and shopper polling. Any unresolved item blocks enabling a live shop; stubs stay labelled stub-only.
- Vendor links from research: [Create invoice](https://wiki.wayforpay.com/en/view/608996852), [Purchase](https://wiki.wayforpay.com/en/view/852102), [Status](https://wiki.wayforpay.com/en/view/852117), [Refund](https://wiki.wayforpay.com/en/view/852115), [Remove](https://wiki.wayforpay.com/en/view/1737356), [Codes](https://wiki.wayforpay.com/en/view/852131), [Test details](https://wiki.wayforpay.com/en/view/852472). No published test secret is copied here.

### Nova Post COD

- N1: UA PaymentControl availability for the owner's agreement; conflict with payment-on-delivery page listing PL/CZ/DE/RO; do not assume international docs prove UA support.
- N2: services[].amount and bankAccount.amount units/precision; serviceId requirement/value; whole-shipment null row; contract currency and required field names.
- N3: branch/postomat/PUDO/address eligibility and account-specific caps; 399,999 UAH cash payout does not prove the same cap for card or IBAN settlement.
- N4: bankAccountId EDRPOU/TIN validation, bankAccountName IBAN, agreement/contractNumber, commissionPayer acceptance and default payer (UNKNOWN).
- N5: actual tariff under the agreement/card/account; whether any unexamined API provides commission; public-page rates are not a quote.
- N6: tracking 10/11 meaning/timing/corrections, payout evidence/amount source (registers not researched), tracking after code 9 and real return completion signal.
- N7: refusal/storage deadlines, cancellation during transit, COD cancellation on return, return freight billing and no-double-collection behavior.
- N8: UA sandbox availability, chargeable production checks and settings/credential changes while a waybill is outstanding.
- Gate: COD remains disabled until units, agreement, destination eligibility, limits and a real safe waybill/return workflow are confirmed.
- Vendor links from research: [UA domestic shipment](https://api-portal.novapost.com/methods/methods/shipments/create-shipments/domestic-shipments-within-ukraine.md), [COD checklist](https://api-portal.novapost.com/checklists/cod-cash-on-delivery.md), [Payment on delivery](https://api-portal.novapost.com/methods/methods/payment-for-services-and-goods/payment-on-delivery.md), [Tracking](https://api-portal.novapost.com/methods/methods/shipments/tracking-shipment.md), [Calculation](https://api-portal.novapost.com/methods/methods/shipments/delivery-cost.md).

### Owner actions and completion evidence

- Answer the quiz and approve the named red zones.
- Supply WayForPay merchant credentials through approved server/managed-secret entry, a registered domain and public HTTPS callback origin; never paste keys in this plan/chat.
- Supply Nova Post key/environment, COD agreement, merchant IBAN and EDRPOU/TIN, COD contract/service details and a conservative configured maximum.
- Authorize each live payment/refund/waybill test separately with limits and cleanup/reconciliation responsibility; no production write follows merely from plan approval.
- Confirm payout evidence procedure, commission payer/tariff and privacy/processor notices; exact public tariff page URL remains UNKNOWN in the supplied notes.
- Each future PR reports actual checks, S1 not run/run, unresolved UNKNOWNs and remaining owner actions.
