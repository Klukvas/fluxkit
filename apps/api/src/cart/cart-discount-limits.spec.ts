import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import { CART_EXTENSION_PORT, type CartExtensionPort } from "@fluxkit/api-kit";
import { Redis } from "ioredis";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSessionToken } from "../auth/session-token.js";
import { RedisClient } from "../common/redis/redis-client.js";
import { CUSTOMER_SESSION_COOKIE_NAME } from "../customers/auth/customer-session-cookie.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { startApp, type RunningApp } from "../test/app.js";
import { CartCatalog } from "../test/cart-fixtures.js";
import type { CartResult } from "../test/cart-helpers.js";
import { createTestCustomer, deleteTestCustomers } from "../test/customer-fixtures.js";
import { requireEnv, requireTestDatabaseUrl } from "../test/env.js";
import { FakeClock } from "../test/fake-clock.js";
import { fixturePromo } from "../test/fixtures/features/promo/index.js";
import { ensureMigrated } from "../test/migrate.js";
import { FIXTURE_FEATURES_DIR } from "../test/notebook-feature.js";
import { Shopper } from "../test/shopper.js";

const WINDOW_SECONDS = 10 * 60;
const PASSWORD = "correct horse battery staple";

/**
 * Discounts plan 10 (review of A2, F2): the host's ordinary named windows for the cart extension port:
 * `couponApply` / `couponRemove` per client address (20 per 10 minutes), counted before the shopper is resolved, and
 * `couponApplyCart` / `couponRemoveCart` per resolved cart owner (10 per 10 minutes), counted after it, so an invalid
 * session cookie cannot buy a fresh window and a customer's sessions share one; successes and refusals alike. Removal
 * has its own budget and survives a Redis outage (per-process fallback). Also the mount-point check of the port.
 */
