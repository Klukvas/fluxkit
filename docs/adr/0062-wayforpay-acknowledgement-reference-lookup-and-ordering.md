# 0062. WayForPay: acknowledgement, reference lookup and ordering

Status: accepted pending owner review (2026-11-30); owner decisions on Open questions 7 and 8 recorded 2026-11-30.

Design for PR2 of the owner-approved [payment-choice plan](../plans/2026-11-27-payment-choice.md), Part B and quiz answer 6. Refines [ADR 0032](0032-online-payments.md)'s empty webhook response, provider-clock ordering and refund-list recovery for WayForPay only. Builds on [ADR 0059](0059-liqpay-form-handoff-and-urlencoded-webhooks.md) and [ADR 0060](0060-managed-provider-runtime-contract.md). This ADR specifies future implementation; no feature code or live verification accompanies it. PR1 precedes integration; COD remains PR3a/PR3b.

## Context

- `PaymentProviders.webhook` already selects `{port, versionId}` by untrusted bounded locator hints, preferring an attempt's immutable credential binding. `PaymentFactsService` rechecks webhook authority and commits effects/dedupe transactionally. Reuse both.
- WayForPay's proposed `CREATE_INVOICE` returns a GET invoice URL and uses our attempt UUID as `orderReference`. Prebinding that reference makes a lost create discoverable, but permits a lookup before the create has even been sent.
- The callback HMAC fields in the plan authenticate identity, amount/currency and status, **not a change clock**. `processingDate` and `settlementDate` cannot establish provider chronology. Current core rejects older facts before considering success; unknown facts also advance the stored clock.
- Refund has no documented local refund-ID field. Aggregate refund totals cannot settle an individual local refund. Current core freezes uncertain money correctly, but has no evidence-resolution operation.
- All vendor claims here inherit the plan's research limitations. This review is offline; synthetic fixtures establish implementation behavior, not WayForPay behavior. Specific code/plan conflicts are recorded under Open questions.

## Decision

### 1. Self-contained provider and v1 protocol

`packages/providers/wayforpay` exports `providerModule`, the payment port and ADR 0060 managed exports. Code `wayforpay`; UAH only; `partialRefunds:false`, `multipleRefunds:false`, `invalidateUnpaid:false`, `webhooks:true`, `formHandoff:false`, `referenceLookup:true`. No provider tables, app imports, SDK or new third-party dependency.

- Fixed API `https://api.wayforpay.com/api`; invoice URLs only `https://secure.wayforpay.com`, port absent/443, no userinfo, maximum 2048 visible-ASCII characters. Bounded 64-KiB responses, `redirect:"error"`, caller abort budget, no startup request or body/secret logs. Only test construction can inject a loopback stub origin.
- `CREATE_INVOICE`, `CHECK_STATUS`, `REFUND`: `apiVersion:1`. Create sends trusted `serviceUrl`, derives `merchantDomainName` from the trusted storefront URL's hostname, explicitly selects `card;applePay;googlePay`, omits shopper contact fields and unverified `returnUrl`. Keep authenticated order-status polling and manual-return instructions. No POST bridge, widget, hold/capture or PRRO.
- UTF-8 HMAC-MD5, semicolon joining and exact field/array order from the plan. Preserve signed scalar spelling; validate digest encoding/length before constant-time comparison. Parse the captured raw bytes, never a reserialized body. Duplicate/ambiguous signed-field representations are refused. Money converts with integer quotient/remainder and exact decimal parsing; no float money arithmetic. If core's display lines do not sum exactly, send one localized description line, quantity 1, for the server total.
- `REMOVE_INVOICE` is **not called** in v1. A valid, non-aborted `invalidatePayment` returns local `ok({invalidated:false})`; this never supplies non-collection evidence. `buildCheckoutHandoff` returns local `not_sent/handoff_unsupported`.
- Manifest outbound fields: `merchant_account` / `WAYFORPAY_MERCHANT_ACCOUNT`, `secret_key` / `WAYFORPAY_SECRET_KEY`. Both required as one bundle. No new domain variable. `createOutboundClient(secrets, context)` is synchronous, performs no network, and uses the supplied transport gate; pure bounded `locateWebhook` extracts `orderReference` as both IDs. No `accountIdentity` or `checkCredentials` probe until a harmless probe is established.

### 2. Optional acknowledgement after durable handling

Add these exact port declarations (a type specification, not an implementation):

```ts
export type PaymentWebhookAcknowledgement = Readonly<
  Record<string, string | number | boolean | null>
>;

webhookAcknowledgement?(
  verifiedFact: ProviderPaymentFact,
  now: number,
): Promise<PaymentProviderResult<PaymentWebhookAcknowledgement>>;
```

