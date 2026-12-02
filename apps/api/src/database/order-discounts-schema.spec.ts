import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BASIS_POINTS_PER_UNIT, DISCOUNT_CODE_MAX_LENGTH, MAX_AMOUNT } from "@fluxkit/core";
import { requireTestDatabaseUrl } from "../test/env.js";
import { ensureMigrated } from "../test/migrate.js";
import {
  insertDiscountAdjustmentRow,
  insertDiscountedOrder,
  insertItemRow,
  insertOrderDiscountRow,
  insertOrderRow,
  insertShippingRow,
} from "../test/order-discount-rows.js";

const CHECK_VIOLATION = "23514";
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const NOT_NULL_VIOLATION = "23502";
const RESTRICT_VIOLATION = "23001";

describe("order discount schema of migration 0028 (real Postgres, rolled back per test)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  let client: pg.PoolClient;

  beforeAll(async () => {
    await ensureMigrated();
  });
  afterAll(async () => {
    await pool.end();
  });
  beforeEach(async () => {
    client = await pool.connect();
    await client.query("begin");
  });
  afterEach(async () => {
    await client.query("rollback");
    client.release();
  });

  /** Runs `work` in a savepoint and returns the Postgres error code it failed with (undefined when it passed). */
  async function codeOf(work: () => Promise<unknown>): Promise<string | undefined> {
    await client.query("savepoint attempt");
    try {
      await work();
      await client.query("release savepoint attempt");
      return undefined;
    } catch (error) {
      await client.query("rollback to savepoint attempt");
      return (error as { code?: string }).code ?? "no-code";
    }
  }

  async function orderWithAdjustment(
    amount = 100,
  ): Promise<{ orderId: string; adjustmentId: string }> {
    const orderId = await insertOrderRow(client, {
      discount_total: -amount,
      total_amount: 1000 - amount,
    });
    await insertItemRow(client, orderId);
    const adjustmentId = await insertDiscountAdjustmentRow(client, orderId, amount);
    return { orderId, adjustmentId };
  }

  describe("order_discount", () => {
    it("accepts each benefit type with its own parameters", async () => {
      const percentage = await orderWithAdjustment();
      await insertOrderDiscountRow(client, percentage.orderId, percentage.adjustmentId);
      const fixed = await orderWithAdjustment(250);
      await insertOrderDiscountRow(client, fixed.orderId, fixed.adjustmentId, {
        type: "fixed",
        basis_points: null,
        configured_amount: 300,
        merchandise_amount: 250,
      });
      const shipping = await orderWithAdjustment(80);
      await insertOrderDiscountRow(client, shipping.orderId, shipping.adjustmentId, {
        type: "free_shipping",
        basis_points: null,
        configured_amount: null,
        merchandise_amount: 0,
        shipping_amount: 80,
      });
      const rows = await client.query(
        "select type from order_discount where order_id = any($1::uuid[]) order by type",
        [[percentage.orderId, fixed.orderId, shipping.orderId]],
      );
      expect(rows.rows.map((row: { type: string }) => row.type)).toEqual([
        "fixed",
        "free_shipping",
        "percentage",
      ]);
    });

    it("rejects every invalid row with a CHECK violation", async () => {
      const cases: [string, Record<string, unknown>][] = [
        ["unknown type", { type: "bogo" }],
        ["percentage without basis points", { basis_points: null }],
        ["basis points 0", { basis_points: 0 }],
        ["basis points above 100 %", { basis_points: BASIS_POINTS_PER_UNIT + 1 }],
        ["percentage with a configured amount", { configured_amount: 100 }],
        ["percentage with shipping savings", { shipping_amount: 1 }],
        ["percentage without merchandise savings", { merchandise_amount: 0 }],
        ["fixed with basis points", { type: "fixed", configured_amount: 100 }],
        ["fixed without amount", { type: "fixed", basis_points: null }],
        ["fixed below its savings", { type: "fixed", basis_points: null, configured_amount: 99 }],
        [
          "fixed amount above the maximum",
          { type: "fixed", basis_points: null, configured_amount: MAX_AMOUNT + 1 },
        ],
        [
          "free shipping with merchandise savings",
          { type: "free_shipping", basis_points: null, shipping_amount: 5 },
        ],
        [
          "free shipping without shipping savings",
          { type: "free_shipping", basis_points: null, merchandise_amount: 0 },
        ],
        ["negative merchandise", { merchandise_amount: -1 }],
        ["merchandise above the maximum", { merchandise_amount: MAX_AMOUNT + 1 }],
        ["revision 0", { revision: 0 }],
        ["lower-case code", { code: "spring10" }],
        ["code with a space", { code: "SPRING 10" }],
        ["code too long", { code: "A".repeat(DISCOUNT_CODE_MAX_LENGTH + 1) }],
        ["empty code", { code: "" }],
        ["source with a dash", { source: "gift-cards" }],
        ["source too long", { source: `a${"b".repeat(64)}` }],
        ["currency in lower case", { currency: "uah" }],
      ];
      for (const [name, values] of cases) {
        const { orderId, adjustmentId } = await orderWithAdjustment();
        expect(
          await codeOf(() => insertOrderDiscountRow(client, orderId, adjustmentId, values)),
          name,
        ).toBe(CHECK_VIOLATION);
      }
      const longest = await orderWithAdjustment();
      expect(
        await codeOf(() =>
          insertOrderDiscountRow(client, longest.orderId, longest.adjustmentId, {
            code: "A".repeat(DISCOUNT_CODE_MAX_LENGTH),
          }),
        ),
      ).toBeUndefined();
    });

    it("requires every column but the benefit parameters", async () => {
      for (const column of [
        "source",
        "source_id",
        "revision",
        "code",
        "type",
        "currency",
        "merchandise_amount",
        "shipping_amount",
      ]) {
        const { orderId, adjustmentId } = await orderWithAdjustment();
        expect(
          await codeOf(() =>
            insertOrderDiscountRow(client, orderId, adjustmentId, { [column]: null }),
          ),
          column,
        ).toBe(NOT_NULL_VIOLATION);
      }
    });

    it("keeps one snapshot per order and one per adjustment, and the adjustment of the same order", async () => {
      const first = await orderWithAdjustment();
      await insertOrderDiscountRow(client, first.orderId, first.adjustmentId);
      const secondAdjustment = await insertDiscountAdjustmentRow(client, first.orderId, 100);
      expect(
        await codeOf(() => insertOrderDiscountRow(client, first.orderId, secondAdjustment)),
        "second snapshot of an order",
      ).toBe(UNIQUE_VIOLATION);
      const other = await orderWithAdjustment();
      expect(
        await codeOf(() => insertOrderDiscountRow(client, other.orderId, secondAdjustment)),
        "adjustment of another order",
      ).toBe(FOREIGN_KEY_VIOLATION);
      expect(
        await codeOf(() => insertOrderDiscountRow(client, randomUUID(), other.adjustmentId)),
        "missing order",
      ).toBe(FOREIGN_KEY_VIOLATION);
    });

    it("is immutable: UPDATE, DELETE and TRUNCATE are refused, and its order cannot be deleted", async () => {
      const { orderId, snapshotId } = await insertDiscountedOrder(client);
      for (const assignment of ["revision = 2", "code = 'OTHER'", "merchandise_amount = 50"]) {
        expect(
          await codeOf(() =>
            client.query(`update order_discount set ${assignment} where id = $1`, [snapshotId]),
          ),
          assignment,
        ).toBe(RESTRICT_VIOLATION);
      }
      expect(
        await codeOf(() => client.query("delete from order_discount where id = $1", [snapshotId])),
      ).toBe(RESTRICT_VIOLATION);
      expect(await codeOf(() => client.query("truncate order_discount"))).toBe(RESTRICT_VIOLATION);
      expect(
        await codeOf(() => client.query("delete from sales_order where id = $1", [orderId])),
      ).toBe(FOREIGN_KEY_VIOLATION);
      const left = await client.query("select count(*)::int as n from order_discount where id=$1", [
        snapshotId,
      ]);
      expect(left.rows).toEqual([{ n: 1 }]);
    });
  });

  describe("allocation columns", () => {
    it("default to zero and stay between zero and the gross line or shipping amount", async () => {
      const orderId = await insertOrderRow(client, { shipping_total: 100, total_amount: 1100 });
      const itemId = await insertItemRow(client, orderId);
      await insertShippingRow(client, orderId);
      const item = await client.query("select discount_amount from order_item where id=$1", [
        itemId,
      ]);
      expect(item.rows).toEqual([{ discount_amount: "0" }]);

      const itemCases: [number, string | undefined][] = [
        [1000, undefined],
        [1001, CHECK_VIOLATION],
        [-1, CHECK_VIOLATION],
      ];
      for (const [amount, expected] of itemCases) {
        const other = await insertOrderRow(client);
        expect(
          await codeOf(() => insertItemRow(client, other, { discount_amount: amount })),
          `item ${String(amount)}`,
        ).toBe(expected);
      }
      const shippingCases: [number, string | undefined][] = [
        [100, undefined],
        [101, CHECK_VIOLATION],
        [-1, CHECK_VIOLATION],
      ];
      for (const [amount, expected] of shippingCases) {
        const other = await insertOrderRow(client);
        expect(
          await codeOf(() => insertShippingRow(client, other, { discount_amount: amount })),
          `shipping ${String(amount)}`,
        ).toBe(expected);
      }
    });

    it("stay immutable with the rest of the snapshot", async () => {
      const orderId = await insertOrderRow(client, { shipping_total: 100, total_amount: 1100 });
      const itemId = await insertItemRow(client, orderId);
      await insertShippingRow(client, orderId);
      expect(
        await codeOf(() =>
          client.query("update order_item set discount_amount = 1 where id = $1", [itemId]),
        ),
      ).toBe(RESTRICT_VIOLATION);
      expect(
        await codeOf(() =>
          client.query("update order_shipping set discount_amount = 1 where order_id = $1", [
            orderId,
          ]),
        ),
      ).toBe(RESTRICT_VIOLATION);
    });
  });

  describe("cart.discount_selection", () => {
    async function cartWith(selection: unknown): Promise<void> {
      await client.query(
        "insert into cart (token_hash, expires_at, discount_selection) values ($1, now() + interval '1 day', $2)",
        [
          randomUUID().replaceAll("-", "").padEnd(64, "0"),
          selection === null ? null : JSON.stringify(selection),
        ],
      );
    }

    it("is NULL or exactly {v: 1, source, code}", async () => {
      expect(await codeOf(() => cartWith(null))).toBeUndefined();
      expect(await codeOf(() => cartWith({ v: 1, source: "coupons", code: "SPRING10" }))).toBe(
        undefined,
      );
      const invalid: [string, unknown][] = [
        ["not an object", ["coupons", "SPRING10"]],
        ["version 2", { v: 2, source: "coupons", code: "SPRING10" }],
        ["version as text", { v: "1", source: "coupons", code: "SPRING10" }],
        ["no version", { source: "coupons", code: "SPRING10" }],
        ["extra member", { v: 1, source: "coupons", code: "SPRING10", id: "x" }],
        ["no code", { v: 1, source: "coupons" }],
        ["lower-case code", { v: 1, source: "coupons", code: "spring10" }],
        [
          "code too long",
          { v: 1, source: "coupons", code: "A".repeat(DISCOUNT_CODE_MAX_LENGTH + 1) },
        ],
        ["code as a number", { v: 1, source: "coupons", code: 10 }],
        ["source with a dash", { v: 1, source: "gift-cards", code: "SPRING10" }],
        ["source as a number", { v: 1, source: 7, code: "SPRING10" }],
      ];
      for (const [name, selection] of invalid) {
        expect(await codeOf(() => cartWith(selection)), name).toBe(CHECK_VIOLATION);
      }
    });
  });
});