describe("cart discount apply and remove limits (CART_EXTENSION_PORT)", () => {
  const clock = new FakeClock(new Date("2044-03-01T08:00:00.000Z"));
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const catalog = new CartCatalog(pool);
  const customers: string[] = [];
  let running: RunningApp;
  let db: Database;

  const apply = (who: Shopper, code = "NOPE") =>
    who.request<CartResult>("PUT", "/store/cart/promo", { body: { code } });
  const remove = (who: Shopper) => who.delete<CartResult>("/store/cart/promo");

  async function guestWithCart(app: RunningApp = running): Promise<Shopper> {
    const who = new Shopper(app.baseUrl);
    const { variantId } = await catalog.simple({ price: 1000 });
    expect((await who.post("/store/cart/items", { variantId, quantity: 1 })).status).toBe(200);
    return who;
  }

  function expectRetryAfter(response: { status: number; headers: Headers }): void {
    expect(response.status).toBe(429);
    const seconds = Number(response.headers.get("retry-after"));
    expect(seconds).toBeGreaterThan(0);
    expect(seconds).toBeLessThanOrEqual(WINDOW_SECONDS);
  }

  beforeAll(async () => {
    await ensureMigrated();
    running = await startApp({
      adminAuthenticator: "production-default",
      clock,
      enabledFeatures: ["promo"],
      featuresDir: FIXTURE_FEATURES_DIR,
    });
    db = running.app.get<Database>(DRIZZLE);
    await catalog.init();
  });
  beforeEach(() => {
    clock.advanceMinutes(11);
    fixturePromo.reset();
  });
  afterAll(async () => {
    await deleteTestCustomers(db, customers.splice(0));
    await running.app.close();
    await catalog.cleanup();
    await pool.end();
  });

  it("refuses the 11th apply on one cart with 429 and Retry-After, counting refusals; removal keeps its own budget", async () => {
    const who = await guestWithCart();
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      expect((await apply(who)).status, `attempt ${String(attempt)}`).toBe(409);
    }
    fixturePromo.define("SPRING10", {
      definitionId: randomUUID(),
      revision: 1,
      benefit: { type: "percentage", basisPoints: 1000 },
    });
    expectRetryAfter(await apply(who, "SPRING10"));
    expect((await remove(who)).status).toBe(200);
    // Another cart from the same address still has its own cart budget (the address allows 20).
    expect((await apply(await guestWithCart(), "SPRING10")).status).toBe(200);
  });

  it("refuses the 11th removal on one cart", async () => {
    const who = await guestWithCart();
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      expect((await remove(who)).status, `attempt ${String(attempt)}`).toBe(200);
    }
    expectRetryAfter(await remove(who));
    expect((await apply(who)).status).toBe(409);
  });

  it("keys the cart window by the resolved owner: a new invalid session cookie per call does not reset it", async () => {
    const who = await guestWithCart();
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      who.setCookie(CUSTOMER_SESSION_COOKIE_NAME, generateSessionToken());
      expect((await apply(who)).status, `attempt ${String(attempt)}`).toBe(409);
    }
    who.setCookie(CUSTOMER_SESSION_COOKIE_NAME, generateSessionToken());
    expectRetryAfter(await apply(who));
  });

  it("gives a signed-in customer one cart window across sessions", async () => {
    const account = await createTestCustomer(db, { password: PASSWORD });
    customers.push(account.id);
    const first = new Shopper(running.baseUrl);
    const second = new Shopper(running.baseUrl);
    for (const session of [first, second]) {
      const login = await session.post("/store/account/login", {
        email: account.email,
        password: PASSWORD,
      });
      expect(login.status).toBe(200);
    }
    const { variantId } = await catalog.simple({ price: 1000 });
    expect((await first.post("/store/cart/items", { variantId, quantity: 1 })).status).toBe(200);
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      expect(
        (await apply(attempt % 2 === 0 ? first : second)).status,
        `attempt ${String(attempt)}`,
      ).toBe(409);
    }
    expectRetryAfter(await apply(first));
    expectRetryAfter(await apply(second));
  });

  it("accepts the route under any letter case of /store/cart/ (Express matches paths case-insensitively)", async () => {
    const who = await guestWithCart();
    const applied = await who.request("PUT", "/STORE/CART/promo", { body: { code: "NOPE" } });
    expect(applied.status).toBe(409);
    expect((await who.request("DELETE", "/Store/Cart/promo")).status).toBe(200);
  });

  it("counts the client address too: the 21st apply from one address is refused, and so is a cart there", async () => {
    for (let attempt = 1; attempt <= 20; attempt += 1) {
      // No cookie, no cart: counted by address only.
      expect((await apply(new Shopper(running.baseUrl))).status).not.toBe(429);
    }
    expectRetryAfter(await apply(new Shopper(running.baseUrl)));
    expectRetryAfter(await apply(await guestWithCart()));
    // Removal from the same address is a separate budget.
    expect((await remove(await guestWithCart())).status).toBe(200);
  });

  it("refuses a call from a route outside /store/cart/ (CSRF and no-store depend on the mount point)", async () => {
    const port = running.app.get<CartExtensionPort>(CART_EXTENSION_PORT);
    const response = { cookie: () => undefined, clearCookie: () => undefined };
    for (const path of ["/store/promo", "/store/cartx/promo", "/admin/store/cart/promo"]) {
      await expect(
        port.applyDiscount(
          { request: { headers: {}, path, ip: "203.0.113.9" }, response },
          { source: "promo", code: "SPRING10" },
        ),
        path,
      ).rejects.toThrow(/mounted under \/store\/cart\//);
      await expect(
        port.removeDiscount(
          { request: { headers: {}, path, ip: "203.0.113.9" }, response },
          "promo",
        ),
        path,
      ).rejects.toThrow(/mounted under \/store\/cart\//);
    }
  });

  describe("with the Redis store", () => {
    const redisUrl = requireEnv("REDIS_URL");
    const prefix = `coupon_${randomUUID()}`;
    let shared: RunningApp;

    beforeAll(async () => {
      shared = await startApp({
        adminAuthenticator: "production-default",
        clock,
        enabledFeatures: ["promo"],
        featuresDir: FIXTURE_FEATURES_DIR,
        rateLimitStore: "redis",
        redisUrl,
        rateLimitKeyPrefix: prefix,
      });
    });
    afterAll(async () => {
      await shared.app.close();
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
    });

    it("still removes (and applies) when Redis is gone: the windows fall back per process", async () => {
      const who = await guestWithCart(shared);
      expect((await apply(who)).status).toBe(409);
      shared.app.get(RedisClient).client.disconnect();
      const logger = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      try {
        expect((await remove(who)).status).toBe(200);
        expect((await apply(who)).status).toBe(409);
      } finally {
        logger.mockRestore();
      }
    });
  });
});