`now` is injected Unix seconds: a non-negative safe integer, obtained from the API clock **after** handling. The result is a plain JSON object with 1–8 own data properties, keys matching `^[A-Za-z][A-Za-z0-9_]{0,63}$`, strings at most 256 characters, numbers safe integers, no arrays/nesting/accessors/custom serialization, and at most 2048 UTF-8 bytes when serialized. The API validates before writing any response bytes. No headers, status overrides, cookies or redirects are expressible.

WayForPay returns exactly `{orderReference: verifiedFact.reference, status:"accept", time:now, signature}`; `signature` is lowercase 32-character HMAC-MD5 hex over `orderReference;accept;time` with the verifying bundle's secret. Reference must equal the fact's provider payment ID. Never take an acknowledgement field directly from unverified input.

`PaymentWebhookController.receive` retains the **same `selected.port` object** returned by `PaymentProviders.webhook`; it verifies, validates the fact, awaits `applyProviderFact`, then invokes the optional member on that object. It does not call `active()` again or reconstruct from current env/active keys. The retained `selected.versionId` still goes into `assertFactAuthority` before journal/dedupe mutation. Managed acknowledgement enters `context.transport.start` for local signing and rechecks active/draining authority; no remote request is needed. Revocation between commit and signing denies acknowledgement, not the committed payment. Bound attempts never fall back to a different verifier; unknown attempts use only the existing resolver's one selected active/env verifier, never a search through old keys.

All successfully handled dispositions receive the acknowledgement: applied, refused/stale/not-bound with their existing journal/attention behavior, duplicates (including a concurrent winner), and verified unknown attempts ignored under existing policy. An unknown attempt is not described as durably stored; its lookup/ignore disposition must complete successfully. A retry after commit signs a fresh time without replaying stock, payment or refund effects.

DB/selection/authority failures, thrown or failed acknowledgement results, invalid result shape and acknowledgement timeout return `503` with existing retry guidance. Bound the async acknowledgement wait by the API provider budget; its implementation performs only bounded admission and local signing, never remote I/O. Invalid signatures remain `401` without a signed accept body. Existing 64-KiB raw ingress, SHA-256 dedupe and JSON/urlencoded Content-Type gate remain; do not accept missing/text Content-Type speculatively. With no optional member, return exactly the existing empty `200` for Monobank/LiqPay/fake. Validate the member only if present; do not add it to mandatory `PORT_METHODS`.

### 3. Reference lookup, create fence and late URL

Add `readonly referenceLookup?: boolean` to `PaymentProviderCapabilities`; absent means false, a present non-boolean fails registry/contract validation. It promises a stable reference usable by `getPayment`, **not** CREATE idempotency or proof that any not-found response is conclusive.

For an opted-in provider, allocate the attempt UUID once and atomically insert `creating` with `providerPaymentId = id`, credential version, amount/currency, expiry and existing create-recovery schedule **before any CREATE transport**. The returned ID must equal this prebound ID. A different ID is malformed/uncertain, raises attention and never replaces it. Keep one live attempt, server totals and idempotency replay without another send.

Use one reference-recovery policy shared by job 11, `PaymentReadsService` (shopper status) and admin resync:

| Observation | Decision |
|---|---|
| `creating` abandoned past existing 2-minute recovery | Move to `create_unknown`; poll the prebound ID, never resend CREATE |
| Verified bound Approved | Apply normal settlement/late-or-duplicate refund handling, irrespective of local expiry |
| Not found before `expiresAt + margin` | No absent conclusion, closure or retry unlock; retain creating/create_unknown and scheduled work |
| Generic HTTP 404, code 1127 alone, malformed/unsigned answer, timeout | Ambiguous; backoff and attention, even after the horizon |
| Conclusive authenticated absence, observed by a lookup started at/after the horizon | Close an unresolved create only under the locked evidence rules below; preserve an explicit proof marker |
| Verified terminal non-collection | Record status; replacement requires the current-status confirmation below, not the callback's unsigned clock |
| Processing/unknown still present after expiry | Remain unresolved, eventually attention; local elapsed time never proves non-collection |

`margin = max(PAYMENT_PROVIDER_TIMEOUT_MS, configured providerTimeoutMs)` (currently at least 10 s), and the same value is used on all three paths. At the last synchronous transport-start point, **inside** the managed credential gate when applicable, recheck abort, recompute `orderDate` and `orderTimeout` from the current clock and immutable `expiresAt`, then immediately serialize/sign/start fetch. Do not reuse the admission-time duration. Conservatively reserve the create budget from the remaining window: `orderTimeout = floor((expiresAt - sendNow - margin) / 1000)` seconds; refuse locally with `not_sent/payment_window_too_short` if this is below 300 seconds. No upward rounding. S1 must confirm the vendor's timeout units/start semantics; this formula is the stub contract until then. A suspended worker resuming after closure/expiry cannot start a request. Tests pause at the transport gate, not just at method entry. No code claims an abort cancels a remotely accepted invoice.

