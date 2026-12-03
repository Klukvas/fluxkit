import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Transaction } from "../common/transaction.js";
import * as schema from "../database/schema/index.js";
import { GuestOrderAttach } from "../orders/guest-order-attach.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { FakeClock } from "../test/fake-clock.js";
import { ensureMigrated } from "../test/migrate.js";
import { insertCustomerRow, insertDiscountedOrder } from "../test/order-discount-rows.js";
import { inRolledBackConnection } from "../test/rolled-back-db.js";
import { createDiscountUsagePort } from "./discount-usage.port.js";
import { checkDiscountUsageCaps } from "./usage-caps.js";

const SOURCE = "fixture";

describe("discount usage port and caps (real Postgres, rolled back; owner answer 1A)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });

  beforeAll(async () => {
    await ensureMigrated();
  });
  afterAll(async () => {
    await pool.end();
  });

  it("counts one use per snapshot of the definition, except unpaid cancellations and expiries", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const definitionId = randomUUID();
      const paidAt = new Date("2031-01-02T00:00:00Z");
      const counted = [
        { status: "awaiting_payment", paidAt: null },
        { status: "paid", paidAt },
        { status: "fulfilled", paidAt },
        // Paid, then cancelled (refund): the use stays.
        { status: "cancelled", paidAt },
        { status: "expired", paidAt },
      ];
      const released = [
        { status: "cancelled", paidAt: null },
        { status: "expired", paidAt: null },
      ];
      for (const order of [...counted, ...released]) {
        await insertDiscountedOrder(client, { ...order, sourceId: definitionId });
      }
      // Other definitions and other sources never count.
      await insertDiscountedOrder(client, { sourceId: randomUUID() });
      await insertDiscountedOrder(client, { sourceId: definitionId, source: "other_feature" });

      const usage = createDiscountUsagePort(db).port;
      expect(await usage.count({ source: SOURCE, definitionId })).toBe(counted.length);
      expect(await usage.count({ source: "other_feature", definitionId })).toBe(1);
      expect(await usage.count({ source: SOURCE, definitionId: randomUUID() })).toBe(0);
    });
  });

  it("narrows the count to one customer's orders", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const definitionId = randomUUID();
      const alice = await insertCustomerRow(client);
      const bob = await insertCustomerRow(client);
      await insertDiscountedOrder(client, { sourceId: definitionId, customerId: alice });
      await insertDiscountedOrder(client, { sourceId: definitionId, customerId: alice });
      await insertDiscountedOrder(client, {
        sourceId: definitionId,
        customerId: alice,
        status: "expired",
      });
      await insertDiscountedOrder(client, { sourceId: definitionId, customerId: bob });
      await insertDiscountedOrder(client, { sourceId: definitionId });

      const usage = createDiscountUsagePort(db).port;
      expect(await usage.count({ source: SOURCE, definitionId, customerId: alice })).toBe(2);
      expect(await usage.count({ source: SOURCE, definitionId, customerId: bob })).toBe(1);
      expect(await usage.count({ source: SOURCE, definitionId, customerId: randomUUID() })).toBe(0);
      expect(await usage.count({ source: SOURCE, definitionId })).toBe(4);
    });
  });

  it("reports limit facts: four uses by four customers versus four by one", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const spread = randomUUID();
      const concentrated = randomUUID();
      const one = await insertCustomerRow(client);
      for (let index = 0; index < 4; index += 1) {
        await insertDiscountedOrder(client, {
          sourceId: spread,
          customerId: await insertCustomerRow(client),
        });
        await insertDiscountedOrder(client, { sourceId: concentrated, customerId: one });
      }
      // A released use and a guest use: neither raises the maximum of one customer.
      await insertDiscountedOrder(client, {
        sourceId: concentrated,
        customerId: one,
        status: "cancelled",
      });
      await insertDiscountedOrder(client, { sourceId: spread });

      const usage = createDiscountUsagePort(db).port;
      expect(await usage.limitFacts(SOURCE, spread)).toEqual({
        totalUses: 5,
        maxUsesByOneCustomer: 1,
      });
      expect(await usage.limitFacts(SOURCE, concentrated)).toEqual({
        totalUses: 4,
        maxUsesByOneCustomer: 4,
      });
      expect(await usage.limitFacts(SOURCE, randomUUID())).toEqual({
        totalUses: 0,
        maxUsesByOneCustomer: 0,
      });
    });
  });

  it("counts attached guest redemptions toward the total but not a new per-customer limit", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const definitionId = randomUUID();
      const guestEmail = `discount-usage-${randomUUID()}@example.test`;
      const customerId = await insertCustomerRow(client, guestEmail);
      const clock = new FakeClock();
      const attach = new GuestOrderAttach(drizzle(pool, { schema }), clock);
      for (let index = 0; index < 2; index += 1) {
        await insertDiscountedOrder(client, {
          sourceId: definitionId,
          guestEmail,
        });
      }
      await client.query(
        "update customer set email_verified_at = $2, email_confirmed_in_session_at = $2 where id = $1",
        [customerId, clock.now()],
      );
      expect(await attach.attachGuestOrders(db, customerId, "verification")).toBe(2);

      const usage = createDiscountUsagePort(db).port;
      const canPlace = (totalUses: number) =>
        checkDiscountUsageCaps(usage, {
          mode: "placement",
          transaction: db,
          source: SOURCE,
          definitionId,
          customerId,
          limits: { totalUses, usesPerCustomer: 1 },
        });

      expect(await usage.limitFacts(SOURCE, definitionId)).toEqual({
        totalUses: 2,
        maxUsesByOneCustomer: 0,
      });
      expect(await canPlace(3)).toEqual({ ok: true });

      await insertDiscountedOrder(client, { sourceId: definitionId, customerId });
      expect(await canPlace(3)).toEqual({ ok: false, reason: "total_limit_reached" });
      expect(await canPlace(4)).toEqual({ ok: false, reason: "customer_limit_reached" });
      expect(await usage.limitFacts(SOURCE, definitionId)).toEqual({
        totalUses: 3,
        maxUsesByOneCustomer: 1,
      });
    });
  });

  it("refuses a malformed definition id or customer id instead of asking the database", async () => {
    await inRolledBackConnection(pool, async (_client, db) => {
      const usage = createDiscountUsagePort(db).port;
      await expect(usage.count({ source: SOURCE, definitionId: "DEMO10" })).rejects.toThrow(
        /definition id must be a UUID/,
      );
      await expect(
        usage.count({ source: SOURCE, definitionId: randomUUID(), customerId: "alice" }),
      ).rejects.toThrow(/customer id must be a UUID/);
      await expect(usage.limitFacts("Bad-Source", randomUUID())).rejects.toThrow(
        /source must match/,
      );
    });
  });

  it("expires: a call after the evaluation ended rejects", async () => {
    await inRolledBackConnection(pool, async (_client, db) => {
      const bound = createDiscountUsagePort(db);
      expect(await bound.port.count({ source: SOURCE, definitionId: randomUUID() })).toBe(0);
      bound.expire();
      await expect(
        bound.port.count({ source: SOURCE, definitionId: randomUUID() }),
      ).rejects.toThrow(/expired/);
      await expect(bound.port.limitFacts(SOURCE, randomUUID())).rejects.toThrow(/expired/);
    });
  });

  describe("caps", () => {
    async function withUses(
      uses: { customerId?: string | null; status?: string }[],
      check: (
        usage: ReturnType<typeof createDiscountUsagePort>["port"],
        definitionId: string,
        transaction: Transaction,
      ) => Promise<void>,
    ): Promise<void> {
      await inRolledBackConnection(pool, async (client, db) => {
        const definitionId = randomUUID();
        for (const use of uses) {
          await insertDiscountedOrder(client, { sourceId: definitionId, ...use });
        }
        await check(createDiscountUsagePort(db).port, definitionId, db);
      });
    }

    it("allows an unlimited definition", async () => {
      await withUses([{}, {}], async (usage, definitionId, transaction) => {
        expect(
          await checkDiscountUsageCaps(usage, {
            mode: "placement",
            transaction,
            source: SOURCE,
            definitionId,
            customerId: null,
            limits: { totalUses: null, usesPerCustomer: null },
          }),
        ).toEqual({ ok: true });
      });
    });

    it("refuses at the total limit and allows below it; a released use frees its place", async () => {
      await withUses([{}, {}, { status: "expired" }], async (usage, definitionId, transaction) => {
        const check = (totalUses: number) =>
          checkDiscountUsageCaps(usage, {
            mode: "placement",
            transaction,
            source: SOURCE,
            definitionId,
            customerId: null,
            limits: { totalUses, usesPerCustomer: null },
          });
        expect(await check(3)).toEqual({ ok: true });
        expect(await check(2)).toEqual({ ok: false, reason: "total_limit_reached" });
        expect(await check(1)).toEqual({ ok: false, reason: "total_limit_reached" });
      });
    });

    it("refuses at the customer's own limit; a guest with a per-customer limit is a caller bug (customerEligible runs first)", async () => {
      await inRolledBackConnection(pool, async (client, db) => {
        const definitionId = randomUUID();
        const customerId = await insertCustomerRow(client);
        const other = await insertCustomerRow(client);
        await insertDiscountedOrder(client, { sourceId: definitionId, customerId });
        await insertDiscountedOrder(client, { sourceId: definitionId, customerId: other });
        await insertDiscountedOrder(client, { sourceId: definitionId, customerId: other });
        const usage = createDiscountUsagePort(db).port;
        const check = (id: string | null, usesPerCustomer: number) =>
          checkDiscountUsageCaps(usage, {
            mode: "placement",
            transaction: db,
            source: SOURCE,
            definitionId,
            customerId: id,
            limits: { totalUses: 100, usesPerCustomer },
          });
        await expect(check(null, 5)).rejects.toThrow(/customerEligible/);
        expect(await check(customerId, 2)).toEqual({ ok: true });
        expect(await check(customerId, 1)).toEqual({ ok: false, reason: "customer_limit_reached" });
        expect(await check(other, 2)).toEqual({ ok: false, reason: "customer_limit_reached" });
        expect(await check(randomUUID(), 1)).toEqual({ ok: true });
      });
    });

    it("checks the total before the customer and refuses malformed limits", async () => {
      await withUses([{}], async (usage, definitionId, transaction) => {
        expect(
          await checkDiscountUsageCaps(usage, {
            mode: "placement",
            transaction,
            source: SOURCE,
            definitionId,
            customerId: randomUUID(),
            limits: { totalUses: 1, usesPerCustomer: 1 },
          }),
        ).toEqual({ ok: false, reason: "total_limit_reached" });
        for (const limits of [
          { totalUses: 0, usesPerCustomer: null },
          { totalUses: null, usesPerCustomer: 1.5 },
          { totalUses: -1, usesPerCustomer: null },
        ]) {
          await expect(
            checkDiscountUsageCaps(usage, {
              mode: "placement",
              transaction,
              source: SOURCE,
              definitionId,
              customerId: null,
              limits,
            }),
            JSON.stringify(limits),
          ).rejects.toThrow(/positive safe integers or null/);
        }
      });
    });
  });
});
