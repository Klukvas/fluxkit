import { randomUUID } from "node:crypto";
import type pg from "pg";
import { fixturePromo, type FixturePromoDefinition } from "./fixtures/features/promo/index.js";
import { deletePaymentsOfOrders } from "./order-fixtures.js";

/*
 * TEST ONLY. Shared by the discounted checkout specs (discounts plan 13, PR 2 stage A3): definitions of the fixture
 * adjuster `promo`, the shop's shipping methods of one test, the discount rows an order got, and the cleanup of
 * orders. An order with a discount snapshot can never be deleted (`order_discount` is immutable and RESTRICTs its
 * order), so it stays as inert history in the test database; its outbox rows and payments are removed.
 */

export const money = (amount: number) => ({ amount, currency: "UAH" as const });

export function definePromo(
  code: string,
  definition: Partial<FixturePromoDefinition> = {},
): FixturePromoDefinition {
  const full: FixturePromoDefinition = {
    definitionId: randomUUID(),
    revision: 1,
    benefit: { type: "percentage", basisPoints: 1000 },
    ...definition,
  };
  fixturePromo.define(code, full);
  return full;
}

/** The shop methods of one test: every other active method is switched off first and back on by `restore`. */
export class TestShippingMethods {
  private readonly created: string[] = [];
  private deactivated: string[] = [];

  constructor(private readonly pool: pg.Pool) {}

  async isolate(): Promise<void> {
    const result = await this.pool.query<{ id: string }>(
      "update shipping_method set is_active = false where is_active returning id",
    );
    this.deactivated = result.rows.map((row) => row.id);
  }

  /** A UAH method serving UA with `pricing` as stored; answers its code. */
  async add(pricing: unknown, kind = "address"): Promise<string> {
    const code = `dck_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    const result = await this.pool.query<{ id: string }>(
      `insert into shipping_method (code, title, kind, pricing, currency, country_codes, is_active)
       values ($1, '{"uk":"Доставка","en":"Delivery"}', $2, $3::jsonb, 'UAH', '{UA}', true) returning id`,
      [code, kind, JSON.stringify(pricing)],
    );
    this.created.push(result.rows[0]?.id ?? "");
    return code;
  }

  async setPricing(code: string, pricing: unknown): Promise<void> {
    await this.pool.query("update shipping_method set pricing = $2::jsonb where code = $1", [
      code,
      JSON.stringify(pricing),
    ]);
  }

  /** Orders keep their shipping snapshot; the method row of a snapshot is RESTRICTed, so such a method is only switched off. */
  async restore(): Promise<void> {
    for (const id of this.created) {
      await this.pool.query(
        `delete from shipping_method where id = $1
           and not exists (select 1 from order_shipping where method_id = $1)`,
        [id],
      );
      await this.pool.query("update shipping_method set is_active = false where id = $1", [id]);
    }
    this.created.length = 0;
    await this.pool.query(
      "update shipping_method set is_active = true where id = any($1::uuid[])",
      [this.deactivated],
    );
  }
}

export interface DiscountRowsOfOrder {
  readonly order: Record<string, unknown>;
  readonly items: { variant_id: string; line_total: string; discount_amount: string }[];
  readonly shipping: { amount: string; discount_amount: string } | undefined;
  readonly adjustments: Record<string, unknown>[];
  readonly snapshots: Record<string, unknown>[];
  readonly events: { type: string; payload: Record<string, unknown> }[];
}

/** Everything the placement wrote for one order, as plain rows. */
export async function discountRowsOf(pool: pg.Pool, orderId: string): Promise<DiscountRowsOfOrder> {
  const order = await pool.query(
    `select subtotal_amount, shipping_total, discount_total, tax_total, total_amount, placed_at, expires_at,
            customer_id, payment_method
       from sales_order where id = $1`,
    [orderId],
  );
  const items = await pool.query<DiscountRowsOfOrder["items"][number]>(
    "select variant_id, line_total, discount_amount from order_item where order_id = $1 order by position",
    [orderId],
  );
  const shipping = await pool.query<{ amount: string; discount_amount: string }>(
    "select amount, discount_amount from order_shipping where order_id = $1",
    [orderId],
  );
  const adjustments = await pool.query(
    `select kind, code, label, amount, included_in_price, source from order_adjustment
      where order_id = $1 order by kind`,
    [orderId],
  );
  const snapshots = await pool.query(
    `select id, adjustment_id, source, source_id, revision, code, type, currency, basis_points, configured_amount,
            merchandise_amount, shipping_amount, created_at
       from order_discount where order_id = $1`,
    [orderId],
  );
  const events = await pool.query<{ type: string; payload: Record<string, unknown> }>(
    "select type, payload from domain_event where aggregate_id = $1 order by type",
    [orderId],
  );
  return {
    order: order.rows[0] as Record<string, unknown>,
    items: items.rows,
    shipping: shipping.rows[0],
    adjustments: adjustments.rows as Record<string, unknown>[],
    snapshots: snapshots.rows as Record<string, unknown>[],
    events: events.rows,
  };
}

/** The ids of every order that holds a snapshot of the definition (committed uses and released ones). */
export async function snapshotOrdersOf(pool: pg.Pool, definitionId: string): Promise<string[]> {
  const result = await pool.query<{ order_id: string }>(
    "select order_id from order_discount where source_id = $1 order by created_at",
    [definitionId],
  );
  return result.rows.map((row) => row.order_id);
}

/**
 * Removes what a spec's orders left that other specs could see: outbox rows, queued mails and payments of every order, and
 * the orders themselves when they have no discount snapshot. Orders with a snapshot stay (they cannot be deleted), so one
 * still awaiting payment is settled to `cancelled` (directly, no event): left open, any later spec whose clock passes its
 * expiry would expire it in `expire-orders` and mail its shopper (the `send-emails` "runAll sends the due mail" flake).
 */
export async function cleanupOrders(pool: pg.Pool, orderIds: readonly string[]): Promise<void> {
  if (orderIds.length === 0) return;
  await pool.query("delete from domain_event where aggregate_id = any($1::uuid[])", [orderIds]);
  await pool.query("delete from email_message where order_id = any($1::uuid[])", [orderIds]);
  await deletePaymentsOfOrders(pool, orderIds);
  await pool.query(
    "delete from order_item_reservation where order_item_id in (select id from order_item where order_id = any($1::uuid[]))",
    [orderIds],
  );
  await pool.query(
    `delete from sales_order where id = any($1::uuid[])
        and not exists (select 1 from order_discount where order_discount.order_id = sales_order.id)`,
    [orderIds],
  );
  await pool.query(
    "update sales_order set status = 'cancelled' where id = any($1::uuid[]) and status = 'awaiting_payment'",
    [orderIds],
  );
}