For absence/terminal proof, snapshot the attempt's observed journal-ID set before the lookup; under order -> attempt locks recheck provider ID, credential binding, expiry/horizon, status and that no intervening observation or create completion changed that snapshot. A pre-horizon lookup completing later is insufficient. A previous success, refund indication or contradictory observation cannot be erased by absence; raise attention and retain work. For WayForPay, a fresh bound `CHECK_STATUS` Declined/Expired after the horizon may confirm non-collection only under the S1-approved current-status semantics. Callbacks alone do not unlock replacement. Store a bounded `system:reference-closed:<attempt UUID>:<SHA-256 observation-set digest>` journal note, without a fabricated provider fact/time. Include the confirming observation in that digest. `confirmedHistory` uses this generation-bound proof for WayForPay instead of comparing epoch timestamps; any later observation invalidates it until a fresh check. A provably local unsent CREATE can close immediately with its separate durable create-failure proof; prebinding must not make that proof disappear. An unclear/remote create failure cannot use this exception.

`record` and `recordLate` take order -> attempt locks on this path and carry the captured credential binding/expected prebound ID. Accept an allow-listed late URL only if identity/version match, the order is still awaiting payment, the invoice has not elapsed, no stronger fact or later create result superseded it, and status is `creating` or `create_unknown`. Set URL and `awaiting_customer` atomically, schedule at expiry. A late duplicate of the same stored URL is a no-op; never overwrite a different/newer URL. If a poll found processing, preserve processing and no recovered handoff. Succeeded/failed/expired/invalidated or an unpayable order never regain a URL.

This requires an explicitly guarded system `create_unknown -> awaiting_customer` transition (see §6 and Open questions). A status read alone cannot invent a missing URL. To handle an actual response arriving after `callPaymentProvider` timed out, add an **opt-in create-only late-result observer**, using the original promise and captured binding; it calls the same fenced recorder once, logs persistence failure safely and leaves reconciliation scheduled. It must not resend CREATE or alter timeout behavior for existing callers. If the process died or no URL was obtained, status-only recovery is honest; no new invoice or guessed URL.

For Monobank/LiqPay/fake, keep absent capability and existing create-result/`recordLate` branches, null-ID crash closure, request payloads, timing, state effects, refund-ID recovery, signature checks and empty webhook response byte-identical in regression fixtures. In particular, LiqPay's local `order_id` is not an opt-in to this new recovery policy.

### 4. WayForPay ordering is status precedence, not a clock

Keep required `ProviderPaymentFact.modifiedAt: Date`. WayForPay emits the constant `new Date(0)` as an explicitly documented **unknown-clock sentinel**, never receipt time or any unsigned provider timestamp. Reject other clocks from this adapter at the API boundary. Store that sentinel with normalized fact metadata to satisfy the existing paired status/time and journal CHECKs; no clock migration is needed. WayForPay admin/API/export projections expose `providerModifiedAt:null` for this sentinel (including journal entries), with documentation saying chronology is unavailable. `createdAt` remains the local observation time, labelled as such.

Keep `normalizeProviderFact`'s implementation unchanged: all valid WayForPay facts tie at the sentinel, so its existing transition table provides the following status precedence. The API's WayForPay observation/persistence policy prevents diagnostic metadata from replacing a settled view; no plugin imports in core and no synthetic increasing timestamps.

| Evidence / current state | Effect and tie rule |
|---|---|
| Verified Approved, any state except succeeded | Succeeded wins, including after Declined/Expired/local invalidation; `markPaidIn` once, normal late/duplicate outcome and automatic refund |
| Approved, already succeeded | No second order/stock effect; retain established settlement; contradictory money is attention, not overwrite |
| Declined/Expired, live state | Close failed/expired; between those closed states retain the first state; neither outranks later Approved |
| InProcessing/Pending, creating/create_unknown/awaiting_customer | Processing; identical processing observation changes no status |
| Processing after closed/succeeded | Never reopen or regress; contradictory evidence stays journaled/attention and invalidates non-collection proof |
| WaitingAuthComplete | No capture or settlement; unexpected-provider-status attention |
| Unknown status, RefundInProcessing, unvalidated Refunded/Voided | Observation/attention only; never advance chronology, clear settlement or finish a refund |
| Validated reversed after S1 | Succeeded remains succeeded; record reversal evidence separately. Before settlement, retain payment state with external-reversal attention rather than infer an Approved payment |

Raw-body duplicates keep the existing dedupe semantics. All other ties follow this table, not receipt order as a claim about the provider. Unknown/blank/future `processingDate` cannot suppress success. A refund notification received before Approved must not block the later verified success; it also must not trigger another refund merely because an aggregate exists.

