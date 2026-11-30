import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from "vitest";
import type { Transaction } from "../common/transaction.js";
import type { Database } from "../database/database.module.js";
import * as schema from "../database/schema/index.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { ensureMigrated } from "../test/migrate.js";
import { insertDiscountedOrder } from "../test/order-discount-rows.js";
import { holdTransaction, inRolledBackConnection } from "../test/rolled-back-db.js";
import { createDiscountUsagePort, serializeDiscountUses } from "./discount-usage.port.js";
import { createDiscountUsageReader } from "./discount-usage.reader.js";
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
            transaction: db,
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
    const firstPlacement = await holdTransaction(first);
    const secondPlacement = await holdTransaction(second);
    try {
      const input = (transaction: Transaction) => ({
        mode: "placement" as const,
        transaction,
        source: SOURCE,
        definitionId,
        customerId: null,
        limits: LIMIT_ONE,
      });
      const firstUsage = createDiscountUsagePort(firstPlacement.transaction).port;
      const secondUsage = createDiscountUsagePort(secondPlacement.transaction).port;
      expect(await checkDiscountUsageCaps(firstUsage, input(firstPlacement.transaction))).toEqual({
        ok: true,
      });
      const waiting = checkDiscountUsageCaps(secondUsage, input(secondPlacement.transaction));
      expect(await settledWithin(waiting, 300)).toBe("pending");
      // A paid cancellation keeps its use and no job touches it: inert history in the shared test database.
      await insertDiscountedOrder(first, {
        sourceId: definitionId,
        status: "cancelled",
        paidAt: new Date(),
      });
      await firstPlacement.commit();
      expect(await waiting).toEqual({ ok: false, reason: "total_limit_reached" });
    } finally {
      await firstPlacement.rollback();
      await secondPlacement.rollback();
      first.release();
      second.release();
    }
  });

  it("refuses the pool at placement: there the use lock would end with its own statement", async () => {
    const database = drizzle(pool, { schema });
    const definitionId = randomUUID();
    await expect(
      serializeDiscountUses(database as unknown as Transaction, SOURCE, definitionId),
    ).rejects.toThrow(/inside the placement transaction/);
    await expect(
      checkDiscountUsageCaps(createDiscountUsagePort(database).port, {
        mode: "placement",
        transaction: database as unknown as Transaction,
        source: SOURCE,
        definitionId,
        customerId: null,
        limits: LIMIT_ONE,
      }),
    ).rejects.toThrow(/inside the placement transaction/);
    // And at compile time: the pool-backed database is not a transaction.
    expectTypeOf<Database>().not.toExtend<Transaction>();
    expectTypeOf(serializeDiscountUses).parameter(0).toEqualTypeOf<Transaction>();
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
      const reader = createDiscountUsageReader(pool);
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

    it("waits a bounded time for its own connection, fails with a clear error and releases a late one", async () => {
      const tiny = new pg.Pool({ connectionString: requireTestDatabaseUrl(), max: 1 });
      const held = await tiny.connect();
      try {
        const reader = createDiscountUsageReader(tiny, { acquireTimeoutMs: 200 });
        const started = Date.now();
        await expect(reader.limitFacts(SOURCE, randomUUID())).rejects.toThrow(
          /DISCOUNT_USAGE got no database connection within 200 ms/,
        );
        expect(Date.now() - started).toBeLessThan(2000);
        held.release();
        // The acquire that lost the race gets the connection later and gives it straight back.
        await expect.poll(() => tiny.idleCount, { timeout: 2000 }).toBe(1);
        expect(tiny.waitingCount).toBe(0);
        expect(await reader.limitFacts(SOURCE, randomUUID())).toEqual({
          totalUses: 0,
          maxUsesByOneCustomer: 0,
        });
      } finally {
        await tiny.end();
      }
    });

    it("refuses malformed ids before any statement", async () => {
      const reader = createDiscountUsageReader(pool);
      await expect(reader.limitFacts("Bad-Source", randomUUID())).rejects.toThrow(
        /source must match/,
      );
      await expect(reader.limitFacts(SOURCE, "not-a-uuid")).rejects.toThrow(/UUID/);
    });
  });
});
