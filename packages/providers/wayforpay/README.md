# WayForPay payment provider

**Stub-tested only; live activation blocked pending S1.** All test credentials, signatures and responses are synthetic, not vendor captures or live evidence. The package implements the isolated provider adapter and exercises the shared payment-provider contract. The API loads it (env `PAYMENT_PROVIDERS_ENABLED=wayforpay` or saved keys), but its code-owned stub-only gate keeps it from live use (see "Configuration and managed integrations").

## Purpose and capabilities

- `@fluxkit/provider-wayforpay`, code `wayforpay`, kind `payment`; Nest `providerModule` and payment metadata follow the existing plugins.
- UAH only; webhooks and stable attempt-UUID reference lookup. No partial/multiple refunds, remote unpaid invalidation or form handoff.
- `CREATE_INVOICE`, `CHECK_STATUS`, `REFUND`, all `apiVersion: 1`. No SDK, shopper contact fields, invoice `returnUrl`, hold/capture, PRRO or browser scripts. Payment systems are explicitly `card;applePay;googlePay`.
- Trusted `CreatePaymentInput.returnUrl` already identifies the storefront origin; its hostname supplies `merchantDomainName`. `webhookUrl` supplies `serviceUrl`. HTTP loopback origins remain usable for local tests. No new domain input or env setting.
- The network target is fixed to `https://api.wayforpay.com/api`. Code-owned `WAYFORPAY_READINESS = "stub_only"` blocks that transport even in development with complete credentials. Only explicit `WayForPayHttp({origin: "http://127.0.0.1:<port>", ...})` test construction can send. No env bypass.
- Invoice URLs allow only visible ASCII HTTPS `secure.wayforpay.com`, standard port, no userinfo, at most 2048 characters. Responses are capped at 64 KiB and redirects fail. Caller abort refuses locally before transport starts and propagates through body reading for status reads and refunds; a started CREATE is instead read for up to `WAYFORPAY_CREATE_READ_CAP_MS` (60 s, or the margin when larger) and then abandoned as `unavailable/create_read_cap` (owner decision 2026-11-30, ADR 0062 Open question 8). Construction makes no request. Nest loading emits only `wayforpay_stub_only`.

## Money, signatures and facts

- Integer quotient/remainder formats decimal amounts; exact decimal parsing rejects negative, exponential, fractional-minor and unsafe values. Signed numeric JSON lexemes retain their original spelling, including trailing zeros. UTF-8 HMAC-MD5 joins fields with semicolons in the approved operation order; digest encoding/length is checked before constant-time comparison.
- Strict parsing uses captured raw JSON bytes. Duplicate keys (including escaped aliases), nested/absent signed scalars, delimiter/control ambiguity, malformed UTF-8 and unpaired UTF-16 surrogates are refused. Empty signed string fields remain distinct from missing fields.
- Core `buildPaymentLines` provides the input display lines. Exact totals and quantity/unit products are checked with integers. A mismatched or ambiguous basket becomes one localized `input.description` line, count 1, for the exact server total. No totals are recalculated by the provider.
- Create computes `orderDate` and `orderTimeout` inside the final synchronous transport callback. It subtracts `max(fence.marginMs, 10000, http.providerTimeoutMs)` from the immutable expiry window, floors seconds and refuses below 300 seconds with local `not_sent/payment_window_too_short`. CREATE requires the API's `PaymentCreateFence`; a fence that refuses before `begin` resolves as local `not_sent`, passed through as the result.
- CHECK_STATUS requires signed merchant/reference/amount/currency fields, the exact expected merchant and attempt UUID, exact valid positive UAH money and the documented fact field order. Its existing core method signature has no expected order amount; the API must bind the resulting amount to the persisted attempt using core `bindFact`. No process-local binding cache is used.
- Status mapping: InProcessing/Pending → processing; WaitingAuthComplete → authorized; Approved → succeeded; Expired → expired; Declined → failed. RefundInProcessing/Refunded/Voided and unknown/case variants → null until S1. All facts use `new Date(0)` as an **unknown-clock sentinel**, never provider chronology. All callbacks and stub-phase reads expose `finalAmount:null`, `refunds:[]`, `card:null`; unsigned aggregates/timestamps never settle money.
- Generic 404, code 1127, missing/invalid signature or malformed responses are ambiguous `unavailable`; none proves absence. Never retry CREATE blindly after an uncertain outcome.

## Full refund and acknowledgement

