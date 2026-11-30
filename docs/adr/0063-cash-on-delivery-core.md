# 0063. Cash on delivery: core status, stock, holds and settlement

Status: accepted pending orchestrator review (2026-11-30, payment-choice plan PR3a).

Design for PR3a of the owner-approved [payment-choice plan](../plans/2026-11-27-payment-choice.md), Part C and quiz answers 1, 4, 5, 7 and 8. The plan calls this
ADR "0061"; that number went to the deploy ADR and 0062 to WayForPay, so COD takes 0063. Supersedes in part [ADR 0032](0032-online-payments.md) §4 ("cash on
delivery gets its own ADR") and [ADR 0017](0017-orders.md) / [ADR 0029](0029-shipping.md) for the COD-only status and transitions below. Nova Post
COD fields, the restricted bank profile and S1 are PR3b; PR3a has no real carrier that offers COD, so no production shop can sell with COD after PR3a.

## Context

Facts in the code at `33bdbbe7`:
- The order has one status (`packages/core/src/orders/status.ts`): `awaiting_payment -> paid -> fulfilled`, plus `cancelled`/`expired`. The transition table picks one
  stock effect per pair; `OrdersService` is the only status writer; `EVENT_BY_STATUS` maps a target status to one event; `statusColumnsFor` writes timestamps.
- No DB CHECK ties status to `paid_at`/`fulfilled_at`; only code and retention (`closingTime`) assume "fulfilled implies paid".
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
- `PAYMENT_COD_ENABLED` (default `false`) switches NEW COD checkouts only, independent of `PAYMENT_PROVIDERS_ENABLED` and `FEATURES_ENABLED`. Existing COD orders
  always drain (label, dispatch, settlement, cancellation, closure keep working with the flag off).

### 2. One new status, `fulfilled_unpaid`, COD only

`fulfilled_unpaid` = dispatched (stock sold, `fulfilled_at` set), collection not confirmed (`paid_at` NULL). It is not terminal.

| Transition | Actor | Method | Stock effect | Columns | Event |
|---|---|---|---|---|---|
| null -> `awaiting_payment` | customer, guest | any | `reserve` | as today | `order.placed` |
| `awaiting_payment` -> `paid` | admin, system | **not cod** | `commit` | as today | `order.paid` |
| `awaiting_payment` -> `fulfilled_unpaid` | admin | **cod only** | `commit_all` | `fulfilled_at` | `order.cod_dispatched` |
| `fulfilled_unpaid` -> `fulfilled` | admin | **cod only** | `none` | `paid_at`, `payment_reference` | `order.cod_settled` |
| `awaiting_payment` -> `cancelled` | customer, guest, admin | any | `release` | as today | `order.cancelled` |
| `awaiting_payment` -> `expired` | system | any | `release` | as today | `order.expired` |
| `paid` -> `fulfilled` | admin, system | not cod | `commit` | as today | `order.fulfilled` |
| `paid` -> `cancelled` | admin | not cod | `release_unsold` | as today | `order.cancelled` |
| `fulfilled_unpaid` -> `cancelled` | admin | **cod only** | `release_unsold` | `cancelled_at`, reason | `order.cancelled` |

- Core `decideTransition(from, to, actor, method?)` gains an optional method argument (omitted = not COD). A COD-only rule refuses a non-COD order and
  `awaiting_payment -> paid` refuses a COD order, both `invalid_transition`, decided before any write. Existing callers keep their behaviour.
- The event is decided per transition (`orderEventTypeFor(from, to)`). COD emits the two new events once each, payload `{orderId, orderNumber, status}`, and never
  `order.paid`/`order.fulfilled`; the existing events keep their payloads and timing for online and manual orders.
- `commit_all` commits every reservation of the order in one transaction (existing lock order). Any non-`active` reservation or `insufficient_stock` refuses with
  `awaiting_stock` and rolls back the whole transition; there is no backorder deferral. Dispatch also clears the hold markers (§5).
- `none` changes only payment columns, status, journal and event: `fulfilled_at` and stock are untouched. Tests prove payment never commits stock twice.
- `markPaidIn` refuses every COD order, in any status, under the order lock with `order_not_payable`. A verified online success bound to a COD order therefore keeps
  its fact and goes to late-payment attention and a full refund, never `invalid_transition` or a rollback. `markPaidManually` inherits it. Attempt creation keeps its
  existing `payment_not_available` for `cod`.

### 3. Admin actions

- **Dispatch COD order** reuses `POST /admin/orders/{id}/mark-fulfilled` (`orders.write`) with method-aware admission: for a `cod` order in `awaiting_payment` it
  requires an active shipment with a waybill (`created` or later, not `cancelled`/`failed`), no open operation claim (§6) and all reservations `active`; refusal
  `cod_waybill_required` (409). A non-COD order behaves as today.
- **Confirm COD payout**: new `POST /admin/orders/{id}/cod-settlement` (`orders.write`), only in `fulfilled_unpaid`. Body `{payoutReference, grossAmount, currency,
  netAmount?}` (integer minor units). Gross must equal `total_amount` in the order currency (`amount_mismatch`); net is optional, same currency, `0 <= net <= gross`.
  A carrier fee never makes a fully collected order look underpaid.
- **Close COD refusal/return**: new `POST /admin/orders/{id}/cod-closure` (`orders.write`), only in `fulfilled_unpaid`. Body `{disposition: "returned" | "lost" |
  "not_collected", reason}` (reason 1-500, stored as the cancellation reason). Moves to `cancelled` with `release_unsold`; nothing is active, so it never restocks.
  Physical stock stays the existing manual inventory `return` adjustment with the checklist in the admin guide (quiz answer 5); the known double-adjust risk is
  documented.
- No permission changes; server guards mirror the UI hints. Generic mark-paid is never relaxed for COD.

### 4. Payout line

- New table `cod_payout`: one row per COD order (`order_id` unique, FK RESTRICT), `shipment_id` (FK RESTRICT), `carrier` and `waybill` copied from the locked
  shipment (never caller-selected), canonical `payout_reference` (trimmed, NFC, 1-128 visible characters, case preserved), `gross_amount`, optional `net_amount`,
  `currency`, `created_by` (staff, FK SET NULL), `created_at`. Unique `(carrier, payout_reference, waybill)` and `order_id`: one batch reference may cover several
  waybills, but one line cannot settle two orders.
- Payout insert, the order's `paid_at`/`payment_reference` (the canonical payout reference), status, journal and `order.cod_settled` commit in one transaction under
  `sales_order -> shipment` locks. A replay with the same line and amounts answers the settled order; different data refuses `cod_payout_conflict` (409).
- References and amounts never appear in event payloads or logs.

### 5. Dispatch deadline and reservation hold

- `ORDER_COD_DISPATCH_TTL_HOURS`, integer 1..720, default 72 (quiz answer 7). At placement a COD order snapshots `expires_at = placed_at + TTL`; reservations expire
  at that plus the existing 10-minute grace. It is a dispatch deadline, not a payment deadline: the online TTL, invoice margin and expiry deferral (`decideExpiry`)
  never apply to COD. `MAX_OPEN_ORDERS` counts awaiting COD orders as today.
- `reservation.expiry_held boolean not null default false`. `ReservationsService.expireOne` reads it under the reservation row lock it already takes and skips a held
  reservation, also when the row came from a stale candidate page; the candidate query also excludes held rows, only as an optimisation. The sweep never reads the
  order while holding inventory locks. A hold has no time limit; elapsed time never releases it.
- Order expiry (job 1) and customer/guest/admin cancellation refuse a COD order while its shipment has an open claim or a live or uncertain waybill (new
  `cod_waybill_pending`, 409; job 1 skips and reports it). `fulfilled_unpaid` has no active reservations, so nothing in it expires.

### 6. Shipment operation claim (COD create and cancel)

- New shipment columns: `operation` (`create` | `cancel` | null), `operation_token` (uuid), `operation_claimed_at`, and the snapshot `cod_amount`/`cod_currency`
  (null for non-COD).
- COD lock order: `sales_order -> shipment -> inventory` (existing product/variant/level/reservation order inside), for claim, dispatch, settlement, reconcile, cancel
  and their result transactions. Carrier I/O is always outside transactions.
- **Create**: in one transaction before any carrier call, check the order is `awaiting_payment`, `cod`, not past its deadline and all reservations `active`; dry-run
  `commit_all`; set `expiry_held` on every reservation; insert the `pending` shipment with `operation=create`, a fresh token and the COD amount = `total_amount` in the
  order currency. If the sweep expired a reservation first, the claim fails and no carrier call happens. For COD a waybill label admits an eligible
  `awaiting_payment` order; online orders still require `paid`.
- **Cancel**: an `operation=cancel` claim is persisted under `sales_order -> shipment` locks before I/O. It is admitted only while the COD order is
  `awaiting_payment` (dispatch first); once dispatched the generic cancel refuses `cod_dispatched` even if the shipment still reads `created`, and only closure (§3)
  applies. A claim blocks dispatch, a second create and competing results.
- **Fenced completions**: create, reconcile, cancel and tracking results apply only for the matching shipment ID, token and expected status. A stale answer may
  raise attention but cannot clear a newer claim or hold, or restore a cancelled waybill. An uncertain external write is never repeated without proof it was not
  accepted.
- Holds clear, under inventory locks, on a definitive create failure, a confirmed cancellation or a dispatch. If the order deadline already passed, the order's active
  reservations are released in that transaction and the order expires; otherwise they return to deadline expiry.
- For COD shipments the 5-minute `not_found` fallback is suppressed: a missing waybill is not conclusive. An ambiguous create/cancel/lookup keeps the claim and holds
  until the carrier shows the waybill (recovered) or an operator records absence with new `POST /admin/shipments/{id}/confirm-absent` (`shipping.manage`, reason
  required, journalled). Overdue claims show in the admin attention queue; elapsed time is never evidence.

### 7. Checkout eligibility

- Discovery returns `{code:"cod", kind:"cod", labelKey:"payment.method.cod"}` last, only when COD is enabled, the selected shipping method has `cod_enabled` (new
  `shipping_method.cod_enabled boolean not null default false`), its provider is enabled and declares the COD capability for the order currency, the method is not
  store pickup or digital, and `0 < total <= PAYMENT_COD_MAX_AMOUNT` (integer minor units, required when COD is enabled, no default). Admin can set `cod_enabled` only
  on a method whose provider declares the capability.
- Placement rechecks all of it under the checkout locks, without network (`payment_method_unavailable`, or `cod_amount_limit` 409). The COD-only omission rule from
  PR1 (`payment_method_required`) applies. The checkout fingerprint is unchanged (PR1 already includes the method).
- The COD amount is the locked `sales_order.total_amount` (after discounts); it excludes the carrier's own on-delivery charges/fees and is never `declaredValue`.

### 8. Shipping port extension (additive)

- Optional `cashOnDelivery?: { currencies: readonly string[] }` on the provider's capability metadata, and optional `WaybillRequest.cod?: { amount: number; currency:
  string }` (integer minor units). Absent means no COD; a provider without the capability never receives `cod` (core refuses before I/O).
- The fake shipping provider (test only) declares the capability for UAH and records `cod` on its waybills. Nova Post gains it in PR3b.

### 9. Consumers of the new status

`fulfilled_unpaid` is unresolved operational work everywhere: erasure's open statuses (account erasure cannot orphan a live COD receivable), retention (settled COD
ages from `paid_at`, cancelled/expired COD from closure, never `fulfilled_at`), account/admin filters, export, the api-client union, storefront/admin labels and mail
guards. The discount code release predicate `NOT (status IN ('cancelled','expired') AND paid_at IS NULL)` stays correct: a COD order closed before settlement is
unpaid and releases the code; `fulfilled_unpaid` does not.

### 10. Data model (migration C, next free number)

- The three status CHECKs (`sales_order`, journal from/to) gain `fulfilled_unpaid`; `shipping_method.cod_enabled`; `reservation.expiry_held`; the shipment columns of
  §6; table `cod_payout`. CHECK: `cod_amount` and `cod_currency` both null or both set, amount positive.
- The down migration refuses while any `fulfilled_unpaid` order/journal row, `cod_payout` row, held reservation, open operation claim, shipment with a COD amount or
  `cod_enabled` method exists.
- Privacy inventory: payout amounts/references are accounting data (D8/D13); tokens and holds are internal IDs/flags, never personal.

### 11. Contracts and versioning

- Additive: routes, events, config variables, port members, shipment/order fields. The order status union gains a member, potentially breaking for exhaustive
  clients; the contract is pre-release (`docs/contracts/README.md`), so this is recorded in `CHANGELOG.md` as a behaviour/type change, not a silent minor.
- Deployment order: schema and API, then clients, then COD activation. Old binaries must not run against COD orders.

## Consequences

- COD orders take a separate, explicit path through one status writer; online and manual orders keep their exact transitions, events and stock behaviour.
- A live or uncertain carrier operation always outranks the clock: stuck claims become visible operator work, never silent releases or double carrier writes.
- Settlement and returns are manual in v1. Tracking codes are evidence shown to staff, not settlement (plan, "Settlement, refusal and returns").
- PR3a proves the races with the fake carrier only; production COD needs PR3b (Nova Post fields, bank profile) and the owner's S1 evidence.

## Open questions for review

1. Operator `confirm-absent` (§6) is the only absence proof for COD in v1; a provider-declared authoritative lookup is the alternative, deferred until a carrier
   documents one.
2. No automatic reminder mail for overdue claims; the admin attention list only.
