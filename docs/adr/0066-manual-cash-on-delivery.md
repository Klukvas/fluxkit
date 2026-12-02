# ADR 0066: Manual cash on delivery

Status: accepted by the owner, 2026-12-02 ([approved plan](../plans/2026-12-02-manual-cod.md)).
Supersedes in part [ADR 0063 §6](0063-cash-on-delivery-core.md#6-shipment-operation-claim-cod-shipments-only-non-cod-unchanged-adr-0029)
and [§7](0063-cash-on-delivery-core.md#7-checkout-eligibility).
The carrier-API path in ADR 0063 remains unchanged.

## Context

Shoppers need to choose cash on delivery (COD) for Nova Post without waiting for the carrier's collection API to be verified.
Staff can instead create the waybill in the carrier's cabinet, enter the order total for collection, and confirm the payout in Fluxkit.
The existing COD lifecycle already handles stock, dispatch, settlement and closure.

## Decision

- [D1](../plans/2026-12-02-manual-cod.md#d1-a-per-method-cod-mode-carrier-today-or-manual-new): `codEnabled` still opts a shipping method into COD.
  Its admin-only `codMode` defaults to `carrier`. `manual` requires a shipping provider and is not allowed for store pickup.
- [D2](../plans/2026-12-02-manual-cod.md#d2-the-order-remembers-its-cod-mode): Checkout snapshots the selected mode in `sales_order.cod_collection` under lock.
  Migration `0032_manual_cod` backfills existing COD orders as `carrier`. Non-COD orders hold `null`. Later method edits do not affect the order.
- [D3](../plans/2026-12-02-manual-cod.md#d3-checkout-eligibility-for-a-manual-method): Manual collection needs neither a carrier COD capability nor a bank profile.
  It keeps the shop switch, method and stock checks and the positive order total within the shop cap.
- [D4](../plans/2026-12-02-manual-cod.md#d4-the-api-never-creates-a-waybill-for-a-manual-cod-order): The API create route refuses manual COD orders with
  `409 cod_manual_waybill` before calling the carrier. The Nova Post S1 gate for automated collection remains closed.
- [D5](../plans/2026-12-02-manual-cod.md#d5-staff-record-the-hand-made-waybill-number): Staff record the cabinet waybill number and re-enter the COD amount and currency.
  The admin route requires an open manual COD order before its deadline, no active shipment and an exact total match. It writes the created
  shipment, journal, stock expiry holds, audit record and `shipment.created` outbox event in one transaction.
- [D6](../plans/2026-12-02-manual-cod.md#d6-a-manual-shipment-afterwards): Dispatch, settlement and closure use the existing COD routes. Tracking
  is read-only. Staff print the label and cancel in the cabinet. Recording a cancellation in Fluxkit does not call the carrier. There is no
  open carrier claim to reconcile or confirm absent.
- [D7](../plans/2026-12-02-manual-cod.md#d7-shipment-schema-for-manual-rows): `shipment.origin` distinguishes `api` from `manual`. Manual shipments
  have a COD amount but no operation claim or provider reference. The five parcel members can be null on a manual shipment and remain
  required on an API shipment. The admin shipment contract exposes the origin and allows nulls for those members.

## Consequences

- The storefront and mail reuse the existing COD wording. The admin shipment view distinguishes operator confirmation from the carrier echo.
- Staff can forget to set COD in the cabinet or enter the wrong amount there. Fluxkit shows the order total, requires re-entry when
  recording the waybill, and checks the payout against the total, but it cannot verify what staff typed into the cabinet. The owner
  accepts the residual risk of a parcel sent without collection or with the wrong amount.
- Tracking may not find a waybill made under a different cabinet or account. Staff can still check it in the cabinet and settle the order.
- Manual COD requires the method's provider to be enabled at discovery and placement, but still needs no COD capability or payout profile.
- Settlement or evidenced closure stops tracking the pinned manual waybill without changing its carrier status. It no longer blocks
  erasure or retention. Open manual shipments do not depend on the API sender profile or block activation of replacement credentials.
- The order list tags every manual COD order. The attention section lists awaiting manual orders without an active shipment, oldest
  deadline first. The detail screen stops offering waybill recording when the deadline passes.
- Roll out the migration and API, then the admin, before enabling manual COD. Migration rollback refuses while a manual method, order or
  shipment exists. Existing API-created shipments and carrier-mode eligibility keep their rules.
- Stop the old API before applying migration `0032_manual_cod`, as [ADR 0063](0063-cash-on-delivery-core.md) already requires for COD.
  No old writer may insert a COD order after the migration. With `PAYMENT_COD_ENABLED=false` (the default and the test server's current
  setting), old binaries place no COD orders.
