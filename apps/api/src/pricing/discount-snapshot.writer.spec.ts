import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createMoney,
  evaluateDiscount,
  type DiscountCandidate,
  type DiscountDecision,
  type DiscountPricedLine,
  type DiscountShippingFacts,
  type Money,
} from "@fluxkit/core";
import type { Transaction } from "../common/transaction.js";
import * as schema from "../database/schema/index.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { ensureMigrated } from "../test/migrate.js";
import {
  insertDiscountAdjustmentRow,
  insertItemRow,
  insertOrderRow,
  insertShippingRow,
  insertVariantRows,
} from "../test/order-discount-rows.js";
import { inRolledBackConnection } from "../test/rolled-back-db.js";
import {
  DiscountSnapshotRefused,
  DiscountSnapshotWriter,
  type DiscountSnapshotInput,
} from "./discount-snapshot.writer.js";
import { OrderDiscountsRepository } from "./order-discounts.repository.js";

const LABEL = Object.freeze({ uk: "Промокод", en: "Promo code" });
/** The placement time the checkout hands the writer: far from the database clock, so a `now()` default shows. */
const PLACED_AT = new Date("2031-05-01T10:00:00.123Z");

function uah(amount: number): Money {
  const result = createMoney(amount, "UAH");
  if (!result.ok) throw new Error(`Test setup bug: ${result.reason}`);
  return result.money;
}

function candidateOf(overrides: Partial<DiscountCandidate> = {}): DiscountCandidate {
  return {
    source: "fixture",
    definitionId: randomUUID(),
    revision: 3,
    code: "SPRING10",
    benefit: { type: "percentage", basisPoints: 1000 },
    scope: { type: "order" },
    allowSaleItems: true,
    ...overrides,
  };
}

interface Placed {
  orderId: string;
  variantIds: string[];
  candidate: DiscountCandidate;
  decision: DiscountDecision;
}

interface PlaceOptions {
  /** Unit amounts of the lines (quantity 1 each). */
  units: number[];
  candidate?: DiscountCandidate;
  /** A shop charge: the order gets a shipping row. */
  shipping?: number;
  /** Item allocations to write instead of the decision's, by line index. */
  itemAllocations?: number[];
  shippingAllocation?: number;
  discountTotal?: number;
  orderCurrency?: string;
  /** The order's `placed_at` (default `PLACED_AT`, the time the writer is handed). */
  placedAt?: Date;
  /** Header fields to write instead of the consistent ones. */
  subtotal?: number;
  shippingTotal?: number;
  taxTotal?: number;
  totalAmount?: number;
}

/**
 * What a checkout writes before it calls the writer: header, gross items with their allocations, gross shipping with
 * its allocation, all from core `evaluateDiscount`. The options break one piece at a time.
 */
async function place(client: pg.PoolClient, options: PlaceOptions): Promise<Placed> {
  const { variantIds, productId } = await insertVariantRows(client, options.units.length);
  const lines: DiscountPricedLine[] = options.units.map((unit, index) => ({
    variantId: variantIds[index] ?? "",
    productId,
    categoryIds: [],
    quantity: 1,
    unitAmount: unit,
    currency: "UAH",
  }));
  const shipping: DiscountShippingFacts =
    options.shipping === undefined
      ? { mode: "digital_only" }
      : { mode: "method", payer: "shop_charge", price: uah(options.shipping) };
  const candidate = options.candidate ?? candidateOf();
  const decision = evaluateDiscount({ lines, currency: "UAH", candidate, shipping });
  if (!decision.ok || decision.status !== "applied") {
    throw new Error(`Test setup bug: the fixture decision is ${JSON.stringify(decision)}`);
  }
  const subtotal = options.subtotal ?? options.units.reduce((sum, unit) => sum + unit, 0);
  const shippingTotal = options.shippingTotal ?? options.shipping ?? 0;
  const discountTotal = options.discountTotal ?? -decision.discountAmount.amount;
  const taxTotal = options.taxTotal ?? 0;
  const orderId = await insertOrderRow(client, {
    currency: options.orderCurrency ?? "UAH",
    placed_at: options.placedAt ?? PLACED_AT,
    expires_at: new Date((options.placedAt ?? PLACED_AT).getTime() + 3_600_000),
    subtotal_amount: subtotal,
    shipping_total: shippingTotal,
    discount_total: discountTotal,
    tax_total: taxTotal,
    total_amount: options.totalAmount ?? subtotal + shippingTotal + discountTotal + taxTotal,
  });
  for (const [index, unit] of options.units.entries()) {
    const variantId = variantIds[index] ?? "";
    const allocated =
      options.itemAllocations?.[index] ??
      decision.allocations.find((entry) => entry.variantId === variantId)?.discountAmount ??
      0;
    await insertItemRow(client, orderId, {
      position: index,
      product_id: productId,
      variant_id: variantId,
      unit_amount: unit,
      quantity: 1,
      line_total: unit,
      discount_amount: allocated,
    });
  }
  if (options.shipping !== undefined) {
    await insertShippingRow(client, orderId, {
      amount: options.shipping,
      discount_amount: options.shippingAllocation ?? decision.shippingDiscount.amount,
    });
  }
  return { orderId, variantIds, candidate, decision };
}

