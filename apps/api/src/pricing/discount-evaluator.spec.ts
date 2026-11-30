import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PriceAdjusterPort, PriceAdjusterResult } from "@fluxkit/api-kit";
import { createMoney, type DiscountPricedLine, type DiscountShippingFacts } from "@fluxkit/core";
import type { Transaction } from "../common/transaction.js";
import * as schema from "../database/schema/index.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { FakeClock } from "../test/fake-clock.js";
import { FixturePromoAdjuster, fixturePromo } from "../test/fixtures/features/promo/index.js";
import { ensureMigrated } from "../test/migrate.js";
import { insertDiscountedOrder } from "../test/order-discount-rows.js";
import { inRolledBackConnection } from "../test/rolled-back-db.js";
import { DiscountEvaluator, type DiscountEvaluationRequest } from "./discount-evaluator.js";
import type { PriceAdjusterSource, RegisteredPriceAdjuster } from "./price-adjuster.registry.js";
import { discountUseLockKey } from "./usage-caps.js";

function registered(adjuster: PriceAdjusterPort, source = "promo"): RegisteredPriceAdjuster {
  return { id: `${source}_test`, source, step: "discount", order: 0, name: "Test", adjuster };
}

function registryOf(...entries: RegisteredPriceAdjuster[]): PriceAdjusterSource {
  return {
    list: () => entries,
    forSource: (source) => entries.filter((entry) => entry.source === source),
  };
}

function uah(amount: number) {
  const result = createMoney(amount, "UAH");
  if (!result.ok) throw new Error("Test setup bug: bad money");
  return result.money;
}

const LINE: DiscountPricedLine = {
  variantId: "00000000-0000-4000-8000-000000000001",
  productId: "00000000-0000-4000-8000-000000000002",
  categoryIds: [],
  quantity: 1,
  unitAmount: 1000,
  currency: "UAH",
};

function request(
  code: string,
  shipping: DiscountShippingFacts,
  customerId: string | null = null,
): DiscountEvaluationRequest {
  return {
    purpose: "preview",
    selection: { source: "promo", code },
    currency: "UAH",
    customerId,
    lines: [LINE],
    shipping,
  };
}

const REQUIRED: DiscountShippingFacts = { mode: "shipping_method_required" };
const SHOP_70: DiscountShippingFacts = { mode: "method", payer: "shop_charge", price: uah(70) };
const SHOP_0: DiscountShippingFacts = { mode: "method", payer: "shop_charge", price: uah(0) };

/**
 * The host's one evaluation of a selection (discounts plan 4.1, 5.2, 6.1): adjuster lookup by source, the candidate
 * re-validated, the 4A rule as definition validity, core `evaluateDiscount`, and use counts for a positive benefit only.
 */
