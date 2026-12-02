# Plan: manual cash on delivery (staff make the waybill in the carrier's cabinet)

Status: **approved 2026-12-02 by the owner** ("Approve as recommended": all three questions at the end answered with the recommended
option). AGENTS.md section 7; red zone: payments, checkout, schema, a public contract change.

## Goal

A shopper who picks a Nova Post branch, locker or courier method can choose "оплата при отриманні" (cash on delivery) at checkout. The store
**never asks Nova Post to collect money through the API**. It only records that the order is COD. Staff create the waybill by hand in the
Nova Post business cabinet with the COD ("Контроль оплати" / післяплата) box ticked for the order total. When the money arrives, staff
settle the order by hand.

Owner (2026-12-02, translated): "the user picks Nova Post, then either pays now or cash on delivery; if COD, we just show in the admin that
the item must be sent with COD. Why all this complexity, just to create the waybill?"

Done: on the test server a shopper can choose Nova Post plus cash on delivery; the admin shows the order as "send with COD by hand,
amount X"; no COD request ever reaches the carrier.

## What exists and is reused (checked in the code at `5fcdda4c`)

- ADR 0063 (PR3a) built the whole COD core: method `cod`, `PAYMENT_COD_ENABLED`, `PAYMENT_COD_MAX_AMOUNT`, `ORDER_COD_DISPATCH_TTL_HOURS`,
  status `fulfilled_unpaid`, stock holds (`reservation.expiry_held`), dispatch through `mark-fulfilled`, settlement (`cod-settlement`,
  table `cod_payout`), closure (`cod-closure`, `returned`/`lost`), `cod_attention`, the COD mails, the storefront COD choice and the admin
  COD panel. **All of it is reused unchanged.** This plan adds only a second way to get the waybill.
- What blocks COD on the test server today: checkout eligibility (`packages/core/src/payments/cod-eligibility.ts`) requires the method's
  carrier to declare the COD capability (`carrier_no_cod`), and `CodCarrierPolicy` (`apps/api/src/shipping/registry/cod-carrier-policy.ts`)
  withholds that capability from `nova_post` (`STUB_ONLY_COD_SHIPPING_PROVIDERS` in `packages/config`). The admin cannot even set
  `codEnabled` on a Nova Post method. Dispatch (`apps/api/src/orders/cod/cod-dispatch.ts`) needs one active shipment whose
  carrier-confirmed COD amount equals the order total.
- The carrier tracking port takes tracking numbers only (`track({trackingNumbers, phones})`), so a waybill made in the cabinet can be
  tracked by its number with the same read-only API key, without any money call.
- The `payment-cod-ineligible` feature-matrix mode already boots `nova_post` with an invented key and a fetch wrapper that refuses every
  Nova Post request; the new mode reuses that harness to prove "no carrier call".

## Decisions

### D1. A per-method COD mode: `carrier` (today) or `manual` (new)

- New column `shipping_method.cod_mode text not null default 'carrier'`, CHECK `IN ('carrier','manual')`. Existing methods keep
  `carrier` and behave exactly as today. `cod_enabled` stays the on/off switch; `cod_mode` says how the money is collected.
- Admin method API: `codMode?: "carrier" | "manual"` on create and patch, in the method view (admin only, never in store views).
- Rules for `codEnabled: true`:
  - `carrier`: unchanged (provider must declare the capability for the shop currency, Nova Post stays blocked by the stub gate).
  - `manual`: the method needs a provider (the existing DB CHECK) and is not store pickup (existing CHECK). **No carrier capability is read
    and no bank profile is needed.** Any enabled shipping provider qualifies, Nova Post included.
- Admin method form: the COD control becomes a select: "Off", "Collected through the carrier's API", "Manual: staff create the waybill in
  the carrier's cabinet". The manual option shows a hint: "Every COD order of this method must be sent by hand with COD for the order total."

### D2. The order remembers its COD mode

- New column `sales_order.cod_collection text null`, CHECK `IN ('carrier','manual')`, and CHECK
  `(payment_method IS NOT DISTINCT FROM 'cod') = (cod_collection IS NOT NULL)`. Placement copies the method's `cod_mode` under the checkout
  locks; a later edit of the method never changes an existing order. The migration backfills `carrier` for existing COD orders before
  adding the CHECK (switching a payment method to or from `cod` is already refused, so the CHECK holds afterwards).
- Admin order view and `OrderReadPort`: `codCollection: "carrier" | "manual" | null`. Store views: not exposed (the shopper sees the same
  COD page either way).

