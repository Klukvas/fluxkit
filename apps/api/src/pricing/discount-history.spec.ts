import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireTestDatabaseUrl } from "../test/env.js";
import { ensureMigrated } from "../test/migrate.js";
import {
  insertDiscountAdjustmentRow,
  insertOrderDiscountRow,
  insertOrderRow,
} from "../test/order-discount-rows.js";
import { inRolledBackConnection } from "../test/rolled-back-db.js";
import { checkHistoryPeriod, discountReportOf, discountUsesOf } from "./discount-history.reader.js";

const SOURCE = "fixture";
const FROM = new Date("2031-03-01T00:00:00.000Z");
const TO = new Date("2031-04-01T00:00:00.000Z");
const PAID_AT = new Date("2031-03-10T00:00:00.000Z");
const DAY = 86_400_000;

type Queryable = Pick<pg.PoolClient, "query">;

interface SnapshotInput {
  readonly definitionId: string;
  readonly createdAt: Date;
  readonly status?: string;
  readonly paidAt?: Date | null;
  readonly currency?: string;
  readonly merchandise?: number;
  readonly shipping?: number;
  readonly customerId?: string | null;
  /** A fixed order number; a time-based one by default. */
  readonly orderNumber?: string;
}

/** One order with one snapshot of `definitionId`; savings `merchandise` (percentage) or `shipping` (free shipping). */
async function snapshot(db: Queryable, input: SnapshotInput): Promise<string> {
  const shipping = input.shipping ?? 0;
  const merchandise = shipping > 0 ? 0 : (input.merchandise ?? 100);
  const savings = merchandise + shipping;
  const currency = input.currency ?? "UAH";
  const orderId = await insertOrderRow(db, {
    ...(input.orderNumber === undefined ? {} : { number: input.orderNumber }),
    status: input.status ?? "awaiting_payment",
    paid_at: input.paidAt ?? null,
    // Migration 0029 requires a fulfilment time on a fulfilled order (ADR 0063 §2).
    fulfilled_at: input.status === "fulfilled" ? (input.paidAt ?? input.createdAt) : null,
    currency,
    subtotal_amount: 1_000_000,
    shipping_total: shipping,
    discount_total: -savings,
    total_amount: 1_000_000 - merchandise,
    placed_at: input.createdAt,
    expires_at: new Date(input.createdAt.getTime() + 3_600_000),
  });
  const adjustmentId = await insertDiscountAdjustmentRow(db, orderId, savings, { source: SOURCE });
  await insertOrderDiscountRow(db, orderId, adjustmentId, {
    source: SOURCE,
    source_id: input.definitionId,
    currency,
    created_at: input.createdAt,
    ...(shipping > 0
      ? {
          type: "free_shipping",
          basis_points: null,
          merchandise_amount: 0,
          shipping_amount: shipping,
        }
      : { merchandise_amount: merchandise }),
  });
  return orderId;
}

/** A succeeded payment of `amount` with our succeeded refund of `refunded` and the provider's final amount. */
async function paidWithRefund(
  db: Queryable,
  orderId: string,
  options: { amount: number; refunded: number; finalAmount: number | null },
): Promise<void> {
  const paymentId = randomUUID();
  await db.query(
    `insert into payment (id, order_id, provider_code, provider_payment_id, amount, currency, status, final_amount,
       refunded_amount, expires_at, created_by, idempotency_key)
     values ($1::uuid, $2::uuid, 'fake', $1::uuid::text, $3, 'UAH', 'succeeded', $4, $5, $6, 'guest', $7::uuid)`,
    [
      paymentId,
      orderId,
      options.amount,
      options.finalAmount,
      options.refunded,
      new Date(PAID_AT.getTime() + DAY),
      randomUUID(),
    ],
  );
  if (options.refunded > 0) {
    await db.query(
      `insert into payment_refund (payment_id, amount, currency, payment_amount, status, reason)
       values ($1, $2, 'UAH', $3, 'succeeded', 'admin')`,
      [paymentId, options.refunded, options.amount],
    );
  }
}

