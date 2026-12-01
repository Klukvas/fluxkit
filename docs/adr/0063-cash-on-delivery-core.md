# 0063. Cash on delivery: core status, stock, holds and settlement

Status: accepted with fixes (review round 2, 2026-11-30); rounds 1 and 2 applied; owner decisions 1-4 recorded under "Owner decisions".

Design for PR3a of the owner-approved [payment-choice plan](../plans/2026-11-27-payment-choice.md), Part C and quiz answers 1, 4, 5, 7 and 8. Erratum to the plan: it
calls this ADR "0061"; that number went to the deploy ADR and 0062 to WayForPay, so COD is 0063. Supersedes in part [ADR 0032](0032-online-payments.md) §4 ("cash on
delivery gets its own ADR"), [ADR 0017](0017-orders.md) and [ADR 0029](0029-shipping.md) for the COD-only status and transitions, [ADR 0018](0018-scheduler-domain-events-and-ports.md)
for the two new order events, and [ADR 0033](0033-personal-data.md) decision 8 for when a COD order counts as closed. Nova Post COD fields, the restricted bank
profile and S1 are PR3b; PR3a has no real carrier that offers COD, so no production shop can sell with COD after PR3a.

## Context

Facts in the code at `33bdbbe7`:
- The order has one status (`packages/core/src/orders/status.ts`): `awaiting_payment -> paid -> fulfilled`, plus `cancelled`/`expired`. The transition table picks one
  stock effect per pair; `OrdersService` is the only status writer; `EVENT_BY_STATUS` maps a target status to one event; `statusColumnsFor` writes timestamps by target.
- `OrdersService.markFulfilled` always targets `fulfilled`; admin cancel targets `cancelled` from any status the table allows.
- No DB CHECK ties status to `paid_at`/`fulfilled_at`. "Fulfilled implies paid" is assumed by `markPaidIn` (`orders.service.ts`, the paid/fulfilled branches)
  and by the discount release predicate (§9).
- `markPaidIn` never looks at `sales_order.payment_method`. A verified online success maps `order_not_payable` to late-payment attention and an automatic refund
  (`decideOrderOutcome`); any refusal it does not map (`invalid_transition`) throws and rolls the fact back.
- `ReservationsService.expireOne` expires an active reservation past `expires_at` without looking at the order; paid backorders survive only because `expires_at`
  is pushed 365 days out.
- Waybill creation requires a `paid` order and dry-runs `paid -> fulfilled`. Exclusivity is the committed `pending` row plus a partial unique index; a `not_found`
  lookup settles the shipment `failed` after 5 minutes. There is no operation claim/token. `WaybillRequest` has no COD amount, and no capability says a carrier
  collects money.
- PR1 reserved the method code `cod` (`COD_PAYMENT_METHOD`); discovery/placement refuse it today, switching to or from `cod` is refused, and attempt creation
  refuses a `cod` order (`payment_not_available`).

## Decision

### 1. `cod` is a core payment method, not a plugin

- No `PaymentProviderPort`, attempt, invoice, webhook or online refund. Collection happens through a shipping provider that declares the optional COD capability (§8);
  intent, deadline, stock, status, settlement and mail belong to core orders.
- `PAYMENT_COD_ENABLED` (strict `true`/`false`, default `false`) switches NEW COD checkouts only, independent of `PAYMENT_PROVIDERS_ENABLED` and `FEATURES_ENABLED`.
  Existing COD orders always drain (label, dispatch, settlement, closure keep working with the flag off).

### 2. One new status, `fulfilled_unpaid`, COD only

`fulfilled_unpaid` = dispatched (stock sold, `fulfilled_at` set), collection not confirmed (`paid_at` NULL). It is not terminal.

| Transition | Actor | Method | Operation | Stock effect | Columns | Event |
|---|---|---|---|---|---|---|
| null -> `awaiting_payment` | customer, guest | any | - | `reserve` | as today | `order.placed` |
| `awaiting_payment` -> `paid` | admin, system | not cod | - | `commit` | as today | `order.paid` |
| `awaiting_payment` -> `fulfilled_unpaid` | admin | cod | - | `commit_all` | `fulfilled_at`, `cod_shipment_id` | `order.cod_dispatched` |
| `fulfilled_unpaid` -> `fulfilled` | admin | cod | `cod_settlement` | `none` | `paid_at`, `payment_reference` | `order.cod_settled` |
| `fulfilled_unpaid` -> `cancelled` | admin | cod | `cod_closure` | `release_unsold` | `cancelled_at`, reason, `cod_closure_disposition` | `order.cancelled` |
| `awaiting_payment` -> `cancelled` | customer, guest, admin | any | - | `release` | as today | `order.cancelled` |
| `awaiting_payment` -> `expired` | system | any | - | `release` | as today | `order.expired` |
| `paid` -> `fulfilled` | admin, system | not cod | - | `commit` | as today | `order.fulfilled` |
| `paid` -> `cancelled` | admin | not cod | - | `release_unsold` | as today | `order.cancelled` |

- Core `decideTransition(from, to, actor, method, operation?)`: `method` is **required** (`string | null`, the stored `sales_order.payment_method`); `OrdersService`
  always passes the value read under the order lock. A COD rule refuses a non-COD order, a not-cod rule refuses a COD order, and a rule with an operation refuses
  a call without exactly that operation: all `invalid_transition`, decided before any write.
- **Settlement and closure are not generic transitions.** `fulfilled_unpaid -> fulfilled` is reachable only through the settlement service (operation
  `cod_settlement`, §4) and `fulfilled_unpaid -> cancelled` only through the closure service (operation `cod_closure`, §3). Generic `markFulfilled` on a COD order
  targets `fulfilled_unpaid` and answers idempotently (200, unchanged order) when the order is already there; on a settled COD order (`fulfilled`) it refuses
  `invalid_transition`, like a non-COD order already `fulfilled`. Generic admin cancel refuses `fulfilled_unpaid` (`cod_dispatched`). Tests cover a repeated
  `mark-fulfilled` and a generic cancel on a dispatched COD order; `docs/api/orders.md` states the per-method semantics of `mark-fulfilled`.
- Columns are chosen per (from, to), not per target. Mandatory DB CHECKs (§10) state the invariants: `paid`/`fulfilled` => `paid_at` not null;
  `fulfilled`/`fulfilled_unpaid` => `fulfilled_at` not null; `fulfilled_unpaid` => `cod_shipment_id` not null; a closure disposition only on a `cancelled` COD
  order with `fulfilled_at` set; `cancelled` with a disposition => `paid_at` null (guards owner decision 3).
- Events: `orderEventTypeFor(status)` (public, `docs/contracts/events.md`) keeps its signature and maps `fulfilled_unpaid -> order.cod_dispatched`. New
  `orderEventTypeForTransition(from, to, method)` picks `order.cod_settled` for the settlement and is listed in `events.md`. Payload `{orderId, orderNumber, status}`.
  COD never emits `order.paid`/`order.fulfilled`; the existing events keep their payloads and timing for online and manual orders.
- `commit_all` commits every reservation of the order in one transaction (existing lock order, through `ReservationsService`). A non-`active` reservation refuses
  `reservation_not_active`; `insufficient_stock` refuses `awaiting_stock`; both roll back the whole transition, with no backorder deferral. Dispatch clears the
  hold markers (§5).
- `none` changes only payment columns, status, journal and event: `fulfilled_at` and stock are untouched. Tests prove payment never commits stock twice.
- `markPaidIn` refuses every COD order, in any status, under the order lock, with `order_not_payable`. `MarkPaidRefusal` stays unchanged (no new member); the
  admin route reports it as 409 `rule_violation` with the COD-specific rule code `cod_not_payable` instead of the "expired or cancelled" message. A verified online success bound to a COD order therefore keeps its fact and goes to late-payment attention and a full refund,
  never `invalid_transition` or a rollback. `markPaidManually` inherits it. Attempt creation keeps its existing `payment_not_available` for `cod`.

### 3. Admin actions

- **Dispatch COD order** reuses `POST /admin/orders/{id}/mark-fulfilled` (`orders.write`). For a `cod` order in `awaiting_payment` it requires: exactly one active
  shipment with a waybill in `created`, `in_transit`, `arrived` or `delivered` (never `returning`/`returned`, which mean the parcel is coming back) whose
  `cod_amount`/`cod_currency` equal the order total and the carrier-confirmed `cod_confirmed_amount`/`cod_confirmed_currency` (§8); no open operation claim (§6); all reservations `active`. Refusals (409 `rule_violation`): `cod_waybill_required`, `cod_amount_mismatch`,
  `cod_waybill_pending`, `reservation_not_active`, `awaiting_stock`. Dispatch stores that shipment's id in `sales_order.cod_shipment_id`; settlement, closure and
  the payout line bind to it. A non-COD order behaves as today.
- **Confirm COD payout**: new `POST /admin/orders/{id}/cod-settlement` (`orders.write`), only in `fulfilled_unpaid`. Body `{payoutReference, gross: Money, net?: Money}`
  (integer minor units). Gross must equal the order total in the order currency. `0 <= net <= gross`, same currency. A carrier fee never makes a fully collected
  order look underpaid.
- **Partial payout** (gross > 0 but below the total): refused `amount_mismatch` and recorded as a COD attention item `partial_payout` (reference and gross) in its
  own committed transaction; the order stays `fulfilled_unpaid`. It is handled by hand, never settlement and never closure.
- **Payout after closure** (owner decision 4): on a `cancelled` COD order with a disposition, `cod-settlement` refuses 409 `cod_order_closed` and records a COD
  attention item `payout_after_closure` (reference and gross) in its own committed transaction, so the refusal's rollback cannot lose it. No `cod_payout` row
  (that table is settlement only), no `paid_at`/`payment_reference` change, no order event; accounting handles the money by hand.
- **Close COD refusal/return**: new `POST /admin/orders/{id}/cod-closure` (`orders.write`), only in `fulfilled_unpaid`, the only way out of that status besides
  settlement. Body `{disposition, reason, evidenceReference?}` (reason 1-500, stored as the cancellation reason; `evidenceReference` 1-500, stored in
  `sales_order.cod_closure_evidence`, operator free text cleared on erasure, owner decision 5). Disposition, stored in `sales_order.cod_closure_disposition` (CHECK, internal operational
  data), is `returned` or `lost` only (owner decision 2): `returned` requires the pinned shipment in `returning`/`returned` or an `evidenceReference`; `lost`
  always requires an `evidenceReference` (the carrier's loss confirmation). A parcel delivered but not yet remitted is neither: it stays
  `fulfilled_unpaid` until the payout. Moves to `cancelled` with `release_unsold`; nothing is active, so it never restocks.
  Physical stock stays the existing manual inventory `return` adjustment with the checklist in the admin guide (quiz answer 5); the double-adjust risk is documented.
- No permission changes; server guards mirror the UI hints. Generic mark-paid is never relaxed for COD.

### 4. Payout line

- New table `cod_payout`: one row per COD order (`order_id` unique, FK RESTRICT), `shipment_id` = the order's `cod_shipment_id` (FK RESTRICT), `carrier` and `waybill`
  copied from that locked shipment (never caller-selected), canonical `payout_reference` (trimmed, NFC, 1-128 code points of letters, digits, punctuation, symbols and the ASCII space only; combining marks left after
  NFC and blank fillers such as U+3164 or U+2800 are refused; case preserved; the admin refusal message names the allowed characters), `gross_amount`,
  optional `net_amount`, `currency`, `created_by` (staff, FK SET NULL), `created_at`. CHECKs: gross > 0, 0 <= net <= gross. Unique `order_id` and `(carrier, waybill)`
  (one waybill settles one order; one batch reference may cover several waybills).
- Payout insert, `paid_at`/`payment_reference` (the canonical payout reference), status, journal and `order.cod_settled` commit in one transaction under
  `sales_order -> shipment` locks.
- Replay: on a `fulfilled` COD order, a request with the identical canonical reference, gross and net answers 200 with the order (an omitted net equals a stored
  NULL; a stored net with an omitted net is a conflict). Any difference refuses `cod_payout_conflict`. A closed COD order refuses `cod_order_closed` (above); any
  other status refuses `invalid_transition`.
- Privacy: the payout reference is copied into `payment_reference` (free text, D10, kept as the accounting reference); `cod_payout.payout_reference` is classed
  with the payout line (D14, exported, kept), amounts are accounting data (see Refinements for every class). References and amounts never appear in event payloads or logs. A payout that arrives after closure raises an admin attention item "payout after closure"; the order stays `cancelled` and accounting handles the money by hand.
  There is no reopening transition (owner decision 4).

### 5. Dispatch deadline and reservation hold

- `ORDER_COD_DISPATCH_TTL_HOURS`, integer 1..720, default 72 (quiz answer 7). At placement a COD order snapshots `expires_at = placed_at + TTL`; reservations expire
  at that plus the existing 10-minute grace. It is a dispatch deadline, not a payment deadline: the online TTL, invoice margin and expiry deferral (`decideExpiry`)
  never apply to COD. `MAX_OPEN_ORDERS` counts awaiting COD orders as today.
- `reservation.expiry_held boolean not null default false`, CHECK `expiry_held => status = 'active'`. Holds are set and cleared only through `ReservationsService`
  under its level -> reservation locks. `expireOne` reads the flag under the reservation row lock it already takes and skips a held reservation, also when the row
  came from a stale candidate page; the candidate query also excludes held rows, only as an optimisation. The sweep never reads the order while holding inventory
  locks. A hold has no time limit; elapsed time never releases it.
- Order expiry (job 1) and customer/guest/admin cancellation refuse a COD order while its shipment has an open claim or a live or uncertain waybill
  (`cod_waybill_pending`, 409). The job 1 candidate query excludes such orders, so they cannot starve the page; they appear in the admin attention list as
  "past dispatch deadline, waybill live, not dispatched". `fulfilled_unpaid` has no active reservations, so nothing in it expires.

### 6. Shipment operation claim (COD shipments only; non-COD unchanged, ADR 0029)

- New shipment columns: `operation` (`create` | `cancel` | null), `operation_token` (uuid), `operation_claimed_at`, CHECK all three null or all three set; and the
  snapshot `cod_amount`/`cod_currency` (both null for non-COD, else both set, amount positive).
- COD lock order: `sales_order -> shipment -> inventory` (existing product/variant/level/reservation order inside), for claim, dispatch, settlement, closure, reconcile,
  cancel, tracking (job 8) and their result transactions. Carrier I/O is always outside transactions. Job 8 today locks only the shipment
  (`shipment-tracking.service.ts`); for a COD shipment it reads the order id from the shipment, then locks the order first, then the shipment, and rechecks both.
- **Create**: in one transaction before any carrier call, check the order is `awaiting_payment`, `cod`, not past its deadline, every line on hand and all
  reservations `active`; dry-run `commit_all`; set `expiry_held` on every reservation; insert the `pending` shipment with `operation=create`, a fresh token and the
  COD amount = `total_amount` in the order currency. If the sweep expired a reservation first, the claim fails and no carrier call happens. For COD a waybill label
  admits an eligible `awaiting_payment` order; online orders still require `paid`.
- **Cancel**: an `operation=cancel` claim is persisted under `sales_order -> shipment` locks before I/O. It is admitted only while the COD order is
  `awaiting_payment` (dispatch first); once dispatched, cancel refuses `cod_dispatched` even if the shipment still reads `created`, and only closure (§3) applies.
- **Fencing**: create, reconcile, cancel and tracking results apply only for the matching shipment ID, token (when a claim is open) and expected status. A stale answer
  may raise attention but cannot clear a newer claim or hold, or restore a cancelled waybill. An uncertain external write is never repeated without proof it was not
  accepted. A claim blocks dispatch, a second create and competing results.
- **Claim clears** (operation/token/claimed_at to null) in the result transaction on: a `created` result (create), a definitive create failure, a confirmed
  cancellation. An unknown result keeps it.
- **Holds clear**, under inventory locks, on a definitive create failure or a confirmed cancellation (if the order deadline already passed, the order's active
  reservations are released in that transaction and the order expires; otherwise they return to deadline expiry), and on dispatch (committed).
- **Carrier-reported cancellation** (tracking moves the waybill to `cancelled`): before dispatch it counts as a confirmed cancellation (claim and holds clear as
  above); after dispatch it never changes the order: it raises attention on the order ("dispatched COD waybill cancelled by carrier"), never silently.
- For COD shipments the 5-minute `not_found` fallback is suppressed: a missing waybill is not conclusive. An ambiguous create/cancel/lookup keeps the claim and holds
  until the carrier shows the waybill (recovered) or an operator confirms absence (below). Overdue claims show in the admin attention list; elapsed time is never
  evidence.
- **Operator confirms absence** (owner decision 1; a plan deviation approved by the owner: the plan asked for authoritative carrier evidence, which no carrier API in
  scope provides): new `POST /admin/orders/{id}/shipments/{shipmentId}/confirm-absent` (`orders.write`, like the existing shipment routes under the order;
  `shipping.manage` governs carrier settings, not an order's parcel). Body `{reason}` (1-500, mandatory). Admitted only for a COD shipment of an `awaiting_payment`
  order with an open claim (a COD `pending` or `unknown` row always has one). In one transaction under `sales_order -> shipment -> inventory` locks, fenced by the
  current token: an open create claim settles the shipment `failed`; an open cancel claim settles it `cancelled`. The claim clears and holds clear
  exactly as for a definitive create failure or a confirmed cancellation (release and expire when the deadline has passed). The shipment journal records actor,
  previous status and the reason in new `shipment_status_change.reason` (free text in the append-only journal: D13, not exported and not anonymised, see Refinements; audited); events carry ids only. A later carrier answer for the same token is stale and raises attention (fencing above).

### 7. Checkout eligibility

- Discovery returns `{code:"cod", kind:"cod", labelKey:"payment.method.cod"}` last, only when COD is enabled, the order has a shipping method (orders without one never
  get COD) with `cod_enabled` (new `shipping_method.cod_enabled boolean not null default false`), its provider is enabled and declares the COD capability for the order
  currency, the method is not store pickup, every line is on hand (no backorder), and `0 < total <= PAYMENT_COD_MAX_AMOUNT`. Otherwise discovery reports a reason:
  `cod_disabled`, `no_shipping_method`, `shipping_not_cod`, `carrier_no_cod`, `currency_not_supported`, `store_pickup`, `backorder_lines`, `zero_total`,
  `cod_amount_limit`.
- `PAYMENT_COD_MAX_AMOUNT`: integer minor units 1..`MAX_AMOUNT` (`packages/core/src/pricing/limits.ts`), in the shop's single currency, required when COD is enabled, no default. Admin can set
  `cod_enabled` only on a method whose provider declares the capability.
- Placement rechecks all of it under the checkout locks, without network: 409 `rule_violation` with `payment_method_unavailable`, `cod_amount_limit` or
  `backorder_lines`. The COD-only omission rule from PR1 (`payment_method_required`) applies. The checkout fingerprint is unchanged (PR1 already includes the method).
- The COD amount is the locked `sales_order.total_amount` (after discounts); it excludes the carrier's own on-delivery charges/fees and is never `declaredValue`
  (PR3b keeps the existing declared-value default unless S1 shows otherwise).

### 8. Shipping port extension (additive)

- `cashOnDelivery?: { currencies: readonly string[] }`, a non-boolean capability member next to the boolean `SHIPPING_CAPABILITIES`, validated separately when a
  provider loads (also through managed `createOutboundClient`), registered in `docs/contracts/README.md` and `docs/contracts/config.md`.
- Optional `WaybillRequest.cod?: { amount: number; currency: string }` (integer minor units). `WaybillCreated` and the `findWaybill` lookup both echo the `cod` the
  carrier accepted; the shipment stores it in `cod_confirmed_amount`/`cod_confirmed_currency`. A provider without the capability never receives `cod` (core refuses
  before I/O). `provider-contract.ts` gains COD scenarios for create and lookup.
- A waybill with no echo, or a different one (including one recovered by lookup), cannot be dispatched (`cod_amount_mismatch`) and raises the COD attention item
  `cod_amount_unconfirmed`. The operator path: cancel that waybill (cancel claim, before dispatch) and prepare a new label; the order is never dispatched on an
  unconfirmed amount.
- The fake shipping provider (test only) declares the capability for UAH and echoes `cod`. Nova Post gains it in PR3b.

### 9. Consumers of the new status

- `fulfilled_unpaid` is unresolved operational work: erasure's open statuses (account erasure cannot orphan a live COD receivable); account/admin filters, export, the
  api-client union, storefront/admin labels and mail guards.
- Retention: `RetentionOrderFacts` gains `paidAt` and the method; a settled COD order closes at `paid_at`, a cancelled/expired COD order at its closure, never at
  `fulfilled_at`. Job 12's SQL closing time must not pick the dispatch time for COD.
- The discount code release predicate `NOT (status IN ('cancelled','expired') AND paid_at IS NULL)` (`apps/api/src/pricing/discount-usage.port.ts`, PR #386) stays
  correct and is the owner's decision 3: a COD order cancelled, expired or closed (refused, returned or lost) before settlement is unpaid and releases the code,
  the same as an expired unpaid online order; `fulfilled_unpaid` and a settled order do not.
- COD fields in views: store and admin order views and `OrderReadPort` gain `codShipmentId` (admin only) and, for admin, `codClosureDisposition` and the payout line;
  exact shapes live in `docs/api/orders.md`.

### 10. Data model (migration C, next free number)

- The three status CHECKs (`sales_order`, journal from/to) gain `fulfilled_unpaid`. New: `sales_order.cod_shipment_id` (FK RESTRICT), `cod_closure_disposition`
  (CHECK `returned`/`lost`) and `cod_closure_evidence`; `shipping_method.cod_enabled`; `reservation.expiry_held`; the shipment columns of §6 and §8
  (`cod_confirmed_amount`/`cod_confirmed_currency`, both or none); `shipment_status_change.reason`; table `cod_payout`; table `cod_attention` (order-scoped items:
  `partial_payout`, `payout_after_closure`, `cod_amount_unconfirmed`, `waybill_cancelled_after_dispatch`, `stale_carrier_answer`; optional reference and amount;
  resolved by an admin through an audited route with a resolution note, `orders.write`, kept for history; at most one open item per (order, code,
  payout reference or waybill), enforced by a partial unique index, so retries and replays never duplicate it; shown in the admin order view and attention list). Overdue claims and "past deadline, waybill live, not dispatched" are derived by query, not stored.
- Mandatory CHECKs: the status/timestamp invariants of §2; `operation`/`operation_token`/`operation_claimed_at` all or none; `expiry_held => status = 'active'`;
  payout `gross > 0`, `0 <= net <= gross`. A `cod_payout` row only for a `payment_method = 'cod'` order: a BEFORE INSERT trigger (a cross-table rule a CHECK cannot
  state). Pre-check: the up migration counts rows that would violate the new status CHECKs and refuses with that count, never repairing them; the documented remedy
  (`docs/migrations/`) is to fix such legacy rows by hand from the status journal before rerunning.
- The down migration refuses while any `fulfilled_unpaid` order/journal row, `cod_payout` row, held reservation, open operation claim, shipment with a COD amount,
  stored disposition or closure evidence, `cod_shipment_id`, confirmed COD amount, `cod_attention` row, journal reason or `cod_enabled` method exists.
- Privacy inventory: every new column classified; tokens and holds are internal IDs/flags, never personal; disposition and `cod_shipment_id` are internal and kept on
  anonymisation; closure evidence is operator free text like `cancellation_reason` and is set to NULL on anonymisation (it may name the customer; owner decision 5); the
  other classes are listed under Refinements; amounts are accounting data.

### 11. Contracts and versioning

Additive: routes, events, config variables, port members, shipment/order fields, `orderEventTypeForTransition`. The order status union gains a member, potentially
breaking for exhaustive clients; the contract is pre-release (`docs/contracts/README.md`), so `CHANGELOG.md` records it as a type/behaviour change. Text that stops
being true and must change in the step that changes the behaviour (plan, "Cross-cutting contracts" table):
- `docs/contracts/api.md` shipment row ("a shipment never changes the order"): a COD dispatch requires a shipment and pins it; still only `OrdersService` writes status.
- `docs/contracts/events.md`: the two COD events, `orderEventTypeForTransition`, and `markPaid` `order_not_payable` now also covering COD with rule `cod_not_payable`.
- `docs/contracts/config.md`: the three COD variables and the `ORDER_CONTACT_RETENTION_DAYS` "closed" definition for COD.
- `docs/contracts/email-templates.md`: COD keys and optional variables (plan, "Storefront, admin and email": dispatch-deadline wording, "label prepared", settlement and
  closure copy); old queued variables still render.
- `docs/api/orders.md`, `docs/api/shipping.md`, `docs/api/openapi.json`, `packages/api-client`: updated in each API step, not at the end.

Every new error code is a 409 `rule_violation` (`docs/contracts/api.md` error form). Deployment order: schema and API, then clients, then COD activation; old binaries
must not run against COD orders.

## Consequences

- COD orders take a separate, explicit path through one status writer; online and manual orders keep their exact transitions, events and stock behaviour.
- A live or uncertain carrier operation always outranks the clock: stuck claims become visible operator work, never silent releases or double carrier writes.
- Settlement and returns are manual in v1. Tracking codes are evidence shown to staff, not settlement (plan, "Settlement, refusal and returns").
- COD needs every line on hand; backordered goods cannot be sold with COD in v1 (a new restriction, see Refinements).
- Known limit (step 4 review, raised with the owner): "every line on hand" holds at placement only. A later online order that allows backorders and pays
  commits on-hand units first, so the COD label or dispatch can then answer `awaiting_stock` (recoverable, no money taken). Changing the commit priority is
  online stock logic (a red zone) and is out of this scope.
- Dead end, accepted for v1: a carrier cancels the waybill after dispatch and the parcel is neither returned nor lost. The order stays `fulfilled_unpaid` with the
  attention item `waybill_cancelled_after_dispatch` until the goods come back (`returned` with evidence), a loss is confirmed (`lost`) or a payout arrives.
- PR3a proves the races with the fake carrier only; production COD needs PR3b (Nova Post fields, bank profile) and the owner's S1 evidence.

## Refinements of the plan

- Payout uniqueness is `(carrier, waybill)` plus `order_id`, stricter than the plan's `(carrier, payout_reference, waybill)`.
- COD requires every line on hand (`backorder_lines`), a restriction the plan did not state; the orchestrator informs the owner.
- Operator-confirmed absence replaces "authoritative carrier evidence" (owner decision 1).
- Core settlement refusals beyond the ADR text (step 1 review): `invalid_payout_reference` (the reference fails canonicalisation) and `invalid_amount` (not a
  positive safe integer). The gross check is split into `amount_below_total` (a partial payout, which the API records as `partial_payout`) and
  `amount_above_total`; the admin route reports both as 409 `rule_violation` `amount_mismatch`. A request on an order that already has a payout line is compared
  with that line first: a malformed reference still answers `invalid_payout_reference` before that comparison; identical answers the replay, any difference
  is `cod_payout_conflict`, never an amount reason.
- The reference character rule is enforced by core and the API (400 validation, same rule). PostgreSQL regular expressions have no Unicode property classes, so
  the DB CHECK enforces only the length and the absence of leading/trailing whitespace. Core re-validates stored references on a replay: making the rule stricter
  later needs a data check or a migration of existing `cod_payout` rows first.
- Eligibility reasons keep the §7 names and order (`store_pickup`, not a new name); they are public discovery values from step 4 on.

- Schema additions in migration 0029 beyond §10 (step 2): same-order composite FKs `(order_id, shipment_id) -> shipment(order_id, id)` for
  `sales_order.cod_shipment_id` (hand-written in SQL: the Drizzle schema files cannot import each other), `cod_payout` and `cod_attention`, with a new unique
  `shipment(order_id, id)`; CHECKs `cod_shipment_id` only on a COD order, evidence only with a disposition, an operation claim only on a COD shipment, a confirmed
  COD amount only with a requested one, `cod_enabled` only with a provider and never store pickup, and the `cod_attention` subject shape (payout codes carry a
  reference and amount, carrier codes a shipment).

- Privacy classes as implemented in migration 0029's inventory (step 2 review), where they differ from or refine the text above:
  - `sales_order.cod_closure_evidence`: free text, D10, exported, set to NULL on anonymisation (owner decision 5).
  - `shipment_status_change.reason`: D13, not exported, kept: the shipment journal is append-only (trigger-protected) and is not part of the personal-data
    export, so it cannot be anonymised in place; staff are told not to type personal data into it. Legal review stays a TODO in the inventory.
  - `cod_payout.payout_reference`: D14 with the payout line (exported, kept), not D10: it belongs to the settlement record, not to the order's free text.
  - `cod_attention.payout_reference` and `resolution_note`: not exported, kept: operational items for staff, cleared from view by resolution, never shown to the
    customer. Legal review stays a TODO in the inventory.
- `cod_payout` rows are immutable once written (trigger, like `order_discount_immutable` in 0028): a correction is an attention item and a manual accounting
  step, never an update of the settlement record. The DB also refuses a payout whose gross, currency or shipment differ from the order's total, currency and
  pinned shipment, and refuses changing an order's `payment_method` or `cod_shipment_id` while a payout exists (defence in depth, step 2 review).

- Orchestrator decisions (2026-12-01, step 3 review; owner away, agent-council rule, reported to the owner):
  - A waybill that reaches `returned` before dispatch closes the carrier work of an `awaiting_payment` COD order: holds clear in the tracking result
    transaction, an attention item is raised, cancel and expiry release the reservations normally, and the order may get a new label (a COD shipment in
    `returned` is not active). `returning` stays live.
  - While a cancel claim is open, a reported movement status (`in_transit`, `arrived`, `delivered`, `returning`) proves the cancel did not happen: the claim
    clears as for a definitive refusal, the status applies and `stale_carrier_answer` is raised; ignored answers still store the carrier status code and time.
    Confirm-absent refuses a claim younger than the carrier timeout or the 15-minute overdue threshold.
  - `cod_payout` refuses DELETE as well as UPDATE and TRUNCATE; test fixtures isolate data without deleting payout lines.
- Interpretations accepted in the step 3 review: a carrier cancel after dispatch leaves the shipment status unchanged and raises
  `waybill_cancelled_after_dispatch` once per order, shipment and code (never again after an admin resolved it); a definitive carrier refusal of a cancel clears
  the cancel claim (nothing happened at the carrier); the COD create dry run uses `ReservationsService.checkCommitManyIn` because no waybill exists yet.
- The `cod_attention` open key includes the amount: identical retries dedupe, a second partial payout with another amount is kept.
- `OrderReadPort` (plugin view) carries `codShipmentId`, `codClosureDisposition` and the payout line (§9); the staff-only closure evidence and attention items
  stay in the admin HTTP view only.

- Checkout (step 4 review): discovery never reports `cod_disabled` (with COD off it offers no COD entry at all, so non-COD shops see unchanged answers);
  `store_pickup` and `zero_total` are unreachable in discovery (the DB never allows `cod_enabled` on store pickup, and a zero total takes the manual fallback
  first); the `shipping_method` row is read without a lock, as before: an admin toggling `codEnabled` during a placement can race it, which is harmless because
  existing COD orders always drain and the carrier capability is still checked.

### Step 6 work list (UI; step 6 resolves every site listed here, marked or not)

- Admin (orders area, lazy messages): reasons `operation_in_progress`, `no_open_operation`, `not_cod_shipment`, `cod_order_not_open`,
  `cod_dispatch_deadline_passed`, `waybill_not_found`, `claim_too_recent`, `zero_total`, `carrier_no_cod` (shipment create); labels for every `cod_attention`
  code including `waybill_returned_before_dispatch`, with the guide line "returned means back at the carrier's branch, not on the shelf: collect the parcel
  before selling those units"; the lazy-reason fallback passes the code to `errors.reference` like the unknown-code path; method-aware order actions (dispatch,
  payout, closure, attention resolve, confirm absent) and the COD fields in the order and shipment views.
- Storefront: the `cod` method name (`payment-method-name.ts`), texts for `cod_amount_limit`, `backorder_lines` and `cod_waybill_pending`, the COD choice
  in checkout with `payment.cod.feeNote`, and the COD order page (delivery-payment instructions, no Pay button, dispatch deadline wording).

- PR3b / S1 note (step 5 review): the COD mails and checkout keep the plan's fee line ("the money-transfer fee is paid separately at the carrier's
  rates"). Who pays the transfer fee is a carrier or contract setting, so PR3b makes that line conditional on the carrier's COD profile.
- COD tracking (step 5 review): a COD shipment that reports `returned` straight from `created`, `in_transit` or `arrived` passes through an implied `returning`
  step in the same transaction, before and after dispatch; non-COD shipments keep the core transitions unchanged (see Open items).

- UI placement (step 6): there is no separate admin guide; the manual-return checklist lives in `docs/api/orders.md` "Cash on delivery" and in the closure
  dialog. The COD attention list is a section on the admin orders list page, not its own route (a route needs eager strings in the initial bundle).

## Open items (core shipping, outside COD; raised with the owner 2026-12-01)

- The core shipment machine has no transition from `created`, `in_transit` or `arrived` straight to `returned`. A carrier that skips `returning` between two
  polls is refused and ignored. For COD shipments the API passes an implied `returning` step in the same transaction (with and without a cancel claim,
  before and after dispatch; review-approved), so COD is covered. Non-COD shipments keep the gap; changing `SHIPMENT_TRANSITIONS` is out of this PR.

## Implementation order (PR3a)

Steps (each reviewed separately; `TODO(fluxkit): ADR 0063 step N` comments refer to these numbers):
1. Core rules and the minimal apps changes for the new status.
2. Migration C (`0029_cash_on_delivery`) with privacy inventory.
3. API: `markPaidIn` COD refusal, shipment claim/holds/fencing, sweep, confirm-absent, dispatch, settlement, closure, `cod_attention`, cancel/expiry guards,
   job 8/12 changes, shipping port and fake carrier COD.
4. Checkout: discovery and placement eligibility, COD config, dispatch deadline snapshot.
5. Mail.
6. Storefront and admin UI.
7. Feature-matrix modes, e2e, CI, remaining docs, HANDOFF and the PR.

Rules:
- Config variables land with their first reader (`pnpm check:env`); migration C lands with its privacy inventory classification.
- The `markPaidIn` COD refusal is in the first API step; `cod_waybill_pending` expiry/cancel guards and the shipment claim land before or with dispatch admission,
  and all of them before checkout can place a COD order.
- Each API step runs `pnpm openapi:export`, updates `packages/api-client` and `docs/api/`; no e2e with COD on before the mail step.

## Owner decisions (2026-11-30, relayed by the orchestrator; each the recommended option)

1. A missing waybill after a lost create answer is confirmed manually by an operator ("Оператор вручную"): mandatory reason, audited, route and effects in §6.
   Supersedes the plan's "authoritative carrier evidence" wording (approved plan deviation).
2. `not_collected` is dropped ("Убрать «не собрано»"): closure is `returned` or `lost`, gated on shipment evidence (§3).
3. A refused or closed COD order releases its discount code ("Вернуть"), like an expired unpaid online order (§9, #386 predicate).
4. A payout after closure raises an admin attention item; the order stays closed and accounting handles the money by hand ("Сигнал в админке"); no reopening (§4).
5. Closure evidence is cleared on erasure ("Очищать", 2026-11-30): `cod_closure_evidence` is set to NULL by anonymisation like `cancellation_reason`.