A signed RefundInProcessing/Refunded/Voided observation creates a **journal-derived refund hold**, including before Approved. Accepting Approved preserves that hold. Check it under the attempt lock in automatic refund admission, manual refund admission and immediately before sending an already-requested refund. An unexplained refund indication blocks all three, regardless of `needsAttention` or attention-clear; unsigned aggregate changes alone never prove a refund completed. Release the hold only when the indication is accounted for by the one durably succeeded local full refund plus corroborating authenticated status, or S1-established authoritative evidence conclusively disproves the indicated refund. In the stub phase, unexplained external reversal stays held/attention; no invented settlement or retry. This is an API policy over existing journal evidence, not a new refund status/table. Test reversal -> late Approved -> automatic worker, manual requests, an already-queued send, and attention-clear; none may send a second refund.

Financial evidence has a separate monotonic rule: callbacks' unsigned `refundAmount`/`finalAmount` never mutate accounting (map `finalAmount:null`, `refunds:[]`). A credential-authenticated status read may supply a validated final amount after S1 establishes its meaning. Once zero is accepted against our durably succeeded full refund (§5), an older Approved reporting the full amount cannot restore it; keep zero and journal the contradiction without paying/refunding twice. Unknown/authorized/refund-progress observations do not replace settled `providerStatus`, `finalAmount`, card or outcome. Refunds never change the order status.

| Vendor status | Port status | Stub/live rule |
|---|---|---|
| `InProcessing`, `Pending` | `processing` | Wait |
| `WaitingAuthComplete` | `authorized` | Attention; no capture support |
| `Approved` | `succeeded` | Signature plus exact bound identity/amount/currency |
| `Expired` | `expired` | Late Approved still accepted |
| `Declined` | `failed` | Bounded reason code only |
| `RefundInProcessing` | `null` | Attention; no refund completion |
| `Refunded`, `Voided` | `null` in stub phase; conditional `reversed` after S1 | Requires confirmed full reversal/amount semantics; never inferred success or local refund attribution |
| Other/unvalidated casing | `null` | Unknown-provider-status attention |

### 5. Full refund uncertainty and evidence resolution

Only one full active refund is permitted. Existing `decideRefund`/`remainingRefundable` already count requested, processing, unknown and succeeded against the whole amount. A failed row permits a separately requested new full refund only after proven non-acceptance; no partial/multiple-refund support is introduced.

The adapter sends the required fixed code-only comment and exact amount/currency/reference, without pretending the local refund UUID is transmitted. Only the validated signed **direct response to that claimed send**, checked against the captured merchant/reference and full request, can settle it automatically. `processing` stays frozen. Timeout, unclear/malformed replies and rate limits map to `unavailable` (therefore `unknown`), not resendable `rate_limited`. Post-send refusals also remain uncertain unless non-acceptance is proven. Local validation/abort before transport is `not_sent`. Existing send claims survive crashes; no blind resend. Status polling returns `refunds:[]` unless there is genuinely attributable evidence; never synthesize a refund ID, list or provider timestamp from aggregates. Resync/attention-clear do not release frozen money.

**Resolution contract:** `POST /admin/payments/{paymentId}/refunds/{refundId}/resolve`, authenticated admin with `payments.refund`, existing admin CSRF and `paymentRefund` limit (20/10 min per admin). UUID paths; strict body `{expectedStatus:"unknown"|"processing", outcome:"succeeded"|"not_accepted", evidenceReference:string}`. Evidence reference matches `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$`: an opaque case/document ID, not a URL, raw statement, account, PAN, secret or free-text explanation. The evidence retained in the restricted operator system must identify the bound merchant, attempt, full amount/currency and conclusive outcome; silence or a pending portal entry is not evidence of non-acceptance.

Read IDs to find the order, then lock **order -> attempt -> refund rows**, reread and verify the refund belongs to that attempt, provider is WayForPay, attempt is succeeded with its stable provider/credential binding, amount equals the full attempt amount/currency, and no other non-failed refund exists. This local accounting action can resolve a disabled/revoked provider's retained attempt; it never opens credentials or calls the provider. Verify evidence against the recorded binding, not the currently active merchant. Actor comes only from the session and time only from the server. On first resolution the locked state must equal `expectedStatus`; requested/failed/succeeded are not new resolution candidates. A still-running local sender cannot be superseded: resolution must refuse while its transport/recording window is active; an abandoned claim is uncertain, not proof of non-acceptance. A contradictory late direct response after evidence resolution raises refund-mismatch attention and cannot overwrite evidence or reopen/resend money.