describe("DiscountEvaluator", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const clock = new FakeClock(new Date("2043-05-01T08:00:00Z"));
  const evaluator = new DiscountEvaluator(
    registryOf(registered(new FixturePromoAdjuster())),
    clock,
  );

  beforeAll(async () => {
    await ensureMigrated();
  });
  beforeEach(() => {
    fixturePromo.reset();
  });
  afterAll(async () => {
    await pool.end();
  });

  it("is inactive for a source without an adjuster (feature off): no adjuster is asked", async () => {
    await inRolledBackConnection(pool, async (_client, db) => {
      const outcome = await evaluator.evaluate(db, {
        ...request("ANY", REQUIRED),
        selection: { source: "coupons", code: "ANY" },
      });
      expect(outcome).toEqual({ kind: "inactive" });
      expect(fixturePromo.calls()).toEqual([]);
    });
  });

  it("is unavailable for an unknown code", async () => {
    await inRolledBackConnection(pool, async (_client, db) => {
      const outcome = await evaluator.evaluate(db, request("NOPE", REQUIRED));
      expect(outcome).toMatchObject({ kind: "unavailable", reason: "unavailable" });
    });
  });

  it("refuses a malformed candidate or one for another code, and logs no code", async () => {
    const errors: string[] = [];
    const spy = vi.spyOn(Logger.prototype, "error").mockImplementation((message: unknown) => {
      errors.push(String(message));
    });
    try {
      for (const result of [
        { kind: "candidate", candidate: { source: "promo" }, limits: {} },
        {
          kind: "candidate",
          candidate: {
            source: "promo",
            definitionId: randomUUID(),
            revision: 1,
            code: "OTHERCODE",
            benefit: { type: "percentage", basisPoints: 100 },
            scope: { type: "order" },
            allowSaleItems: false,
          },
          limits: { totalUses: null, usesPerCustomer: null },
        },
        {
          kind: "candidate",
          candidate: {
            source: "other",
            definitionId: randomUUID(),
            revision: 1,
            code: "WANTED",
            benefit: { type: "percentage", basisPoints: 100 },
            scope: { type: "order" },
            allowSaleItems: false,
          },
          limits: { totalUses: null, usesPerCustomer: null },
        },
      ]) {
        const odd: PriceAdjusterPort = {
          evaluate: () => Promise.resolve(result as unknown as PriceAdjusterResult),
        };
        const outcome = await inRolledBackConnection(pool, (_client, db) =>
          new DiscountEvaluator(registryOf(registered(odd)), clock).evaluate(
            db,
            request("WANTED", REQUIRED),
          ),
        );
        expect(outcome).toMatchObject({ kind: "unavailable", reason: "malformed_candidate" });
      }
    } finally {
      spy.mockRestore();
    }
    expect(errors).toHaveLength(3);
    expect(errors.join("\n")).not.toMatch(/WANTED|OTHERCODE/);
  });

  it("refuses a definition id that is not a UUID and lowercases one that is (one use-lock key per definition)", async () => {
    const id = randomUUID();
    const candidate = (definitionId: string) => ({
      kind: "candidate" as const,
      candidate: {
        source: "promo",
        definitionId,
        revision: 1,
        code: "WANTED",
        benefit: { type: "percentage" as const, basisPoints: 100 },
        scope: { type: "order" as const },
        allowSaleItems: false,
      },
      limits: { totalUses: 5, usesPerCustomer: null },
    });
    const evaluate = (definitionId: string) => {
      const adjuster: PriceAdjusterPort = {
        evaluate: () => Promise.resolve(candidate(definitionId)),
      };
      return inRolledBackConnection(pool, (_client, db) =>
        new DiscountEvaluator(registryOf(registered(adjuster)), clock).evaluate(
          db,
          request("WANTED", SHOP_70),
        ),
      );
    };
    const spy = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    try {
      for (const definitionId of ["DEMO10", `${id}x`, ""]) {
        expect(await evaluate(definitionId), definitionId).toMatchObject({
          kind: "unavailable",
          reason: "malformed_candidate",
        });
      }
    } finally {
      spy.mockRestore();
    }
    const upper = await evaluate(id.toUpperCase());
    expect(upper).toMatchObject({ kind: "evaluated", candidate: { definitionId: id } });
    expect(discountUseLockKey("promo", id.toUpperCase())).toBe(`discount-use:promo:${id}`);
  });

  it("refuses a placement evaluation on the pool, before the adjuster is asked", async () => {
    fixturePromo.define("SPRING10", {
      definitionId: randomUUID(),
      revision: 1,
      benefit: { type: "percentage", basisPoints: 1000 },
    });
    const database = drizzle(pool, { schema });
    await expect(
      evaluator.evaluate(database as unknown as Transaction, {
        ...request("SPRING10", REQUIRED),
        purpose: "placement",
      }),
    ).rejects.toThrow(/inside the placement transaction/);
    expect(fixturePromo.calls()).toEqual([]);
  });

  it("refuses a per-customer-limited definition for a guest whatever the benefit; a customer is unchanged (4A)", async () => {
    fixturePromo.define("PERCUSTOMER", {
      definitionId: randomUUID(),
      revision: 1,
      benefit: { type: "free_shipping" },
      limits: { totalUses: null, usesPerCustomer: 1 },
    });
    await inRolledBackConnection(pool, async (_client, db) => {
      for (const shipping of [REQUIRED, { mode: "digital_only" } as const, SHOP_70]) {
        expect(await evaluator.evaluate(db, request("PERCUSTOMER", shipping))).toMatchObject({
          kind: "unavailable",
          reason: "customer_required",
        });
      }
      const customer = await evaluator.evaluate(db, request("PERCUSTOMER", REQUIRED, randomUUID()));
      expect(customer).toMatchObject({
        kind: "evaluated",
        decision: { status: "pending_shipping" },
      });
    });
  });

  it("counts uses for a positive benefit only: an exhausted free-shipping code stays pending or no_benefit", async () => {
    const definitionId = randomUUID();
    fixturePromo.define("EXHAUSTED", {
      definitionId,
      revision: 1,
      benefit: { type: "free_shipping" },
      limits: { totalUses: 1, usesPerCustomer: null },
    });
    await inRolledBackConnection(pool, async (client, db) => {
      await insertDiscountedOrder(client, { source: "promo", sourceId: definitionId });
      expect(await evaluator.evaluate(db, request("EXHAUSTED", REQUIRED))).toMatchObject({
        kind: "evaluated",
        decision: { status: "pending_shipping" },
        usageChecked: false,
      });
      expect(await evaluator.evaluate(db, request("EXHAUSTED", SHOP_0))).toMatchObject({
        kind: "evaluated",
        decision: { status: "no_benefit" },
      });
      expect(await evaluator.evaluate(db, request("EXHAUSTED", SHOP_70))).toMatchObject({
        kind: "unavailable",
        reason: "total_limit_reached",
      });
    });
  });

  it("evaluates a merchandise candidate with core money and reports the first clock reading", async () => {
    fixturePromo.define("TEN", {
      definitionId: randomUUID(),
      revision: 3,
      benefit: { type: "percentage", basisPoints: 1000 },
    });
    await inRolledBackConnection(pool, async (_client, db) => {
      const outcome = await evaluator.evaluate(db, request("TEN", REQUIRED));
      if (outcome.kind !== "evaluated") throw new Error(`unexpected ${outcome.kind}`);
      expect(outcome.decision.status).toBe("applied");
      expect(outcome.decision.merchandiseDiscount).toEqual(uah(100));
      expect(outcome.decision.allocations).toEqual([
        { variantId: LINE.variantId, discountAmount: 100 },
      ]);
      expect(outcome.candidate.revision).toBe(3);
      expect(outcome.usageChecked).toBe(true);
      expect(outcome.sampledAt).toEqual(clock.now());
    });
  });
});
