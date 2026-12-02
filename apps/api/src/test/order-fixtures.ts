import { randomBytes, randomUUID } from "node:crypto";
import { formatOrderNumber } from "@fluxkit/core";
import type pg from "pg";

/** TEST ONLY. Shared by the order specs. */

/**
 * Writes a minimal `sales_order` with one `order_item` for a variant straight into the tables (no checkout), so a
 * catalog spec can prove that a sold variant is not deletable. The order is `paid` and the line is digital (no
 * reservation), which is exactly the case the stock-history rule does not see (ADR 0020).
 */
export async function insertSoldLine(
  pool: pg.Pool,
  target: { productId: string; variantId: string },
): Promise<{ orderId: string; itemId: string }> {
  const order = await pool.query<{ id: string }>(
    `insert into sales_order (number, status, email, phone, first_name, last_name, locale, currency,
                              subtotal_amount, shipping_total, discount_total, tax_total, total_amount,
                              idempotency_key, request_fingerprint, placed_at, expires_at, paid_at)
     values ($1, 'paid', 'sold-line@example.test', '380501234567', 'Test', 'Buyer', 'uk', 'UAH',
             1000, 0, 0, 0, 1000, $2, $3, now() - interval '1 hour', now() + interval '1 hour', now())
     returning id`,
    [formatOrderNumber(randomBytes(5)), randomUUID(), randomBytes(32).toString("hex")],
  );
  const orderId = order.rows[0]?.id;
  if (orderId === undefined) {
    throw new Error("Test setup bug: the order was not inserted");
  }
  const item = await pool.query<{ id: string }>(
    `insert into order_item (order_id, position, product_id, variant_id, sku, product_title, option_values,
                             unit_amount, quantity, line_total, currency, requires_shipping)
     values ($1, 0, $2, $3, $4, '{"uk":"Товар"}'::jsonb, '[]'::jsonb, 1000, 1, 1000, 'UAH', false)
     returning id`,
    [orderId, target.productId, target.variantId, `SOLD-${randomUUID().slice(0, 8).toUpperCase()}`],
  );
  const itemId = item.rows[0]?.id;
  if (itemId === undefined) {
    throw new Error("Test setup bug: the order item was not inserted");
  }
  return { orderId, itemId };
}

/**
 * Deletes the payment attempts of orders, their refunds and their outbox rows (test cleanup): a payment RESTRICTs its
 * order and a refund its payment; the journal goes with the payment by cascade.
 */
export async function deletePaymentsOfOrders(
  pool: pg.Pool,
  orderIds: readonly string[],
): Promise<void> {
  const refunds = await pool.query<{ id: string }>(
    "delete from payment_refund where payment_id in (select id from payment where order_id = any($1::uuid[])) returning id",
    [orderIds],
  );
  const payments = await pool.query<{ id: string }>(
    "delete from payment where order_id = any($1::uuid[]) returning id",
    [orderIds],
  );
  await pool.query("delete from domain_event where aggregate_id = any($1::uuid[])", [
    [...refunds.rows, ...payments.rows].map((row) => row.id),
  ]);
}

/**
 * Prepares the cash-on-delivery rows of orders for the test cleanup (ADR 0063) and returns the ids of the orders that can
 * now be deleted, in input order.
 *
 * - Attention items RESTRICT the order and the shipment: deleted.
 * - An order with a payout line (a settled COD order) stays for good: migration 0029 refuses UPDATE, DELETE and TRUNCATE
 *   of `cod_payout`, also for tests, and the line RESTRICTs the order and its pinned shipment. Like an order with a
 *   discount snapshot (`cleanupOrders` in `discount-checkout.ts`) it is left as inert history (`fulfilled`, nothing
 *   active): its reservation links go, so the catalog can be deleted, and its shipments are ended (`delivered`) and no
 *   longer polled.
 * - Any other COD order loses its pin (`cod_shipment_id` RESTRICTs the shipment). A dispatched or closed one can not lose
 *   it in that state (CHECKs), so it is moved to `expired` first: a status only this cleanup gives it, right before the
 *   order is deleted.
 */
export async function releaseCodRowsOfOrders(
  pool: pg.Pool,
  orderIds: readonly string[],
): Promise<string[]> {
  await pool.query("delete from cod_attention where order_id = any($1::uuid[])", [orderIds]);
  const settled = await pool.query<{ order_id: string }>(
    "select order_id from cod_payout where order_id = any($1::uuid[])",
    [orderIds],
  );
  const kept = new Set(settled.rows.map((row) => row.order_id));
  await pool.query(
    `delete from order_item_reservation
      where order_item_id in (select id from order_item where order_id = any($1::uuid[]))`,
    [[...kept]],
  );
  // A settled order's parcel was delivered: its waybill ends as `delivered`, as the carrier would report. Left open, it
  // would block every later save of the carrier's sender profile (`shipping_profile_work_open`) for the rest of the run.
  await pool.query(
    `update shipment
        set status = 'delivered', delivered_at = coalesce(delivered_at, now()), next_track_at = null, updated_at = now()
      where order_id = any($1::uuid[]) and status not in ('delivered', 'returned', 'cancelled', 'failed')`,
    [[...kept]],
  );
  await pool.query("update shipment set next_track_at = null where order_id = any($1::uuid[])", [
    [...kept],
  ]);
  const deletable = orderIds.filter((id) => !kept.has(id));
  await pool.query(
    `update sales_order
        set status = 'expired', expired_at = coalesce(expired_at, now()), cod_shipment_id = null,
            cod_closure_disposition = null, cod_closure_evidence = null
      where id = any($1::uuid[]) and (cod_shipment_id is not null or cod_closure_disposition is not null)`,
    [deletable],
  );
  return deletable;
}

/** Deletes orders and everything below them (test cleanup; the application never deletes orders). Settled COD orders stay. */
export async function deleteOrders(pool: pg.Pool, orderIds: readonly string[]): Promise<void> {
  await deletePaymentsOfOrders(pool, orderIds);
  const deletable = await releaseCodRowsOfOrders(pool, orderIds);
  await pool.query("delete from shipment where order_id = any($1::uuid[])", [deletable]);
  await pool.query("delete from sales_order where id = any($1::uuid[])", [deletable]);
}

/**
 * TEST ONLY. Remembers the orders a spec placed and removes them (and their outbox rows) at the end, before the catalog
 * is cleaned: the reservations of an order are RESTRICTed by its lines, so the order has to go first.
 */
export class PlacedOrders {
  private readonly numbers = new Set<string>();

  constructor(private readonly pool: pg.Pool) {}

  track(number: string): string {
    this.numbers.add(number);
    return number;
  }

  async cleanup(): Promise<void> {
    const numbers = [...this.numbers];
    const orders = await this.pool.query<{ id: string }>(
      "select id from sales_order where number = any($1::text[])",
      [numbers],
    );
    const ids = orders.rows.map((row) => row.id);
    await this.pool.query("delete from domain_event where aggregate_id = any($1::uuid[])", [ids]);
    await this.pool.query(
      "delete from domain_event where aggregate_id in (select id from shipment where order_id = any($1::uuid[]))",
      [ids],
    );
    await deletePaymentsOfOrders(this.pool, ids);
    // Settled COD orders stay (their payout line can never be deleted); every other order goes.
    const deletable = await releaseCodRowsOfOrders(this.pool, ids);
    // A shipment RESTRICTs its order (and its journal goes with it by cascade).
    await this.pool.query("delete from shipment where order_id = any($1::uuid[])", [deletable]);
    await this.pool.query("delete from sales_order where id = any($1::uuid[])", [deletable]);
    this.numbers.clear();
  }
}
