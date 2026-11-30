# Migration 0029: cash on delivery (schema)

ADR 0063 §10, PR3a step 2. Schema only: no route, job or config reads the new columns yet, and no shop can sell with COD after this step.

## What it adds

- Order status `fulfilled_unpaid` in the `sales_order` and `order_status_change` status CHECKs.
- `sales_order.cod_shipment_id`, `cod_closure_disposition` (`returned`/`lost`), `cod_closure_evidence`; `shipping_method.cod_enabled`;
  `reservation.expiry_held`; the shipment operation claim and COD amount columns; `shipment_status_change.reason`; tables `cod_payout` and `cod_attention`.
- Status/timestamp CHECKs on `sales_order`: `paid` and `fulfilled` need `paid_at`; `fulfilled` and `fulfilled_unpaid` need `fulfilled_at`;
  `fulfilled_unpaid` needs `cod_shipment_id`; a closure disposition only on a cancelled, dispatched, unpaid COD order.

## Before you apply it: the pre-check

The up migration first counts `sales_order` rows that would break the new CHECKs and stops with
`Migration 0029 refused: N sales_order row(s) break the status/timestamp invariants ...`. It never repairs data; nothing of 0029 is applied.
Code that ran before this migration always sets these times, so a refusal means rows written by hand or by a fork.

Remedy, per refused row:

1. Find them: `select id, number, status, paid_at, fulfilled_at from sales_order where (status in ('paid', 'fulfilled') and paid_at is null) or (status = 'fulfilled' and fulfilled_at is null);`
2. Take the missing time from the status journal: `select to_status, created_at from order_status_change where order_id = '<id>' order by created_at;`
   (`paid_at` = the change to `paid`, `fulfilled_at` = the change to `fulfilled`). With no journal row, use the payment record or your accounting, never "now" without a reason.
3. Set it by hand (`update sales_order set paid_at = '<time>' where id = '<id>';`), keep a note of what you changed, and rerun the migration.

## Rollback

`apps/api/drizzle/0029_cash_on_delivery.down.sql` refuses while any COD state exists (a `fulfilled_unpaid` order or journal row, a payout line,
an attention item, a pinned shipment, a stored closure disposition or evidence, a held reservation, an open operation claim, a shipment COD amount,
a shipment journal reason, a COD-enabled method). Otherwise it drops everything 0029 added, restores the 0004 status CHECKs and deletes only its
own journal row.