- `refund(input, signal, dispatch?)` requires `full:true` and a per-claim `IntegrationTransportGate` before any send; absence returns local `not_sent/refund_dispatch_required`. The gate must perform the locked claim/deadline/hold/version checks from ADR 0062 §5. It replaces the default managed credential gate; gates are not nested. The caller must prove the amount equals the whole bound attempt and that no competing active refund exists.
- The refund request carries fixed code-only `comment:"order_refund"`; it does not send our refund UUID. Only a validated signed direct response to this claimed request can report succeeded (`Refunded`, reason 1100) or processing (`RefundInProcessing`, reason 1100). These are synthetic stub-contract semantics pending S1. Refund response signatures authenticate merchant/reference/status/reason, not amount/currency: the captured full request supplies that context. Malformed/unclear/refused/rate-limited/post-send-aborted replies remain `unavailable` (unknown), never resendable `rate_limited` or proof of non-acceptance. Polls never invent attributable refund IDs or timestamps.
- `invalidatePayment` returns local `{invalidated:false}` for valid non-aborted input. REMOVE_INVOICE is never sent. `buildCheckoutHandoff` returns local `not_sent/handoff_unsupported`.
- The shared core `PaymentProviderPort` declares optional refund dispatch and `webhookAcknowledgement(fact, now)`; its capabilities declare optional `referenceLookup`, which this adapter sets to true. Ack is exactly `{orderReference,status:"accept",time,signature}` over the verified fact reference and injected nonnegative safe Unix seconds. Reference must equal provider ID. The object has four scalar fields within ADR 0062 bounds.
- Managed verification and local acknowledgement use the same captured credential bundle and `context.transport.start`; revocation can deny acknowledgement. The API must call acknowledgement only after successful durable handling and bound authority checks, within its provider budget. Package tests cannot establish post-commit HTTP behavior.

## Configuration and managed integrations

| Manifest field | Environment key | Purpose |
|---|---|---|
| `merchant_account` | `WAYFORPAY_MERCHANT_ACCOUNT` | outbound |
| `secret_key` | `WAYFORPAY_SECRET_KEY` | outbound |

Both fields are required as one bundle. Local format policy requires 8–256 visible ASCII characters without spaces/semicolons; actual vendor credential rules remain W1. Validation errors name fields and redact values. `validateIntegrationSecret` and localized `integrationSetupHelp` are exported. `createOutboundClient(secrets, context)` is synchronous and makes no request; `locateWebhook` only extracts bounded, untrusted raw-JSON `orderReference` hints as both IDs. No `accountIdentity` or `checkCredentials` probe is supplied.

API integration reuses ADR 0060's existing resolver, immutable version binding and revocation; no env/old-key verifier fallback for bound attempts. The API's code-owned gate (`STUB_ONLY_PAYMENT_PROVIDERS` in `@fluxkit/config`, `docs/contracts/config.md`; no bypass variable) refuses this provider until reviewed live evidence and owner acceptance remove it:

- `NODE_ENV=production` with `PAYMENT_PROVIDERS_ENABLED` naming `wayforpay` stops the startup (`loadEnv`).
- Outside production the module loads with complete credentials and makes no request (`providers-payment-wayforpay` matrix mode); the registry reports it, but it is never an active provider: checkout lists it as `provider_unavailable` (no silent manual fallback), admission refuses it, `onlinePayment` ignores it. Other providers keep working.
- Managed: candidates can be saved; `activate` answers `409 rule_violation` / `integration_unavailable`; an enabled row is skipped with the code-only warning `wayforpay_stub_only`.

Merely installing the unused package does not fail other providers.

## Verification and integration follow-ups

Run Node 22, `pnpm build`, `pnpm --filter @fluxkit/provider-wayforpay test`, lint/types/format/boundaries/licenses. `*-unit.spec.ts` mock only external fetch; `operations.spec.ts` and `refund.spec.ts` run an actual loopback HTTP stub. A sandbox denying `listen(127.0.0.1)` cannot run those socket suites; that is an execution blocker, not a skipped or passing check. The test setup refuses non-loopback fetches. No startup, result or log contains credentials, PAN, raw body or provider error text.

The shared `checkPaymentProviderContract` runs with explicit body-signature, ambiguous-lookup and non-attributable full-refund scenarios. It removes/tampers signed fields, requires the declared direct refund outcome (`succeeded` for the successful fixture), checks polling does not fabricate refund attribution, and exercises abort refusal with the same dispatch gate. Separate refund tests preserve processing and unknown outcomes. Outgoing CREATE tests use three product lines, including UTF-8 text, and independent documented-order HMACs; the loopback stub validates REFUND request signatures.