### D3. Checkout eligibility for a manual method

- `CodShippingMethodFacts` gains `codMode`. For `manual`, `decideCodEligibility` skips the carrier checks (`carrier_no_cod`,
  `currency_not_supported`, the carrier's route check, the carrier's maximum and `cod_profile_missing`). Everything else is unchanged and
  in the same order: COD switched on, a shipping method with `codEnabled`, not store pickup, every line on hand, total above 0 and at most
  `PAYMENT_COD_MAX_AMOUNT`. No new reason codes.
- Discovery and placement read `cod_mode` from the method row they already read; placement rechecks under the checkout locks as today.
  For a manual method no bank profile is pinned (`cod_bank_profile_version_id` stays NULL).

### D4. The API never creates a waybill for a manual COD order

- `POST /admin/orders/{id}/shipments` on an order with `cod_collection = 'manual'` refuses **before any carrier call** with 409
  `rule_violation` `cod_manual_waybill` ("this order is cash on delivery by hand: create the waybill in the carrier's cabinet with COD").
  This is the guard that matters: a plain API waybill without collection would hand the parcel over unpaid.
- `CodCarrierPolicy`, `STUB_ONLY_COD_SHIPPING_PROVIDERS`, the Nova Post COD wire code and the S1 table are **not touched**. The automated
  Nova Post COD gate stays closed. A manual order never reaches `WaybillRequest.cod`.

### D5. Staff record the hand-made waybill number

New route `POST /admin/orders/{id}/shipments/manual` (`orders.write`, CSRF header, admin audit log), only for a COD order with
`cod_collection = 'manual'` in `awaiting_payment`, before its dispatch deadline, with no active shipment. Body (strict):
`{trackingNumber, codAmount: {amount, currency}}`.

