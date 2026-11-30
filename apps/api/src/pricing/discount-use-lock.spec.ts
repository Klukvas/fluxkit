import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "../database/schema/index.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { ensureMigrated } from "../test/migrate.js";
import { insertDiscountedOrder } from "../test/order-discount-rows.js";
import { inRolledBackConnection } from "../test/rolled-back-db.js";
import { createDiscountUsagePort, createDiscountUsageReader } from "./discount-usage.port.js";
import { checkDiscountUsageCaps, customerEligible, discountUseLockKey } from "./usage-caps.js";

const SOURCE = "fixture";
const LIMIT_ONE = { totalUses: 1, usesPerCustomer: null } as const;

/** Resolves to "pending" when `promise` has not settled within `ms`. */
async function settledWithin<T>(promise: Promise<T>, ms: number): Promise<T | "pending"> {
  return Promise.race([
    promise,
    new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), ms)),
  ]);
}

/**
 * Review of A1 (reviewer 2, money/DB lens; orchestrator M1 and m1): the host serializes use counts of one definition on
 * its own transaction-scoped advisory lock and refuses to count outside READ COMMITTED; the 4A guest rule is definition
 * validity (`customerEligible`), not a count; the public `DISCOUNT_USAGE` reader runs its own short READ COMMITTED
 * transaction under the same lock. Committed rows here are inert history (a paid cancellation of a random definition).
 */
describe("discount use lock, READ COMMITTED guard and the DISCOUNT_USAGE reader", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });

  beforeAll(async () => {
    await ensureMigrated();
  });
  afterAll(async () => {
    await pool.end();
  });

  describe("customerEligible (owner answer 4A)", () => {
    it("refuses only a per-customer limit without a signed-in customer", () => {
      expect(customerEligible({ totalUses: null, usesPerCustomer: 1 }, null)).toBe(false);
      expect(customerEligible({ totalUses: 5, usesPerCustomer: 1 }, randomUUID())).toBe(true);
      expect(customerEligible({ totalUses: 5, usesPerCustomer: null }, null)).toBe(true);
      expect(customerEligible({ totalUses: null, usesPerCustomer: null }, null)).toBe(true);
    });
  });

  it("the lock key names the source and the definition", () => {
    const id = randomUUID();
    expect(discountUseLockKey("promo", id)).toBe(`discount-use:promo:${id}`);
  });

  it("refuses to count at placement outside READ COMMITTED", async () => {
    await inRolledBackConnection(
      pool,
      async (_client, db) => {
        await expect(
          checkDiscountUsageCaps(createDiscountUsagePort(db).port, {
            mode: "placement",
            source: SOURCE,
            definitionId: randomUUID(),
            customerId: null,
            limits: LIMIT_ONE,
          }),
        ).rejects.toThrow(/READ COMMITTED/);
      },
      "repeatable read",
    );
  });

  it("serializes the last use: the second placement waits for the first commit, then sees the limit reached", async () => {
    const definitionId = randomUUID();
    const first = await pool.connect();
    const second = await pool.connect();
    try {
      await first.query("begin isolation level read committed");
      await second.query("begin isolation level read committed");
      const firstUsage = createDiscountUsagePort(drizzle(first, { schema })).port;
      const secondUsage = createDiscountUsagePort(drizzle(second, { schema })).port;
      const input = {
        mode: "placement" as const,
        source: SOURCE,
        definitionId,
        customerId: null,
        limits: LIMIT_ONE,
      };
      expect(await checkDiscountUsageCaps(firstUsage, input)).toEqual({ ok: true });
      const waiting = checkDiscountUsageCaps(secondUsage, input);
      expect(await settledWithin(waiting, 300)).toBe("pending");
      // A paid cancellation keeps its use and no job touches it: inert history in the shared test database.
      await insertDiscountedOrder(first, {
        sourceId: definitionId,
        status: "cancelled",
        paidAt: new Date(),
      });
      await first.query("commit");
      expect(await waiting).toEqual({ ok: false, reason: "total_limit_reached" });
    } finally {
      await first.query("rollback");
      await second.query("rollback");
      first.release();
      second.release();
    }
  });

  it("a preview count takes no lock: it never waits for a placement holding the use lock", async () => {
    const definitionId = randomUUID();
    const holder = await pool.connect();
    try {
      await holder.query("begin isolation level read committed");
      await holder.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
        discountUseLockKey(SOURCE, definitionId),
      ]);
      await inRolledBackConnection(pool, async (_client, db) => {
        const preview = checkDiscountUsageCaps(createDiscountUsagePort(db).port, {
          mode: "preview",
          source: SOURCE,
          definitionId,
          customerId: null,
          limits: LIMIT_ONE,
        });
        expect(await settledWithin(preview, 2000)).toEqual({ ok: true });
      });
    } finally {
      await holder.query("rollback");
      holder.release();
    }
  });

  describe("DISCOUNT_USAGE reader (limitFacts for admin limit edits)", () => {
    it("reads the facts on its own connection and waits while a placement holds the use lock", async () => {
      const reader = createDiscountUsageReader(drizzle(pool, { schema }));
      const definitionId = randomUUID();
      expect(await reader.limitFacts(SOURCE, definitionId)).toEqual({
        totalUses: 0,
        maxUsesByOneCustomer: 0,
      });
      const holder = await pool.connect();
      try {
        await holder.query("begin isolation level read committed");
        await holder.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
          discountUseLockKey(SOURCE, definitionId),
        ]);
        const facts = reader.limitFacts(SOURCE, definitionId);
        expect(await settledWithin(facts, 300)).toBe("pending");
        await holder.query("rollback");
        expect(await facts).toEqual({ totalUses: 0, maxUsesByOneCustomer: 0 });
      } finally {
        await holder.query("rollback");
        holder.release();
      }
    });

    it("refuses malformed ids before any statement", async () => {
      const reader = createDiscountUsageReader(drizzle(pool, { schema }));
      await expect(reader.limitFacts("Bad-Source", randomUUID())).rejects.toThrow(
        /source must match/,
      );
      await expect(reader.limitFacts(SOURCE, "not-a-uuid")).rejects.toThrow(/UUID/);
    });
  });
});