Core provides opt-in reference-create recovery and evidence-resolution transition contexts, plus `bindFact`'s accounted-full-refund context. The binding exception permits zero only for one evidenced, durably succeeded full local refund and corroborating authenticated status; unexplained reductions, unknown/competing refunds and contradictory statuses are refused. Absent contexts retain legacy behavior. These helpers do not establish live provider semantics or implement API orchestration.

Wired in the API: reference-create fencing and recovery across all lookup paths, and status precedence (ADR 0062 §3, §4). Later PR2 steps wired the acknowledgement, refund holds and evidence resolution (`docs/files/api.md`), and step 5 the stub-only activation/eligibility gate, configuration and the `providers-payment-wayforpay` matrix/CI mode (ADR 0062 §7). The existing package transport gate already refuses live I/O. No live readiness follows from passing stub tests.

## S1 unknowns: W1–W9

| Gate | Required live evidence |
|---|---|
| W1 | Merchant/key sandbox versus production rules, domain binding and activation conditions |
| W2 | UUID reference length/acceptance, duplicate 1112, create idempotency/lost-response lookup |
| W3 | API v1, serviceUrl, invoice URL/lifetime, explicit payment systems, no-email behavior; invoice returnUrl remains unknown, manual-return polling required |
| W4 | Conflicting signature example, actual UTF-8/scalar/array encoding, numeric normalization, empty/missing fields, response signatures |
| W5 | Callback Content-Type/field set, retries, post-commit ack acceptance, IP ranges/rate limits/Retry-After |
| W6 | Authenticated absence schema/1127, chronology or approved precedence rule, settlementDate and late/expired events; can an invoice still be paid after a Declined status, and what evidence safely unlocks a retry (until then a Declined read writes no closure proof) |
| W7 | Full refund response/attribution, rate-limit uncertainty/non-acceptance/operator evidence, reduced finalAmount and 1128/Refunded/Voided meanings |
| W8 | Removal conditions, responses, paid/expired/repeat races and real non-collection evidence; removal stays disabled |
| W9 | Currency list, amount/timeout units and limits, settlement/PRRO obligations and processor terms |

Any unresolved required evidence blocks live activation. Stubs prove none of it. Partial/multiple refunds and remote removal remain disabled. Tests never contact WayForPay or use real credentials.

Further activation blockers (ADR 0062 Open question 9):

- No replacement of a Declined attempt before S1: the terminal-read closure is code-blocked (`blocked_until_s1`) and no authenticated-absence decoder exists, so a Declined attempt is not replaced even after `expiresAt + margin`.
- The reduced-final-amount exception and the succeeded-refund evidence generation in poll dedupe (ADR 0062 §5) stay unwired until S1/W7; every fact carries `finalAmount: null` and `refunds: []` until then.
- Our own refund's `RefundInProcessing` callback creates a refund hold. If the operator then resolves that refund `not_accepted`, the hold cannot be accounted for and no new refund is admitted until S1 release evidence exists.
- A late or duplicate payment of a held attempt queues no automatic refund; attention and the journal note `system:refund-obligation:<attemptId>:<reason>` record the obligation, which the S1 release path must queue.

Activation blockers from the final PR2 review (ADR 0062 Open question 10):

- O1: the `system:refund-obligation` note is a `system` journal row, hidden by the admin payment view, and after an admin clears `external_reversal` nothing raises it again (a `succeeded` attempt without refund work has no next check). A late or duplicate payment owed to the customer then leaves no visible trace. Before activation: show open obligations in the admin payment view (or stop an attention clear from hiding them), and make the S1 release path consume each note exactly once (a "fulfilled" note or a unique automatic-refund key per attempt and reason), with a test.
- O2: the production startup refusal of this stub-only provider depends on `NODE_ENV` being exactly `production`. Before activation, add a `deploy-smoke` assertion that the production image refuses `PAYMENT_PROVIDERS_ENABLED=wayforpay`; the other gate layers hold regardless.

## Removal and retained attempts

Before removal, disable new work and drain/reconcile outstanding attempts and uncertain refunds under their original bound credential versions. Keep referenced keys available under ADR 0060; do not delete evidence or resolve uncertainty by elapsed time. Then remove this package directory and its lockfile importer. Also remove `wayforpay` from `PAYMENT_PROVIDERS_ENABLED`, `STUB_ONLY_PAYMENT_PROVIDERS` (`packages/config/src/payments.ts`), the `providers-payment-wayforpay` matrix mode and its CI entry, the admin guide (`apps/admin/src/areas/integrations/provider-guides.ts`) and the `WAYFORPAY_*` lines of `.env.example`; core/apps must never import plugin internals. No provider tables or migrations exist in this package.