- `trackingNumber`: trimmed, the existing `CARRIER_REFERENCE_PATTERN`; unique per provider (the existing unique key catches a typo that
  repeats another order's number: 409 `conflict`). A provider-specific format check (Nova Post: 14 digits) is not added in this plan.
- `codAmount`: the amount the operator typed into the cabinet's COD field. It must equal the order total and currency, otherwise 409
  `cod_amount_mismatch` and nothing is written. This is a deliberate re-entry: the operator confirms the amount, the API does not trust
  a checkbox.
- One transaction under the existing `sales_order -> shipment -> inventory` locks: the same checks as the COD create claim (deadline, lines
  on hand, all reservations `active`, a `commit_all` dry run), the expiry holds on every reservation (`holdExpiryManyIn`), and a shipment
  row inserted straight in `created` with `origin = 'manual'`, the order's provider and service, `cod_amount` and `cod_confirmed_amount`
  both the order total (the confirmation is the operator's, recorded as such by `origin`), no operation claim, no `provider_ref`, tracking
  due in 2 hours, journal row `null -> created` with the admin as the actor, and the `shipment.created` event (so the shopper gets the
  existing COD "label prepared" mail with the tracking number).
- Refusals (409 `rule_violation`): `not_cod_manual` (not a manual COD order), `cod_order_not_open`, `cod_dispatch_deadline_passed`,
  `shipment_exists`, `reservation_not_active`, `awaiting_stock`, `cod_amount_mismatch`; 400 for the body.

### D6. A manual shipment afterwards

- **Dispatch** is the existing `mark-fulfilled` with no change: `decideCodDispatch` accepts the manual shipment because its confirmed amount
  equals the total. Dispatch pins it in `cod_shipment_id`, commits the stock and sends the existing "on its way, pay on delivery" mail.
- **Settlement and closure**: the existing routes, unchanged. The payout line copies the carrier and the waybill number from the pinned
  shipment as today.
- **Tracking stays on** (read-only): the tracking job and the refresh button poll the number like any other COD shipment. When the carrier
  answers, the existing COD tracking rules apply (a waybill cancelled in the cabinet before dispatch clears the holds; after dispatch it
  raises the existing attention item; `returning`/`returned` count as closure evidence). When tracking cannot find a number (wrong number,
  another cabinet), the shipment simply stays `created` and staff work from the cabinet; no rule depends on tracking.
- **Cancel** (`POST .../shipments/{shipmentId}/cancel`) of a manual shipment makes **no carrier call**: staff first cancel the waybill in
  the cabinet, then cancel it here. Same admission as the COD cancel today (only before dispatch, else `cod_dispatched`); the shipment
  becomes `cancelled`, the holds clear (and the order expires in that transaction when its deadline has passed). A new number can then be
  recorded.
- **Label**: `409 label_not_available` (print it from the cabinet). **Reconcile** and **confirm-absent** do not apply (a manual shipment never
  has an open claim): `409` with their existing reasons.

### D7. Shipment schema for manual rows

- New column `shipment.origin text not null default 'api'`, CHECK `IN ('api','manual')`; CHECK `origin = 'api' OR (cod_amount IS NOT NULL AND
  operation IS NULL AND provider_ref IS NULL)` (a manual row is always COD and never has a claim).
- The parcel fields the operator never gives (`weight_grams`, `length_mm`, `width_mm`, `height_mm`, `declared_value_amount`) become nullable
  with CHECK `origin = 'manual' OR (all five NOT NULL)`. API rows keep exactly today's rules. `payer` is copied from the order's shipping
  snapshot; `seats` keeps its default.
- Admin shipment view gains `origin`; the five members become nullable in the admin view (the contract is pre-release; `CHANGELOG.md` notes
  the type change). Store views do not carry them.

### D8. Admin order screen

- A manual COD order in `awaiting_payment` with no active shipment shows a notice instead of "Create waybill":
  "Cash on delivery by hand: create the waybill in the Nova Post cabinet with COD (післяплата) for {amount}. Then enter its number here."
  The carrier name is the order's shipping method title. Below it a small form: waybill number, the COD amount typed in the cabinet
  (pre-filled empty, so the operator re-types it), and "Save waybill".
- With a recorded manual waybill: the shipment card says "Made by hand in the carrier's cabinet"; no label download; "Cancel" explains that
  it must be cancelled in the cabinet first. The existing COD actions (dispatch, payout, closure, attention) are unchanged.
- The orders list shows a "COD by hand" marker for manual COD orders still waiting for a waybill, and the existing attention section lists
  manual COD orders with no waybill as their dispatch deadline nears (derived by query, nothing stored).
- Every new string goes through the admin messages in `uk` and `en`; new error codes get their friendly texts and the lazy-reason fallback.

### D9. Storefront and mail

- No storefront change: the COD choice, its fee note and the COD order page already exist and do not depend on the collection mode.
- No new mail: recording the waybill emits `shipment.created` and dispatch `order.cod_dispatched`, both with their existing COD wording.
  The existing fee note ("the carrier's money-transfer fee is paid separately at the carrier's rates") stays; who pays it is set in the
  cabinet, which is consistent with manual mode.

### D10. Configuration

- No new variable. Manual COD uses the existing `PAYMENT_COD_ENABLED=true` (switches new COD checkouts), `PAYMENT_COD_MAX_AMOUNT` (required
  when on) and `ORDER_COD_DISPATCH_TTL_HOURS` (default 72: staff have that long to record the waybill, else the order expires and its stock
  returns). Documented in `docs/contracts/config.md` and `.env.example` comments only.

### D11. ADR

ADR 0066 "Manual cash on delivery" records D1 to D7 and supersedes in part ADR 0063 §6 (a COD waybill may come from the carrier's cabinet,
recorded by staff) and §7 (a manual method needs no carrier capability). ADR 0063 itself is not edited.

## Data model: migration `0032_manual_cod` (up and hand-written down)

- Up: `shipping_method.cod_mode` (+CHECK); `sales_order.cod_collection`, backfill `'carrier'` where `payment_method = 'cod'`, then both
  CHECKs; `shipment.origin` (+CHECKs), drop NOT NULL on the five parcel columns and add the "API rows need them" CHECK.
- Down: refuses (counts and names the rows) while any `cod_mode = 'manual'` method, `cod_collection = 'manual'` order or `origin = 'manual'`
  shipment exists; otherwise drops the columns and restores NOT NULL. Tested up, down, up, down on a `_test` database.
- Privacy inventory: all three columns are internal operational flags, not personal data, kept on anonymisation. The manual tracking number
  is the existing `tracking_number` class.

## Tests and checks

- Core (Vitest): `decideCodEligibility` for `manual` (eligible on a carrier without the capability, still refuses store pickup, backorder,
  zero total, over the cap; `carrier` unchanged).
- API integration (real Postgres): method rules (`manual` allowed on `nova_post` with the stub gate on; `carrier` still `carrier_no_cod`);
  discovery and placement on a manual Nova Post method; `POST .../shipments` refuses `cod_manual_waybill` with zero provider calls (a spy
  carrier); the manual record route (every refusal, the holds, the event, uniqueness, deadline); dispatch, settlement, closure and cancel on a
  manual shipment; tracking of a manual number with the fake carrier; migration up/down/up/down; the down refusal.
- Feature matrix: new mode `payment-cod-manual` in the `core` group (`scripts/feature-matrix-cod.sh`): `nova_post` with an invented key and
  the existing fetch wrapper that refuses every Nova Post request; a manual method; discovery offers `cod`; place; the API create route
  refuses; record the waybill; dispatch; settle; outbox has `order.placed`, `shipment.created`, `order.cod_dispatched`, `order.cod_settled`.
  The wrapper's request log must show no Nova Post request apart from what the harness allows today, and never a waybill create.
  `payment-cod-on`, `payment-cod-off` and `payment-cod-ineligible` keep passing unchanged.
- E2E (Playwright): storefront checkout choosing COD on a manual method; admin: the manual notice, recording the number, dispatch, payout.
- Before the PR: `pnpm lint`, `format:check`, `typecheck`, `check:boundaries`, `check:env`, `check:docs`, `pnpm test`, the COD matrix modes
  and `pnpm test:e2e`; `pnpm openapi:export`; schema drift.

## Docs touched

`docs/adr/0066-manual-cash-on-delivery.md`, `docs/api/shipping.md` (method `codMode`, manual route, manual shipment rules),
`docs/api/orders.md` ("Cash on delivery": manual mode, `codCollection`), `docs/api/openapi.json`, `packages/api-client`,
`docs/contracts/config.md`, `docs/contracts/api.md` (shipment row), `docs/files/*` for new files, the privacy inventory,
`packages/providers/nova-post/README.md` (one line: manual COD needs no change in this package; the S1 gate is unchanged), `CHANGELOG.md`
(schema and the nullable shipment members), `docs/HANDOFF.md`, `AGENTS.md` section 1 (feature-matrix mode list).

## Turning it on for the test server (after merge and deploy; owner or orchestrator)

1. Nova Post plain delivery enabled (separate task).
2. `PAYMENT_COD_ENABLED=true` and `PAYMENT_COD_MAX_AMOUNT=<cap in kopiyky>` in the server's env; restart.
3. In the admin, on each Nova Post method: COD "Manual".

## Risks

- **Human error in the cabinet**: staff could forget to tick COD or type another amount. The API cannot see the cabinet. Mitigations: the
  admin notice names the amount, the operator re-types it when recording, and the payout must equal the total. A parcel sent without COD is
  a real loss this plan cannot prevent; the owner accepts that by choosing the manual model.
- **Tracking may not find a number** made under another cabinet or account; then no automatic status, everything else works.
- **Nullable parcel members** in the admin shipment view: an admin client that assumed numbers must handle `null` (only our admin, updated
  in this PR).
- Rollout order as ADR 0063: migration and API first, then the admin, then switching manual COD on.

## Out of scope

The automated Nova Post COD (S1, PR3b gate), who pays the transfer fee, a Nova Post-specific waybill number check, importing payouts from
the cabinet, Nova Post plain delivery setup.

## Implementation steps (after approval; Developer = Codex, QA = a different agent; one PR, not merged without the owner)

1. Core eligibility (`codMode`) with tests.
2. Migration `0032_manual_cod`, schema, privacy inventory; up/down tested.
3. API: method rules, checkout facts and the order snapshot, the `cod_manual_waybill` guard, the manual record route, cancel/label/reconcile
   for manual rows, views, OpenAPI, api-client, docs.
4. Admin UI and messages (`uk`, `en`).
5. Feature-matrix mode, e2e, ADR 0066, CHANGELOG, HANDOFF; full local checks; QA review; PR.

## Questions for the owner (recommended answer first)

1. Staff enter the Nova Post waybill number in the admin after making it in the cabinet (needed for tracking, the payout line and the
   returns flow). **Recommended: yes.** Alternative: no number at all, which would need a separate path through settlement and returns.
2. Recording the number and "Відправлено" (dispatch) stay two buttons, as today: the number when the waybill is made, dispatch when the
   parcel is handed over. **Recommended: two buttons.** Alternative: one button that does both.
3. The operator re-types the COD amount when recording the number, and it must equal the order total. **Recommended: yes.**

## Implementation notes

- D8: the order list marks manual COD orders in `awaiting_payment`. The attention section does not add a pre-deadline item for orders
  without a waybill. Those orders expire normally and release their stock.
- Placement rechecks the shipping method under lock for every COD order, not only Nova Post orders with a pinned payout profile.