Make that sender exclusion concrete: capture the existing send-claim journal generation and its database `created_at`; `sendBefore = claim.created_at + PAYMENT_TIMINGS.refundClaimStaleMs` (currently 2 minutes). Add an optional third parameter to `PaymentProviderPort.refund`, `dispatch?: IntegrationTransportGate` (type-only reuse of ADR 0060's existing gate). Only the WayForPay caller supplies it, and WayForPay requires it before any remote refund; package tests supply a local test gate. Existing providers/call sites keep their two arguments and behavior. The API builds a per-claim gate that opens one short transaction, locks order -> attempt -> refund -> integration/version (the last two only for managed credentials), verifies the exact claim generation, bound IDs/version, requested status, absent resolution and absent refund hold, checks the absolute deadline and caller abort, and invokes the synchronous `begin`/fetch start before commit. Reuse the existing credential-admission lock/check logic in that same transaction; do not nest independent transactions or chain gates that release the payment locks before fetch. The supplied dispatch gate is the complete authority gate for this call, replacing, not bypassing, the client's default managed gate. Env mode has the same payment locks/deadline without credential-version locks. The response is awaited only after commit; no DB locks span HTTP completion.

Resolution refuses until `sendBefore + margin + 30 seconds` (30 seconds is the bounded result-record transaction budget), regardless of the current uncertain status. The final sender check and resolution serialize on the same rows. A worker resumed after this horizon fails the gate without sending; a result recorder that runs late checks the persisted resolution and can only add contradiction attention, never overwrite or resend. Time establishes **local sender exclusion only**, never remote non-acceptance: operator evidence is still mandatory. Test pauses after claim, during client selection and before actual transport start inside the credential gate; resolve after the permitted window, resume, and assert zero additional requests. This adds no claim table or migration columns.

Atomically set resolution evidence, transition the same row using the explicit guarded admin-resolution path, update `refunded_amount` exactly once for succeeded, write an admin payment journal note `admin:refund-resolved:<refund UUID>:<outcome>`, and emit the existing `payment.refund_status_changed` payload unchanged. Keep unrelated attention; schedule remaining work. `not_accepted` maps to failed with bounded `failureCode:operator_not_accepted`, frees the amount, and sends nothing. No fabricated `providerModifiedAt`. Existing automatic-refund `reason`, note, creation actor and idempotency key remain unchanged.

Return `200 {refund, payment}` with restricted resolution metadata. Check stored resolution **before** expected-state CAS: exact same outcome/evidence replays without a second journal/outbox write or changing original actor/time; any different outcome/evidence is `409 refund_resolution_conflict`. Stale expected state is `409 refund_resolution_stale`, ineligible refund `409 refund_resolution_not_allowed`, missing or wrong-parent IDs indistinguishable `404`, malformed body `400`. Permission and CSRF still apply to replays. Metadata evidence/actor is exposed only to `payments.refund` readers, not ordinary order-read views or storefronts.

**Migration B:** use next free number (0027 after current 0026; recheck at implementation). Add only these nullable columns to `payment_refund`; existing rows remain all NULL:

| Column | Type / constraint |
|---|---|
| `resolution_outcome` | text; NULL or `succeeded` / `not_accepted` |
| `resolution_evidence_reference` | varchar(128); NULL or the exact reference regex above |
| `resolution_actor_admin_id` | uuid; FK to `admin_user(id)` ON DELETE SET NULL |
| `resolved_at` | timestamptz; NULL or finite |

CHECKs require either all four NULL, or non-NULL outcome/evidence/time with nullable actor; a null outcome cannot accompany any other field. With resolution: `amount = payment_amount`; succeeded outcome requires status succeeded; not_accepted requires status failed; `resolved_at >= created_at`. Do not CHECK actor non-NULL after resolution: staff deletion must work. At insertion the service requires the authenticated actor. Do not reuse `actor_admin_id`, which would violate `payment_refund_automatic_check`; preserve that CHECK byte-for-byte. Enforce evidence immutability/replay in the locked service. The down script locks the table and refuses if **any** added column is non-NULL, including after staff deletion; only then drops the additions and its exact migration-journal row. Test clean up/down/up/down and populated refusal on `_test` databases.

Privacy: outcome/time are D14 pseudonymous accounting (`included`, `keep`); evidence reference is D14 restricted pseudonymous operational evidence (`excluded`, `keep`, explicit reason); resolution actor is staff personal data using the existing `actorSetNull` classification (D20, excluded/set_null). Extend exhaustive inventory and privacy/export docs/tests. No evidence reference in logs, URLs, domain-event payloads or public exports. Staff deletion removes the FK only, preserving outcome/reference/time and rollback refusal.

**Reduced final amount:** extend `bindFact` with an optional trusted context carrying one identified, durably succeeded full local refund. Only the API's WayForPay policy supplies it, from locked rows of this exact attempt/binding. Identity/reference/currency/original amount checks run unchanged first. Permit `finalAmount = 0` with no provider-listed refund only when that ONE non-failed refund equals the full amount/currency and succeeded by a validated direct response or recorded operator evidence, and a credential-authenticated status read corroborates the plan's S1-verified status/final-amount semantics (Approved with zero or validated full reversed). Earlier failed non-accepted refunds do not count. Unknown/processing refunds, any partial reduction, competing active refund, contradictory status or untrusted callback amount cannot use the exception: journal attention and freeze. Never insert synthetic `ProviderRefundFact` or call `noteRefundListed`; a required timestamp is not invented to set `inFinalAmount`. The full succeeded local refund already leaves zero refundable money.

To allow a formerly rejected zero-amount observation to bind after resolution, WayForPay poll dedupe includes a deterministic digest of the locked succeeded-refund evidence generation in addition to the existing fact digest. The digest uses IDs/status/resolution outcome, not raw evidence text; the existing poll-key shape stays intact by changing only its hashed input. This re-evaluates a new accounting context, leaves old events append-only and preserves raw webhook dedupe. No global dedupe relaxation.

### 6. Exact core changes and compatibility

| Core surface | Planned change |
|---|---|
| `provider-port.ts` | Optional acknowledgement, referenceLookup and the optional refund dispatch gate of §5; optional third `createPayment` argument `fence?: PaymentCreateFence` (see Open question 7); document WayForPay unknown-clock sentinel and non-attributable refund recovery exception |
| `provider-contract.ts` / `checkPaymentProviderContract` | Validate optional members and bounded ack. Add explicit scenario variants for body-signature removal/signed-field tampering, ambiguous unknown lookup, and evidence-resolved single refund; preserve old scenarios/default assertions. WayForPay still exercises refund and all negative signature cases, never passes by omitting them |
| `status.ts` / `decidePaymentTransition` | Add opt-in recovery context for system create_unknown -> awaiting_customer, default false; only fenced reference-create recorder supplies it. Existing default transition table unchanged |
| `status.ts` / `decideRefundTransition` | Add opt-in evidence-resolution context for admin unknown/processing -> succeeded/failed, default false; guarded resolution service is the only caller. Do not pretend admin evidence is a provider fact |
| `binding.ts` / `bindFact` | Optional accounted-full-refund context as §5; default algorithm and refusals unchanged |
| `apply.ts` / `normalizeProviderFact`, `fact.ts` validators, `refund.ts` functions, `reconcile.ts` / `nextPaymentCheck` | No implementation change required. API chooses the WayForPay observation/financial policy; old providers retain actual clocks and existing algorithms |
| `integrations/provider-runtime.ts` | No signature or resolver change required; the existing factory returns the extended payment port |

`PaymentChanges` propagates the two trusted transition contexts without exposing them in request bodies. The API changes also include create/late-result handling, shared reference recovery, facts/dedupe/evidence confirmation, `payment-attempt-safety`, restricted admin projections and the resolution service. The new behavior is selected from trusted provider code/capability, never from an incoming provider field. Tests must prove all legacy branches retain their old decisions and serialized outputs. Register the additive contracts in `docs/contracts/README.md` and API/config/integrations docs; no new payment/order status or permission.

### 7. Stub merge and live activation gate

Stub merge is permitted; live enabling is blocked, including env and managed modes. Ship a code-owned WayForPay readiness decision `stub_only` (no user-settable bypass env flag). Env configuration may construct/load with dummy complete credentials without network for the matrix, but production enablement fails loudly; managed candidates may be saved, but activation refuses the existing `409 rule_violation/integration_unavailable` and new-work admission fails closed. Shared payment-method eligibility excludes unready WayForPay while retaining it as configured, so an unavailable provider never silently becomes manual fallback. Other enabled providers still work.

Defense in depth: the plugin refuses production-origin transport while stub-only, including when a development process has real credentials; only explicit loopback test construction permits I/O. A future separately authorized S1 harness may exercise live transport with bounded owner-approved operations; its existence is not live shop activation. Removing the code gate requires reviewed S1 evidence and owner acceptance, not successful synthetic tests or a credential check.

README, config/setup docs and Integrations help say **“Stub-tested only; live activation blocked pending S1”**, list capabilities/removal/drain instructions and W1–W9 unknowns. Emit a code-only startup/readiness warning `wayforpay_stub_only`; never log credentials, merchant identity or claim readiness merely because loaded. No global startup failure for shops that merely have an unused package installed.

Activation evidence must cover merchant/key/domain and UUID identity, exact scalar/array signatures and money, callback Content-Type/retries/post-commit acknowledgement, precedence/reordered success and final-amount rules, timeout units and late-send horizon, lost-create/absence/late-URL cases, full refund direct response and uncertainty/operator evidence, plus manual-return shopper polling. Unresolved required evidence blocks live use. `REMOVE_INVOICE` and partial/multiple refunds stay disabled regardless.

## Consequences

- A lost CREATE is discoverable without sending it twice; a signed callback gets its provider-specific acknowledgement only after handling. Credential rotation/revocation retains ADR 0060's exact binding.
- WayForPay has no claimed provider chronology. Late verified settlement wins; absence/refund uncertainty is deliberately conservative and may require operator work. Stored epoch values are compatibility sentinels, hidden from chronological projections.
- Migration B adds evidence without changing automatic refund creation invariants. Refund resolution is a financial decision with explicit evidence, permissions, locks and replay behavior; clearing attention is not that decision.
- Provider package tests precede shared core/API work. Final PR2 verification adds `providers-payment-wayforpay` to `scripts/feature-matrix.sh` and CI: independently missing each credential, dummy startup/no network/no secret leakage, unsupported currency, stub-only gates, and coexistence. `providers-deleted` removes WayForPay and explicitly requests it to prove loud failure, only in the disposable CI copy. Re-run none/fake/monobank/liqpay and deletion regressions; no COD modes in PR2. Owner handles external required-check ruleset changes separately.
- Required regression evidence includes failure-before-fix for money/binding/refunds, all three poll-before-send paths, suspended sends, every late-URL interleaving, post-commit/duplicate/unknown acknowledgement and DB/ack failure, unsigned/future/unknown clocks, reordered Expired/Approved/refunds, evidence replay/conflict/concurrency, guarded rollback and staff deletion. Existing fake-provider browser suites stay network-free; add operator-resolution and manual-return polling coverage with local stubs. No live behavior is claimed from these checks.

## Open questions and code/plan conflicts

These are explicit review items, not permission to invent vendor behavior or silently change the approved plan.

1. **Recovery is not currently a legal transition.** The plan requests late URL + awaiting-customer recovery; `PAYMENT_TRANSITIONS` omits create_unknown -> awaiting_customer. `recordLate` discards every prebound ID, and `callPaymentProvider` discards post-timeout results. Sections 3/6 propose the guarded transition and opt-in observer; owner review must retain these together or explicitly narrow recovery. The old-provider path is unchanged.
2. **The existing contract suite contradicts the proposed wire contract.** It removes headers to remove a signature, expects unknown reads always to return not_found, and requires status to list our refund UUID. WayForPay signs a body field, conclusive not-found shape is UNKNOWN, and its refund request has no such UUID. Section 6 calls for explicit scenario variants with equivalent security/uncertainty assertions; no fabricated fixture refund IDs or skipped contract checks.
3. **Timestamp-only proof and dedupe are incompatible with unknown chronology.** `confirmedHistory`/`confirmNonCollection` reject tied different statuses; epoch alone would block a normal Processing -> Declined history forever. Poll dedupe also precedes binding and would suppress a fact retried after refund evidence changed. Sections 3/5 replace these only for WayForPay with observation-set proof and accounting-generation dedupe. `payment_provider_fact_check` and journal CHECKs require status/time together, hence the stored sentinel rather than undocumented NULL writes.
4. **Admin evidence cannot use current refund actors or unfenced sends.** Unknown/processing terminal transitions are provider-only; automatic refund CHECKs forbid reusing the creation actor/note fields. Sections 5/6 specify a guarded admin path and separate nullable evidence fields. Existing `PaymentRefundsService` sometimes locks only the attempt/refunds; the new resolver must acquire the order first and must not invoke an order-locking path while holding an attempt lock. Its sender can also pause after a committed claim and resume after operator resolution. Section 5 therefore adds a narrowly scoped optional dispatch-gate argument beyond the plan's two named port additions; this explicit refinement needs owner review with the resolution design, not an implicit assumption that a timed-out worker cannot resume.
5. **Sibling state in the plan is historical.** Its PR-order text says `provider-runtime.ts` and managed payments are absent. They exist here, and HANDOFF's current-state section records slices 2/3 implemented; its older gaps section disagrees. Use current `PaymentProviders.webhook/forPayment/admit` and the immutable binding, not a second env-only resolver. PR1's payment_method already exists; next migration number must be checked on rebase. Plans/HANDOFF are not edited by this architecture-only run.
6. **Live unknowns remain unknown.** W1–W9 in the approved plan are not resolved offline. In particular, 1127 is not yet an authenticated absence schema; no live conclusive-absence decoder is enabled in the stub phase. Timeout semantics, accepted ack transport, reversal/finalAmount meaning and sufficient operator non-acceptance evidence need S1. Synthetic conclusive-absence/zero-final fixtures must be labelled hypothetical contract fixtures, never documented as observed vendor responses. If S1 contradicts this design, revise the decision before live activation; do not relax it implicitly.
7. **Create fence is an additional optional port member (added during implementation; owner-approved 2026-11-30, SemVer minor).** §3 requires
   the provider to recompute `orderTimeout` and recheck the attempt "at the last synchronous transport-start point", but the port gave
   the API no way to run its locked recheck there. Implementation adds an optional third argument
   `createPayment(input, signal, fence?: PaymentCreateFence)` with `PaymentCreateFence = { dispatch: IntegrationTransportGate; marginMs:
   number }`, the same pattern as the refund `dispatch?` argument of §5. The API passes it only to providers that declare
   `referenceLookup: true`; legacy providers keep two-argument calls and unchanged behaviour. A provider that receives the fence starts its
   CREATE transport only inside `fence.dispatch.start` and derives the send window from `marginMs`. It is additive (SemVer minor) but a
   public contract change; the owner approved it on 2026-11-30 ("Одобряю"), recorded as a minor, additive change.
8. **Late create answers and Declined replacement (owner decisions 2026-11-30, review of step 3).**
   - Late answer: the API's create call timeout must not abort a CREATE whose transport has started. After `begin()` the provider keeps
     reading the response up to a separate hard cap; a late allow-listed URL is recorded only through the fenced
     `create_unknown -> awaiting_customer` path of §3 (same attempt, reference, credential binding, still unpaid and unexpired). Before
     transport starts, the call timeout still aborts locally (`not_sent`). Owner: "Дочитывать ответ".
   - Declined: a verified Declined closes the attempt but does not admit a replacement before `expiresAt + margin`, and a transient read
     failure after the horizon may still raise `reconcile_gave_up` attention. Kept until S1 (owner: "Так до проверки S1"). Added to the
     S1 list: can a WayForPay invoice still be paid after a Declined status, and what evidence safely unlocks a retry afterwards.
9. **Activation blockers and implementation notes (step 4 review, 2026-11-30).** Appended; the accepted text above is unchanged.
   - No replacement of a Declined attempt before S1. Open question 8 says a verified Declined admits no replacement before
     `expiresAt + margin`; with the terminal-read closure code-blocked (`blocked_until_s1`, §3) and no authenticated-absence decoder,
     a Declined WayForPay attempt is not replaced at all in the stub phase, also after the horizon. Only a provably local unsent CREATE
     closes with proof (§3).
   - Deferred until S1/W7, an activation blocker: (b) the reduced-final-amount exception of §5 (`bindFact`'s accounted-full-refund
     context fed by the API's WayForPay policy) and (c) the succeeded-refund evidence-generation digest in WayForPay poll dedupe (§5,
     last paragraph). Both stay unwired because every WayForPay fact carries `finalAmount: null` and `refunds: []` until S1 establishes
     the final-amount and reversal semantics (package test `operations.spec.ts`). Live activation needs both implemented against
     S1 evidence, or this ADR superseded.
   - Our own refund's `RefundInProcessing` callback creates a refund hold (§4). If the operator then resolves that refund
     `not_accepted`, nothing local accounts for the indication, so the hold stays and no new refund (automatic or manual) is admitted
     until S1 defines release evidence that conclusively disproves the indicated refund. Added to the S1 list.
   - A late or duplicate payment of a held attempt queues no automatic refund row (a requested row could never be resolved and would
     block release): attention plus the bounded journal note `system:refund-obligation:<attemptId>:<reason>` (ids and codes only) is the
     durable obligation. Hold release without a local full refund needs S1 evidence, so there is no release path to queue from yet; the
     S1 release path must queue the automatic refund from that note.
   - Only a dispatch gate refused before `begin` proves a refund unsent; a gate never started when the call timed out or threw is
     uncertain (`unknown`), because a provider could have transmitted outside it. The send deadline and the resolution window compare
     the database clock with the claim row's database `created_at`, never the API clock.
   - Migration 0027 also creates `payment_refund_resolution_actor_admin_id_idx` for the new foreign key (not in §5's "only these
     columns" list; an index, no column). Recorded here and in `CHANGELOG.md`.
10. **Activation blockers from the final PR2 review (2026-11-30).** Appended; the accepted text above is unchanged. Neither blocks the
    stub merge; both block live activation.
   - O1, the refund obligation is invisible and not re-raised. The `system:refund-obligation:<attemptId>:<reason>` note of Open
     question 9 is a `system` journal row, which the admin payment view hides (`isShownEntry` shows status, provider-status and
     `admin` rows only). After an admin clears `external_reversal`, nothing raises it again: a `succeeded` attempt without refund work
     has `nextCheckAt` null. A late or duplicate payment owed to the customer then leaves no visible trace. Before activation: show
     open obligations in the admin payment view, or stop an attention clear from hiding them; and the S1 release path must consume
     each note exactly once (a "fulfilled" note or a unique automatic-refund key per attempt and reason), covered by a test.
   - O2, the production startup refusal of a stub-only provider (`STUB_ONLY_PAYMENT_PROVIDERS`, `@fluxkit/config`) depends on
     `NODE_ENV` being exactly `production`. The other gate layers (code-owned admission refusal, no live decoder) hold regardless.
     Before activation, add a `deploy-smoke` assertion that the production image refuses `PAYMENT_PROVIDERS_ENABLED=wayforpay`.