describe("discount history reader (real Postgres, rolled back; discounts plan 9)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });

  beforeAll(async () => {
    await ensureMigrated();
  });
  afterAll(async () => {
    await pool.end();
  });

  describe("report", () => {
    it("classifies placements as held, released and paid in [from, to), by definition and currency, as exact strings", async () => {
      const report = await inRolledBackConnection(
        pool,
        async (client, db) => {
          const a = randomUUID();
          const b = randomUUID();
          const minus1ms = new Date(FROM.getTime() - 1);
          await snapshot(client, { definitionId: a, createdAt: FROM, merchandise: 100 });
          await snapshot(client, {
            definitionId: a,
            createdAt: FROM,
            status: "cancelled",
            merchandise: 200,
          });
          await snapshot(client, {
            definitionId: a,
            createdAt: FROM,
            status: "expired",
            merchandise: 300,
          });
          const paid = await snapshot(client, {
            definitionId: a,
            createdAt: new Date(FROM.getTime() + DAY),
            status: "paid",
            paidAt: PAID_AT,
            merchandise: 400,
          });
          // Paid, then cancelled (and refunded): keeps its use and its granted savings.
          await snapshot(client, {
            definitionId: a,
            createdAt: new Date(TO.getTime() - 1),
            status: "cancelled",
            paidAt: PAID_AT,
            merchandise: 500,
          });
          // Outside the half-open period.
          await snapshot(client, { definitionId: a, createdAt: TO, merchandise: 999 });
          await snapshot(client, { definitionId: a, createdAt: minus1ms, merchandise: 998 });
          await snapshot(client, {
            definitionId: a,
            createdAt: FROM,
            currency: "EUR",
            shipping: 70,
          });
          await snapshot(client, {
            definitionId: b,
            createdAt: FROM,
            status: "fulfilled",
            paidAt: PAID_AT,
            merchandise: 1000,
          });
          await paidWithRefund(client, paid, {
            amount: 999_600,
            refunded: 100,
            finalAmount: 999_450,
          });
          const result = await discountReportOf(db, {
            source: SOURCE,
            period: { from: FROM, to: TO },
          });
          return { result, a, b };
        },
        "repeatable read",
      );
      const { result, a, b } = report;
      const mine = (id: string) => result.rows.filter((row) => row.definitionId === id);
      expect(mine(a)).toEqual([
        {
          definitionId: a,
          currency: "EUR",
          placements: "1",
          uses: "1",
          held: "1",
          released: "0",
          paid: "0",
          grantedSavings: "70",
          paidSavings: "0",
        },
        {
          definitionId: a,
          currency: "UAH",
          placements: "5",
          uses: "3",
          held: "1",
          released: "2",
          paid: "2",
          grantedSavings: "1000",
          paidSavings: "900",
        },
      ]);
      expect(mine(b)).toEqual([
        {
          definitionId: b,
          currency: "UAH",
          placements: "1",
          uses: "1",
          held: "0",
          released: "0",
          paid: "1",
          grantedSavings: "1000",
          paidSavings: "1000",
        },
      ]);
      // Refunds are separate and unattributed: they never lower the granted or paid savings above.
      // external = amount - final amount - our active refunds = 999 600 - 999 450 - 100.
      expect(result.refunds.filter((row) => row.definitionId === a)).toEqual([
        { definitionId: a, currency: "UAH", refunded: "100", external: "50" },
      ]);
      expect(result.refunds.filter((row) => row.definitionId === b)).toEqual([]);
      expect(result.from).toBe(FROM.toISOString());
      expect(result.to).toBe(TO.toISOString());
      expect(result.asOf).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    });

    // Own timeout: the CHECK of at most 10^12 per row sets the size (9 008 rows is the least past MAX_SAFE_INTEGER), and
    // about 27 000 inserted rows took 1 to 7 s on CI with four API test workers, once over the default 20 s.
    it("sums above Number.MAX_SAFE_INTEGER exactly (9 100 snapshots of 10^12 and one of 1: an odd sum no double can hold)", async () => {
      const result = await inRolledBackConnection(
        pool,
        async (client, db) => {
          const definitionId = randomUUID();
          // One statement per table: orders, their discount adjustments, the snapshots (bypasses nothing: every CHECK runs).
          // Order numbers come from the series, not from random(): 9 100 random 8-hex numbers collide in about 1 % of runs
          // (4 of 300 local trials). The extra order below takes the next number, so it cannot hit the batch either.
          await client.query(
            `insert into sales_order (id, number, status, locale, currency, subtotal_amount, shipping_total, discount_total,
               tax_total, total_amount, contact_erased_at, idempotency_key, request_fingerprint, placed_at, expires_at, paid_at)
             select gen_random_uuid(), substr(h, 1, 4) || '-' || substr(h, 5, 4), 'paid', 'uk', 'UAH',
                    1000000000000, 0, -1000000000000, 0, 0, now(), gen_random_uuid(), repeat('a', 64), $1, $2, $1
               from (select upper(lpad(to_hex(g), 8, '0')) as h from generate_series(1, 9100) as g) as numbers`,
            [FROM, new Date(FROM.getTime() + 3_600_000)],
          );
          await client.query(
            `insert into order_adjustment (order_id, kind, code, label, amount, included_in_price, source)
             select id, 'discount', 'BIG', '{"uk":"Код","en":"Code"}', -1000000000000, false, $1
               from sales_order where placed_at = $2 and discount_total = -1000000000000`,
            [SOURCE, FROM],
          );
          await client.query(
            `insert into order_discount (order_id, adjustment_id, source, source_id, revision, code, type, currency,
               basis_points, merchandise_amount, shipping_amount, created_at)
             select order_id, id, $1, $2::uuid, 1, 'BIG', 'percentage', 'UAH', 10000, 1000000000000, 0, $3
               from order_adjustment where code = 'BIG' and source = $1`,
            [SOURCE, definitionId, FROM],
          );
          await snapshot(client, {
            definitionId,
            createdAt: FROM,
            status: "paid",
            paidAt: PAID_AT,
            merchandise: 1,
            orderNumber: "0000-238D",
          });
          const report = await discountReportOf(db, {
            source: SOURCE,
            period: { from: FROM, to: TO },
          });
          return report.rows.find((row) => row.definitionId === definitionId);
        },
        "repeatable read",
      );
      const expected = (9100n * 1_000_000_000_000n + 1n).toString();
      expect(expected).toBe("9100000000000001");
      expect(BigInt(expected) > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
      // A JS number would round it: the string is the only exact answer.
      expect(String(Number(expected))).not.toBe(expected);
      expect(result).toMatchObject({
        placements: "9101",
        uses: "9101",
        paid: "9101",
        grantedSavings: expected,
        paidSavings: expected,
      });
    }, 60_000);

    it("refuses an invalid or too long period before any statement", () => {
      const at = (iso: string) => new Date(iso);
      for (const period of [
        { from: TO, to: FROM },
        { from: FROM, to: FROM },
        { from: at("invalid"), to: TO },
        { from: at("2031-01-01T00:00:00Z"), to: at("2032-01-02T00:00:00.001Z") },
      ]) {
        expect(() => checkHistoryPeriod(period), JSON.stringify(period)).toThrow(RangeError);
      }
      // Exactly 366 days is allowed (a leap year).
      expect(() =>
        checkHistoryPeriod({ from: at("2032-01-01T00:00:00Z"), to: at("2033-01-01T00:00:00Z") }),
      ).not.toThrow();
    });
  });

  describe("uses", () => {
    it("lists one definition's orders newest first with state and savings only, paged, in the period", async () => {
      const { page, second, inPeriod, orders } = await inRolledBackConnection(
        pool,
        async (client, db) => {
          const definitionId = randomUUID();
          const held = await snapshot(client, { definitionId, createdAt: FROM, merchandise: 100 });
          const released = await snapshot(client, {
            definitionId,
            createdAt: new Date(FROM.getTime() + DAY),
            status: "expired",
            merchandise: 200,
          });
          const paid = await snapshot(client, {
            definitionId,
            createdAt: new Date(FROM.getTime() + 2 * DAY),
            status: "paid",
            paidAt: PAID_AT,
            currency: "EUR",
            shipping: 70,
          });
          await snapshot(client, { definitionId: randomUUID(), createdAt: FROM });
          const query = {
            source: SOURCE,
            definitionId: definitionId.toUpperCase(),
            limit: 2,
            offset: 0,
          };
          return {
            page: await discountUsesOf(db, query),
            second: await discountUsesOf(db, { ...query, offset: 2 }),
            inPeriod: await discountUsesOf(db, {
              ...query,
              period: { from: FROM, to: new Date(FROM.getTime() + DAY) },
            }),
            orders: { held, released, paid },
          };
        },
      );
      expect(page.total).toBe(3);
      expect(page.items.map((item) => [item.orderId, item.state, item.savings])).toEqual([
        [orders.paid, "paid", 70],
        [orders.released, "released", 200],
      ]);
      expect(page.items[0]).toEqual({
        orderId: orders.paid,
        orderNumber: expect.stringMatching(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/) as unknown,
        placedAt: new Date(FROM.getTime() + 2 * DAY).toISOString(),
        orderStatus: "paid",
        state: "paid",
        revision: 1,
        currency: "EUR",
        merchandiseSavings: 0,
        shippingSavings: 70,
        savings: 70,
      });
      expect(second.items.map((item) => item.orderId)).toEqual([orders.held]);
      expect(inPeriod).toMatchObject({
        total: 1,
        items: [{ orderId: orders.held, state: "held" }],
      });
    });

    it("refuses malformed queries before any statement", async () => {
      const definitionId = randomUUID();
      const db = {} as never;
      for (const query of [
        { source: "Bad-Source", definitionId, limit: 10, offset: 0 },
        { source: SOURCE, definitionId: "not-a-uuid", limit: 10, offset: 0 },
        { source: SOURCE, definitionId, limit: 0, offset: 0 },
        { source: SOURCE, definitionId, limit: 101, offset: 0 },
        { source: SOURCE, definitionId, limit: 10, offset: 10_001 },
        { source: SOURCE, definitionId, limit: 10, offset: 0, period: { from: TO, to: FROM } },
      ]) {
        await expect(discountUsesOf(db, query), JSON.stringify(query)).rejects.toThrow(RangeError);
      }
    });
  });
});
