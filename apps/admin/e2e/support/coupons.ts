// Helpers of the coupons' admin scenarios (`tests/coupons.e2e.ts`, feature `coupons`, discounts plan 13 PR 5). Deleted with the
// feature (packages/features/coupons/README.md, removal steps).
//
// - `placeOrderWithCode`: a guest order with a promo code through the store API, echoing the consent as the storefront does
//   (discounts plan 6.3): the cart's total and signed discount total.
// - `seedReportOrders`: discounted order history written straight into the e2e database, for the one scenario a browser
//   cannot reach: a report whose savings sum passes 2^53. Each order's saving is capped at 10^12 minor units (core
//   `MAX_AMOUNT`), so the sum needs 9 101 orders; placing them through checkout would take hours. The rows follow core's
//   row checks (the order's totals, the one discount adjustment, the snapshot with its composite key); no test-only route
//   exists in the API. `pg` is the API's own dependency, resolved from `apps/api` (as `payments-db.ts` does).
import { randomInt, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { APIRequestContext } from "@playwright/test";
import { CSRF, json, type Money } from "./api.ts";
import { requireE2eDatabaseUrl } from "./env.ts";

interface Client {
  connect(): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<void>;
}

const apiRoot = resolve(import.meta.dirname, "../../../api");
const { Client } = createRequire(resolve(apiRoot, "package.json"))("pg") as {
  Client: new (options: { connectionString: string }) => Client;
};

/** A guest order for one demo screwdriver with `code` applied; answers its number and total. */
export async function placeOrderWithCode(
  context: APIRequestContext,
  email: string,
  code: string,
): Promise<{ number: string; total: Money }> {
  const product = await json<{ variants: { id: string; sku: string }[] }>(
    await context.get("/store/products/demo-screwdriver"),
    200,
  );
  const variant = product.variants.find((entry) => entry.sku === "DEMO-SCREWDRIVER");
  if (variant === undefined) throw new Error("The seed has no DEMO-SCREWDRIVER variant.");
  await json(
    await context.post("/store/cart/items", {
      headers: CSRF,
      data: { variantId: variant.id, quantity: 1 },
    }),
    [200, 201],
  );
  await json(await context.put("/store/cart/coupon", { headers: CSRF, data: { code } }), 200);
  const cart = await json<{ total: Money; discountTotal: Money }>(
    await context.get("/store/cart"),
    200,
  );
  const placed = await json<{ order: { number: string; total: Money } }>(
    await context.post("/store/checkout", {
      headers: { ...CSRF, "Idempotency-Key": randomUUID() },
      data: {
        email,
        phone: "+380501234567",
        firstName: "Api",
        lastName: "Shopper",
        shippingAddress: { countryCode: "UA", city: "Kyiv", line1: "1 Example Street" },
        expectedTotal: cart.total,
        expectedDiscountTotal: cart.discountTotal,
        discountCode: code,
      },
    }),
    201,
  );
  return placed.order;
}

/** The largest saving of one order (core `MAX_AMOUNT`, minor units). */
export const MAX_SAVING = 1_000_000_000_000;

/**
 * `count` paid UAH orders of `couponId` (a fixed code) each saving `MAX_SAVING`, plus one paid order saving 1 minor unit with a
 * succeeded payment of which 500 minor units were refunded: granted and paid savings `count` * 10^12 + 1, as exact strings.
 */
export async function seedReportOrders(
  couponId: string,
  code: string,
  count: number,
): Promise<void> {
  const client = new Client({ connectionString: requireE2eDatabaseUrl() });
  await client.connect();
  try {
    await client.query("begin");
    // Order numbers `Z???-????`: a random first block per call (a retry in the same database gets other numbers) and the
    // index in the second, in the order alphabet.
    await client.query(
      `with numbered as (
         select i, gen_random_uuid() as order_id, gen_random_uuid() as adjustment_id,
                case when i = $3 then 1::bigint else $4::bigint end as saving
           from generate_series(0, $3) as i
       ),
       orders as (
         insert into sales_order (
           id, number, status, locale, currency, email, phone, first_name, last_name,
           subtotal_amount, shipping_total, discount_total, tax_total, total_amount,
           idempotency_key, request_fingerprint, expires_at, paid_at
         )
         select n.order_id,
                'Z' || (select string_agg(substr('0123456789ABCDEFGHJKMNPQRSTVWXYZ',
                                  (($5::int / (32 ^ p)::int) % 32) + 1, 1), '' order by p desc)
                          from generate_series(0, 2) as p)
                || '-' || (select string_agg(substr('0123456789ABCDEFGHJKMNPQRSTVWXYZ',
                                  ((n.i / (32 ^ p)::int) % 32) + 1, 1), '' order by p desc)
                             from generate_series(0, 3) as p),
                'paid', 'uk', 'UAH', 'e2e-report@example.com', '+380501234567', 'Report', 'Seed',
                case when n.i = $3 then 10000 else $4::bigint end, 0, -n.saving, 0,
                case when n.i = $3 then 10000 - 1 else 0 end,
                gen_random_uuid(), md5(n.i::text) || md5('fp' || n.i::text), now() + interval '1 hour', now()
           from numbered n
         returning id
       ),
       adjustments as (
         insert into order_adjustment (id, order_id, kind, code, label, amount, included_in_price, source)
         select n.adjustment_id, n.order_id, 'discount', $2, jsonb_build_object('en', $2::text), -n.saving, false, 'coupons'
           from numbered n
           join orders o on o.id = n.order_id
         returning id
       )
       insert into order_discount (
         order_id, adjustment_id, source, source_id, revision, code, type, currency,
         configured_amount, merchandise_amount, shipping_amount
       )
       select n.order_id, n.adjustment_id, 'coupons', $1::uuid, 1, $2, 'fixed', 'UAH',
              $4::bigint, n.saving, 0
         from numbered n
         join adjustments a on a.id = n.adjustment_id`,
      [couponId, code, count, MAX_SAVING, randomInt(32 ** 3)],
    );
    await client.query(
      `insert into payment (
         id, order_id, provider_code, provider_payment_id, amount, currency, status, provider_status,
         provider_modified_at, final_amount, refunded_amount, order_outcome, needs_attention, card_system, card_last4,
         created_by, idempotency_key, expires_at
       )
       select gen_random_uuid(), o.id, 'fake', 'report-' || o.number, 9999, 'UAH', 'succeeded', 'success',
              now(), 9999, 500, 'applied', false, 'visa', '4242', 'guest', gen_random_uuid(), now() + interval '1 hour'
         from order_discount od join sales_order o on o.id = od.order_id
        where od.source_id = $1::uuid and od.merchandise_amount = 1`,
      [couponId],
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    await client.end();
  }
}
