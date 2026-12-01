import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import { Redis } from "ioredis";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { RedisClient } from "../../common/redis/redis-client.js";
import { startApp, type RunningApp } from "../app.js";
import { CartCatalog } from "../cart-fixtures.js";
import type { CartResult } from "../cart-helpers.js";
import { cleanupOrders, money } from "../discount-checkout.js";
import { requireEnv, requireTestDatabaseUrl } from "../env.js";
import { ensureMigrated } from "../migrate.js";
import { checkoutAs, checkoutBody, orderRow } from "../order-http.js";
import { Shopper } from "../shopper.js";
import { COUPONS_MIGRATIONS, couponCode, insertCoupon } from "./coupons-world.js";

const ROUTE = "/store/cart/coupon";
const GENEROUS = { maxAttempts: 10_000, windowMinutes: 10 };

/**
 * Discounts plan 10 with a real coupon (owner decision 2026-12-01): `RATE_LIMIT_STORE=redis` and Redis gone at runtime.
 * The shopper's applied code became invalid (the admin deactivated it); removing it must not depend on Redis: the
 * ordinary `couponRemove` windows fall back per process, `DELETE /store/cart/coupon` answers the repriced cart, and a
 * code-free checkout at the full total places the order. Same disconnect as PR 2's `cart-discount-limits.spec.ts`.
 */
describe("removing an invalid coupon while Redis is down (real Postgres, Redis store)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const catalog = new CartCatalog(pool);
  const redisUrl = requireEnv("REDIS_URL");
  const prefix = `coupon_outage_${randomUUID()}`;
  const orderIds: string[] = [];
  let running: RunningApp | undefined;

  beforeAll(async () => {
    await ensureMigrated([COUPONS_MIGRATIONS]);
    running = await startApp({
      enabledFeatures: ["coupons"],
      rateLimitStore: "redis",
      redisUrl,
      rateLimitKeyPrefix: prefix,
      rateLimits: {
        checkout: GENEROUS,
        couponApply: GENEROUS,
        couponApplyCart: GENEROUS,
        couponRemove: GENEROUS,
        couponRemoveCart: GENEROUS,
      },
    });
    await catalog.init();
  });
  afterAll(async () => {
    await running?.app.close();
    await cleanupOrders(pool, orderIds.splice(0));
    await catalog.cleanup();
    await pool.end();
    const cleanup = new Redis(redisUrl);
    try {
      let cursor = "0";
      do {
        const page = await cleanup.scan(cursor, "MATCH", `fluxkit:${prefix}:rl:*`, "COUNT", 100);
        cursor = page[0];
        if (page[1].length > 0) await cleanup.del(...page[1]);
      } while (cursor !== "0");
    } finally {
      await cleanup.quit();
    }
    // The next spec file starts from the core schema alone (migrate.ts: a spec that passes features resets after itself).
    await ensureMigrated();
  });

  it("DELETE /store/cart/coupon succeeds through the per-process fallback; a code-free checkout at the full total follows", async () => {
    if (running === undefined) throw new Error("Test setup bug: no app");
    const code = couponCode("R");
    const couponId = await insertCoupon(pool, { code });
    const who = new Shopper(running.baseUrl);
    const { variantId } = await catalog.simple({ price: 1_000, digital: true });
    expect((await who.post("/store/cart/items", { variantId, quantity: 1 })).status).toBe(200);
    const applied = await who.request<CartResult>("PUT", ROUTE, { body: { code } });
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(applied.body).toMatchObject({ discountTotal: money(-100), total: money(900) });

    // The admin deactivates the code: the cart's selection is invalid now and saves nothing.
    await pool.query(
      "update coupon set active = false, revision = revision + 1, updated_at = now() where id = $1",
      [couponId],
    );
    const stale = await who.get<CartResult>("/store/cart");
    expect(stale.body).toMatchObject({
      discount: { code, status: "invalid" },
      discountTotal: money(0),
      total: money(1_000),
    });

    running.app.get(RedisClient).client.disconnect();
    const logger = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    try {
      const removed = await who.request<CartResult>("DELETE", ROUTE);
      expect(removed.status, JSON.stringify(removed.body)).toBe(200);
      expect(removed.body).toMatchObject({
        discount: null,
        discountTotal: money(0),
        total: money(1_000),
      });
      // The removal's windows met the outage (window-store.ts logs it) and fell back per process.
      expect(logger).toHaveBeenCalledWith("rate_limit_store_unavailable");

      const placed = await checkoutAs(
        who,
        checkoutBody(1_000, {
          shippingAddress: undefined,
          email: `coupon-outage-${randomUUID()}@example.test`,
        }),
      );
      expect(placed.status, JSON.stringify(placed.body)).toBe(201);
      const row = await orderRow(pool, placed.body.order?.number ?? "");
      orderIds.push(row.id);
      expect(placed.body.order).toMatchObject({
        total: money(1_000),
        discountTotal: money(0),
        discounts: [],
      });
      const snapshots = await pool.query("select 1 from order_discount where order_id = $1", [
        row.id,
      ]);
      expect(snapshots.rowCount).toBe(0);
    } finally {
      logger.mockRestore();
    }
  });
});