async function written(client: pg.PoolClient, orderId: string) {
  const adjustments = await client.query(
    "select id, kind, code, label, amount, included_in_price, source from order_adjustment where order_id=$1",
    [orderId],
  );
  const snapshots = await client.query(
    `select id, adjustment_id, source, source_id, revision, code, type, currency, basis_points, configured_amount,
            merchandise_amount, shipping_amount, created_at from order_discount where order_id=$1`,
    [orderId],
  );
  return { adjustments: adjustments.rows, snapshots: snapshots.rows };
}

describe("discount snapshot writer: one transactional writer that reconciles (real Postgres, rolled back)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const writer = new DiscountSnapshotWriter(new OrderDiscountsRepository());

  beforeAll(async () => {
    await ensureMigrated();
  });
  afterAll(async () => {
    await pool.end();
  });

  function input(placed: Placed, overrides: Partial<DiscountSnapshotInput> = {}) {
    return {
      orderId: placed.orderId,
      candidate: placed.candidate,
      decision: placed.decision,
      label: LABEL,
      ...overrides,
    };
  }

  async function expectRefused(
    reason: string,
    setup: (
      client: pg.PoolClient,
    ) => Promise<{ placed: Placed; overrides?: Partial<DiscountSnapshotInput> }>,
  ): Promise<void> {
    await inRolledBackConnection(pool, async (client, db) => {
      const { placed, overrides } = await setup(client);
      const before = await written(client, placed.orderId);
      const error = await writer.write(db, input(placed, overrides), PLACED_AT).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(DiscountSnapshotRefused);
      expect((error as DiscountSnapshotRefused).reason).toBe(reason);
      // Refused before any write: the caller's transaction rolls back anyway, but nothing half-written was attempted.
      expect(await written(client, placed.orderId)).toEqual(before);
    });
  }

  it("writes one negative discount adjustment and the snapshot of a percentage discount", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const placed = await place(client, { units: [3000, 1000] });
      const result = await writer.write(db, input(placed), PLACED_AT);
      const rows = await written(client, placed.orderId);
      expect(rows.adjustments).toEqual([
        {
          id: result.adjustmentId,
          kind: "discount",
          code: "SPRING10",
          label: LABEL,
          amount: "-400",
          included_in_price: false,
          source: "fixture",
        },
      ]);
      expect(rows.snapshots).toEqual([
        {
          id: result.snapshotId,
          adjustment_id: result.adjustmentId,
          source: "fixture",
          source_id: placed.candidate.definitionId,
          revision: 3,
          code: "SPRING10",
          type: "percentage",
          currency: "UAH",
          basis_points: 1000,
          configured_amount: null,
          merchandise_amount: "400",
          shipping_amount: "0",
          created_at: PLACED_AT,
        },
      ]);
    });
  });

  it("stores the order's placement time, not the database clock", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const placedAt = new Date("2030-01-02T03:04:05.678Z");
      const placed = await place(client, { units: [3000, 1000], placedAt });
      const transactionStart = await client.query<{ now: Date }>("select now() as now");
      expect(transactionStart.rows[0]?.now).not.toEqual(placedAt);
      await writer.write(db, input(placed), placedAt);
      const rows = await written(client, placed.orderId);
      expect(rows.snapshots).toMatchObject([{ created_at: placedAt }]);
    });
  });

  it("refuses a placement time that differs from the order's placed_at (never trusts the caller's time)", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const placed = await place(client, { units: [3000], placedAt: PLACED_AT });
      const error = await writer.write(db, input(placed), new Date(PLACED_AT.getTime() + 1)).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(DiscountSnapshotRefused);
      expect((error as DiscountSnapshotRefused).reason).toBe("placed_at_mismatch");
      expect(await written(client, placed.orderId)).toEqual({ adjustments: [], snapshots: [] });
    });
  });

  it("refuses the pool: the writer runs only inside the placement transaction", async () => {
    await inRolledBackConnection(pool, async (client) => {
      const placed = await place(client, { units: [3000] });
      const onPool = drizzle(pool, { schema }) as unknown as Transaction;
      await expect(writer.write(onPool, input(placed), PLACED_AT)).rejects.toThrow(
        /placement transaction/,
      );
    });
  });

  it("refuses a placement time that is not a valid date", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const placed = await place(client, { units: [3000] });
      const error = await writer.write(db, input(placed), new Date(Number.NaN)).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect((error as DiscountSnapshotRefused).reason).toBe("invalid_placed_at");
      expect((await written(client, placed.orderId)).snapshots).toEqual([]);
    });
  });

  it("stores the configured fixed amount next to the capped savings", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const placed = await place(client, {
        units: [101, 101, 101],
        candidate: candidateOf({ benefit: { type: "fixed", amounts: { UAH: 999 } } }),
      });
      await writer.write(db, input(placed), PLACED_AT);
      const rows = await written(client, placed.orderId);
      expect(rows.snapshots).toMatchObject([
        { type: "fixed", basis_points: null, configured_amount: "999", merchandise_amount: "303" },
      ]);
      expect(rows.adjustments).toMatchObject([{ amount: "-303" }]);
    });
  });

  it("writes a shop-charge waiver as shipping savings", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const placed = await place(client, {
        units: [500],
        shipping: 80,
        candidate: candidateOf({ benefit: { type: "free_shipping" } }),
      });
      await writer.write(db, input(placed), PLACED_AT);
      const rows = await written(client, placed.orderId);
      expect(rows.snapshots).toMatchObject([
        {
          type: "free_shipping",
          basis_points: null,
          configured_amount: null,
          merchandise_amount: "0",
          shipping_amount: "80",
        },
      ]);
      expect(rows.adjustments).toMatchObject([{ amount: "-80" }]);
    });
  });

  it("refuses item allocations that do not add up to the merchandise savings", async () => {
    await expectRefused("item_allocation_mismatch", async (client) => ({
      placed: await place(client, { units: [3000, 1000], itemAllocations: [300, 0] }),
    }));
  });

  it("refuses allocations moved between lines even when their sum is right", async () => {
    await expectRefused("item_allocation_mismatch", async (client) => ({
      placed: await place(client, { units: [3000, 1000], itemAllocations: [100, 300] }),
    }));
  });

  it("refuses a shipping allocation that differs from the shipping savings", async () => {
    await expectRefused("shipping_allocation_mismatch", async (client) => ({
      placed: await place(client, {
        units: [500],
        shipping: 80,
        candidate: candidateOf({ benefit: { type: "free_shipping" } }),
        shippingAllocation: 0,
      }),
    }));
    await expectRefused("shipping_allocation_mismatch", async (client) => ({
      placed: await place(client, { units: [500], shipping: 80, shippingAllocation: 5 }),
    }));
  });

  it("refuses a free-shipping snapshot on an order without a shipping row", async () => {
    await expectRefused("shipping_allocation_mismatch", async (client) => {
      const withShipping = await place(client, {
        units: [500],
        shipping: 80,
        candidate: candidateOf({ benefit: { type: "free_shipping" } }),
      });
      const orderId = await insertOrderRow(client, {
        placed_at: PLACED_AT,
        expires_at: new Date(PLACED_AT.getTime() + 3_600_000),
        subtotal_amount: 500,
        shipping_total: 80,
        discount_total: -80,
        total_amount: 500,
      });
      await insertItemRow(client, orderId, {
        variant_id: withShipping.variantIds[0],
        unit_amount: 500,
        quantity: 1,
        line_total: 500,
      });
      return { placed: { ...withShipping, orderId } };
    });
  });

  it("refuses a header discount total that differs from the savings", async () => {
    await expectRefused("header_mismatch", async (client) => ({
      placed: await place(client, { units: [3000, 1000], discountTotal: -399 }),
    }));
  });

  it("refuses a header computed from gross amounts, where the shopper would pay full price", async () => {
    await expectRefused("header_mismatch", async (client) => ({
      placed: await place(client, { units: [3000, 1000], totalAmount: 4000 }),
    }));
    await expectRefused("header_mismatch", async (client) => ({
      placed: await place(client, {
        units: [500],
        shipping: 80,
        candidate: candidateOf({ benefit: { type: "free_shipping" } }),
        totalAmount: 580,
      }),
    }));
  });

  it("refuses a total that is not subtotal + shipping + discount + tax", async () => {
    await expectRefused("header_mismatch", async (client) => ({
      placed: await place(client, { units: [3000, 1000], totalAmount: 3601 }),
    }));
    await expectRefused("header_mismatch", async (client) => ({
      placed: await place(client, { units: [3000, 1000], taxTotal: 50, totalAmount: 3600 }),
    }));
  });

  it("accepts a tax total that the order total includes", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const placed = await place(client, { units: [3000, 1000], taxTotal: 50 });
      await writer.write(db, input(placed), PLACED_AT);
      expect((await written(client, placed.orderId)).snapshots).toHaveLength(1);
    });
  });

  it("refuses a subtotal that is not the sum of the line totals", async () => {
    await expectRefused("header_mismatch", async (client) => ({
      placed: await place(client, { units: [3000, 1000], subtotal: 4001 }),
    }));
    // Net lines (the allocation taken off twice) do not add up to a gross subtotal either.
    await expectRefused("header_mismatch", async (client) => ({
      placed: await place(client, { units: [3000, 1000], subtotal: 3600 }),
    }));
  });

  it("refuses a shipping total that is not the shipping row's amount, or not 0 without one", async () => {
    await expectRefused("header_mismatch", async (client) => ({
      placed: await place(client, { units: [3000], shipping: 80, shippingTotal: 90 }),
    }));
    await expectRefused("header_mismatch", async (client) => ({
      placed: await place(client, { units: [3000], shippingTotal: 80 }),
    }));
  });

  it("refuses an order that already has a discount adjustment", async () => {
    await expectRefused("discount_adjustment_exists", async (client) => {
      const placed = await place(client, { units: [3000, 1000] });
      await insertDiscountAdjustmentRow(client, placed.orderId, 1);
      return { placed };
    });
  });

  it("refuses an order in another currency", async () => {
    await expectRefused("currency_mismatch", async (client) => ({
      placed: await place(client, { units: [3000], orderCurrency: "USD" }),
    }));
  });

  it("refuses an order that does not exist", async () => {
    await expectRefused("order_not_found", async (client) => ({
      placed: { ...(await place(client, { units: [3000] })), orderId: randomUUID() },
    }));
  });

  it("refuses a decision without a positive benefit", async () => {
    await expectRefused("not_positive", async (client) => {
      const placed = await place(client, { units: [3000] });
      const identity = evaluateDiscount({
        lines: [],
        currency: "UAH",
        shipping: { mode: "digital_only" },
      });
      if (!identity.ok) throw new Error("Test setup bug: identity refused");
      return { placed, overrides: { decision: identity } };
    });
  });

  it("refuses a decision whose parts do not add up (never a total from anywhere but core)", async () => {
    const tamperings: ((decision: DiscountDecision) => DiscountDecision)[] = [
      (decision) => ({ ...decision, discountAmount: uah(decision.discountAmount.amount + 1) }),
      (decision) => ({
        ...decision,
        allocations: decision.allocations.map((entry, index) =>
          index === 0 ? { ...entry, discountAmount: entry.discountAmount + 1 } : entry,
        ),
      }),
      (decision) => ({ ...decision, adjustment: null }),
      (decision) => ({
        ...decision,
        adjustment: { kind: "discount", amount: uah(-1), includedInPrice: false },
      }),
    ];
    for (const tamper of tamperings) {
      await expectRefused("invalid_decision", async (client) => {
        const placed = await place(client, { units: [3000, 1000] });
        return { placed, overrides: { decision: tamper(placed.decision) } };
      });
    }
  });

  it("refuses a candidate the snapshot cannot hold", async () => {
    for (const candidate of [
      { definitionId: "DEMO10" },
      { code: "spring10" },
      { source: "gift-cards" },
    ]) {
      await expectRefused("invalid_candidate", async (client) => {
        const placed = await place(client, { units: [3000] });
        return { placed, overrides: { candidate: { ...placed.candidate, ...candidate } } };
      });
    }
  });

  it("refuses a decision that does not belong to the candidate's benefit", async () => {
    await expectRefused("benefit_mismatch", async (client) => {
      const placed = await place(client, { units: [3000] });
      return {
        placed,
        overrides: { candidate: { ...placed.candidate, benefit: { type: "free_shipping" } } },
      };
    });
  });

  it("refuses an empty or malformed label", async () => {
    for (const label of [{}, { uk: "" }, { uk: 7 }]) {
      await expectRefused("invalid_label", async (client) => ({
        placed: await place(client, { units: [3000] }),
        overrides: { label: label as never },
      }));
    }
  });
});
