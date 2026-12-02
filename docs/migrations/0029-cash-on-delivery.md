# Migration 0029: cash on delivery (schema)

ADR 0063 §10, PR3a step 2. Schema only: no route, job or config reads the new columns yet, and no shop can sell with COD after this step.

**Changed in place on the unmerged branch** (step 2 and step 3 reviews), with the same journal `when`. The migrator applies a migration by its
journal time and never compares file contents, so a local or `_test` database that applied an earlier 0029 keeps the old objects. Recreate such a
database (or run the old down script, then migrate again) before running the specs or the API against it. No released database has 0029.

## What it adds

- Order status `fulfilled_unpaid` in the `sales_order` and `order_status_change` status CHECKs.
- `sales_order.cod_shipment_id`, `cod_closure_disposition` (`returned`/`lost`), `cod_closure_evidence`; `shipping_method.cod_enabled`;
  `reservation.expiry_held`; the shipment operation claim and COD amount columns; `shipment_status_change.reason`; tables `cod_payout` and `cod_attention`.
- Status/timestamp CHECKs on `sales_order`: `paid` and `fulfilled` need `paid_at`; `fulfilled` and `fulfilled_unpaid` need `fulfilled_at`;
  `fulfilled_unpaid` needs `cod_shipment_id` and has no `paid_at` (`sales_order_fulfilled_unpaid_paid_at_check`); a COD order is never `paid`
  (`sales_order_cod_paid_status_check`); a closure disposition only on a cancelled, dispatched, unpaid COD order.
- Triggers (hand-written, ADR 0063 §4 and Refinements):
  - `cod_payout_requires_cod_order` (BEFORE INSERT on `cod_payout`): the order pays by `cod`, `gross_amount` = the order's `total_amount`,
    `currency` = the order's currency, `shipment_id` = the order's `cod_shipment_id`; otherwise SQLSTATE 23514 with a message naming the rule.
  - `cod_payout_immutable` (BEFORE UPDATE OR DELETE): a payout line is never updated or deleted (23001), like `order_discount` in 0028. The
    one change allowed is the foreign key's own SET NULL of `created_by` when that admin user is deleted (as the 0004/0006 journals allow
    for `actor_admin_id`). `cod_payout_no_truncate` refuses TRUNCATE (0011's guard). A settled COD order and its shipment therefore stay
    for good; test fixtures leave them as inert history.
  - `sales_order_cod_payout_pinned` (BEFORE UPDATE OF `payment_method`, `cod_shipment_id` on `sales_order`): neither changes while the order
    has a payout line (23001).
- `cod_attention_open_key`: at most one open item per order, code, payout reference, shipment and amount (the same reference with another
  amount is a new item). Codes: `partial_payout`, `payout_after_closure` (payout items), `cod_amount_unconfirmed`,
  `waybill_cancelled_after_dispatch`, `stale_carrier_answer`, `waybill_returned_before_dispatch` (carrier items, with a shipment).
- `shipment_order_id_active_key` (0006) is dropped and recreated: a COD shipment in `returned` no longer counts as the order's active shipment
  (`... AND NOT (status = 'returned' AND cod_amount IS NOT NULL)`), so an undispatched COD order whose parcel came back may get a new label.
  Non-COD shipments keep the 0006 rule; the down script restores the 0006 definition.

## Before you apply it: the pre-check

The up migration first counts `sales_order` rows that would break the new CHECKs over existing columns (the paid_at and fulfilled_at
invariants, and a `cod` order in status `paid`: `payment_method` exists since 0026) and stops with
`Migration 0029 refused: N sales_order row(s) break the status/timestamp invariants ...`. It never repairs data; nothing of 0029 is applied.
The other new CHECKs read only new columns or the new status, which no legacy row has. Code that ran before this migration always sets these
times and never stores `cod`, so a refusal means rows written by hand or by a fork.

Remedy, per refused row:

1. Find them: `select id, number, status, paid_at, fulfilled_at from sales_order where (status in ('paid', 'fulfilled') and paid_at is null) or (status = 'fulfilled' and fulfilled_at is null);`
2. Take the missing time from the status journal: `select to_status, created_at from order_status_change where order_id = '<id>' order by created_at;`
   (`paid_at` = the change to `paid`, `fulfilled_at` = the change to `fulfilled`). With no journal row, use the payment record or your accounting, never "now" without a reason.
3. Set it by hand (`update sales_order set paid_at = '<time>' where id = '<id>';`), keep a note of what you changed, and rerun the migration.
4. A `cod` order in status `paid` (`select id, number from sales_order where payment_method = 'cod' and status = 'paid';`): COD money is
   recorded only on a dispatched order. From your records, either the goods went out and the money arrived (set `status = 'fulfilled'` and
   `fulfilled_at` from the journal or the delivery record), or the order was paid another way (set `payment_method` to that method's code).

## Large shops: add the CHECKs `NOT VALID`, validate later

Every `ALTER TABLE ... ADD CONSTRAINT ... CHECK` (and the `sales_order_cod_shipment_id_fkey` foreign key) validates the existing rows while
holding the table's lock: ACCESS EXCLUSIVE for a CHECK, so reads and writes of `sales_order` (and `order_status_change`, `shipment`,
`reservation`, `shipping_method`) wait for the scan. The migrator applies pending migrations in one transaction, so every lock is held until
0029 commits. On a small table this is milliseconds; time `select count(*) from sales_order;` and `... from order_status_change;` first.

When that pause is too long:

1. Before 0029 is applied to that database, append ` NOT VALID` to those `ADD CONSTRAINT` statements in the deployed copy of
   `0029_cash_on_delivery.sql` (the migrator applies a migration by its journal time and does not compare file hashes). New and updated
   rows are checked at once; only the existing rows are not scanned. Adding the constraint still takes the lock, but only briefly.
   Keep the pre-check: it is a plain read and still refuses legacy rows with a count.
2. Deploy. Then validate each constraint outside peak hours, one per statement:
   `alter table sales_order validate constraint sales_order_paid_at_check;` (likewise every other added CHECK, the two `order_status_change`
   status CHECKs and `sales_order_cod_shipment_id_fkey`). `VALIDATE CONSTRAINT` takes SHARE UPDATE EXCLUSIVE: reads and writes continue.
3. Check none is left: `select conrelid::regclass, conname from pg_constraint where not convalidated;` returns no 0029 constraint.
   A failing validation names the constraint; repair that row as above and validate again.

## Rollback

`apps/api/drizzle/0029_cash_on_delivery.down.sql` refuses while any COD state exists (a `fulfilled_unpaid` order or journal row, a payout line,
an attention item, a pinned shipment, a stored closure disposition or evidence, a held reservation, an open operation claim, a shipment COD amount,
a shipment journal reason, a COD-enabled method). Otherwise it drops everything 0029 added, restores the 0004 status CHECKs and deletes only its
own journal row.
