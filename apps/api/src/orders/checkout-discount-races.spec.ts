import { randomUUID } from "node:crypto";
import { reservationExpiresAt } from "@fluxkit/core";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { startApp, type RunningApp } from "../test/app.js";
import { CartCatalog } from "../test/cart-fixtures.js";
import type { CartResult } from "../test/cart-helpers.js";
import { createTestCustomer, deleteTestCustomers } from "../test/customer-fixtures.js";
import { cleanupOrders, definePromo, money, snapshotOrdersOf } from "../test/discount-checkout.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { FakeClock } from "../test/fake-clock.js";
import { fixturePromo, fixturePromoLockKey } from "../test/fixtures/features/promo/index.js";
import { ensureMigrated } from "../test/migrate.js";
import { FIXTURE_FEATURES_DIR } from "../test/notebook-feature.js";
import { insertDiscountedOrder } from "../test/order-discount-rows.js";
import { checkoutAs, checkoutBody, orderRow, reservationsOfOrder } from "../test/order-http.js";
import { Shopper } from "../test/shopper.js";

const START = new Date("2044-05-01T08:00:00.000Z");
const PASSWORD = "correct horse battery staple";
const TTL_MINUTES = 45;
const MINUTE = 60_000;

/**
 * Discounts plan 6.1 (steps 1, 4, 5), 6.2 and 6.3, PR 2 stage A3: last-use contention (two independent carts; the same
 * customer), the use count after the definition lock, the placement clock after that lock, and the replay of a request
 * with a code (only for the original principal and cart, whatever happened to the cart, the definition or the feature).
 */
describe("discounted checkout: contention, clock after lock and replay (real Postgres)", () => {
  const clock = new FakeClock(START);
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const catalog = new CartCatalog(pool);
  const orderIds: string[] = [];
  const customers: string[] = [];
  let running: RunningApp;
  let off: RunningApp;
  let db: Database;

  const digitalBody = (total: number, code: string, discount: number) =>
    checkoutBody(total, {
      shippingAddress: undefined,
      discountCode: code,
      expectedDiscountTotal: money(discount),
    });

  async function track<T extends Awaited<ReturnType<typeof checkoutAs>>>(result: T): Promise<T> {
    if (result.status === 201 && result.body.order !== undefined) {
      orderIds.push((await orderRow(pool, result.body.order.number)).id);
    }
    return result;
  }

  /** A guest with one digital line of 1000 and `code` applied. */
  async function shopperWith(code: string, app: RunningApp = running): Promise<Shopper> {
    const who = new Shopper(app.baseUrl);
    const { variantId } = await catalog.simple({ price: 1000, digital: true });
    expect(
      (await who.post<CartResult>("/store/cart/items", { variantId, quantity: 1 })).status,
    ).toBe(200);
    const applied = await who.request<CartResult>("PUT", "/store/cart/promo", { body: { code } });
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    return who;
  }

  const held: (() => Promise<void>)[] = [];

  /**
   * Holds the fixture adjuster's definition lock of `code` on a connection of the test until `release` (or the end of the
   * test, so a failing test never leaves a checkout waiting).
   */
  async function holdDefinitionLock(code: string): Promise<() => Promise<void>> {
    const client = await pool.connect();
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [fixturePromoLockKey(code)]);
    let open = true;
    const release = async () => {
      if (!open) return;
      open = false;
      await client.query("commit");
      client.release();
    };
    held.push(release);
    return release;
  }

  async function waitForLockWaiters(count: number): Promise<void> {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const waiting = await pool.query<{ count: string }>(
        `select count(*) as count from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()`,
      );
      if (Number(waiting.rows[0]?.count) >= count) return;
      if (Date.now() > deadline) throw new Error(`fewer than ${String(count)} checkouts waited`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  beforeAll(async () => {
    await ensureMigrated();
    const options = {
      clock,
      orderPaymentTtlMinutes: TTL_MINUTES,
      rateLimits: { checkout: { maxAttempts: 1000, windowMinutes: 10 } },
    };
    running = await startApp({
      ...options,
      enabledFeatures: ["promo"],
      featuresDir: FIXTURE_FEATURES_DIR,
    });
    off = await startApp(options);
    db = running.app.get<Database>(DRIZZLE);
    await catalog.init();
  });
  beforeEach(() => {
    clock.advanceMinutes(11);
    fixturePromo.reset();
  });
  afterEach(async () => {
    for (const release of held.splice(0)) await release();
    await cleanupOrders(pool, orderIds.splice(0));
    await deleteTestCustomers(db, customers.splice(0));
  });
  afterAll(async () => {
    await running.app.close();
    await off.app.close();
    await catalog.cleanup();
    await pool.end();
  });

  describe("the last use", () => {
    it("two independent carts race for it: exactly one order, the other gets discount_unavailable", async () => {
      const definition = definePromo("LASTONE", {
        limits: { totalUses: 1, usesPerCustomer: null },
      });
      const first = await shopperWith("LASTONE");
      const second = await shopperWith("LASTONE");
      const release = await holdDefinitionLock("LASTONE");
      const racing = Promise.all(
        [first, second].map(async (who) =>
          track(await checkoutAs(who, digitalBody(900, "LASTONE", -100))),
        ),
      );
      await waitForLockWaiters(2);
      await release();
      const answers = await racing;
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
      expect(answers.find((answer) => answer.status === 409)?.body).toMatchObject({
        code: "discount_unavailable",
        cart: { discount: { code: "LASTONE", status: "invalid" } },
      });
      expect(await snapshotOrdersOf(pool, definition.definitionId)).toHaveLength(1);
    });

    it("the same customer: a use committed while the checkout waits for the lock is counted after it", async () => {
      const definition = definePromo("ONEEACH", {
        limits: { totalUses: null, usesPerCustomer: 1 },
      });
      const account = await createTestCustomer(db, { password: PASSWORD });
      customers.push(account.id);
      const who = new Shopper(running.baseUrl);
      expect(
        (await who.post("/store/account/login", { email: account.email, password: PASSWORD }))
          .status,
      ).toBe(200);
      const { variantId } = await catalog.simple({ price: 1000, digital: true });
      await who.post("/store/cart/items", { variantId, quantity: 1 });
      expect(
        (await who.request("PUT", "/store/cart/promo", { body: { code: "ONEEACH" } })).status,
      ).toBe(200);
      const release = await holdDefinitionLock("ONEEACH");
      const waiting = checkoutAs(who, digitalBody(900, "ONEEACH", -100));
      await waitForLockWaiters(1);
      // The customer's other placement commits its use first (READ COMMITTED: the count after the lock sees it).
      const other = await insertDiscountedOrder(pool, {
        source: "promo",
        sourceId: definition.definitionId,
        customerId: account.id,
      });
      orderIds.push(other.orderId);
      await release();
      const answer = await track(await waiting);
      expect(answer.status).toBe(409);
      expect(answer.body.code).toBe("discount_unavailable");
      expect(await snapshotOrdersOf(pool, definition.definitionId)).toHaveLength(1);
    });

    it("a use released by an unpaid cancellation is free again (owner answer 1A)", async () => {
      definePromo("AGAIN", { limits: { totalUses: 1, usesPerCustomer: null } });
      const first = await shopperWith("AGAIN");
      // Applied while the use is free (the cart apply refuses a spent code; the selection then stays, shown invalid).
      const second = await shopperWith("AGAIN");
      const placed = await track(await checkoutAs(first, digitalBody(900, "AGAIN", -100)));
      expect(placed.status).toBe(201);
      const refused = await checkoutAs(second, digitalBody(900, "AGAIN", -100));
      expect(refused.body.code).toBe("discount_unavailable");
      const cancelled = await first.post("/store/orders/cancel", {
        number: placed.body.order?.number,
        accessToken: placed.body.accessToken,
      });
      expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
      const again = await track(await checkoutAs(second, digitalBody(900, "AGAIN", -100)));
      expect(again.status, JSON.stringify(again.body)).toBe(201);
    });
  });

  it("samples the placement clock after the definition lock: no TTL is consumed while waiting", async () => {
    definePromo("SLOWLOCK");
    const who = new Shopper(running.baseUrl);
    const { variantId } = await catalog.simple({
      price: 1000,
      digital: true,
      trackInventory: true,
      onHand: 5,
    });
    await who.post("/store/cart/items", { variantId, quantity: 1 });
    await who.request("PUT", "/store/cart/promo", { body: { code: "SLOWLOCK" } });
    const release = await holdDefinitionLock("SLOWLOCK");
    const before = clock.now();
    const waiting = checkoutAs(who, digitalBody(900, "SLOWLOCK", -100));
    await waitForLockWaiters(1);
    clock.advanceMinutes(30);
    const afterWait = clock.now();
    await release();
    const answer = await track(await waiting);
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    const order = await orderRow(pool, answer.body.order?.number ?? "");
    expect(order.placed_at).toEqual(afterWait);
    expect(order.placed_at.getTime()).toBeGreaterThan(before.getTime());
    expect(order.expires_at.getTime()).toBe(afterWait.getTime() + TTL_MINUTES * MINUTE);
    const [reservation] = await reservationsOfOrder(pool, order.id);
    expect(reservation?.expires_at).toEqual(reservationExpiresAt(order.expires_at));
  });

  describe("replay (plan 6.3)", () => {
    it("replays a request with a code after the cart, the selection and the definition changed and with the feature off", async () => {
      const definition = definePromo("REPLAY10");
      const who = await shopperWith("REPLAY10");
      const key = randomUUID();
      const body = digitalBody(900, "REPLAY10", -100);
      const first = await track(await checkoutAs(who, body, key));
      expect(first.status, JSON.stringify(first.body)).toBe(201);
      const placementCalls = () =>
        fixturePromo.calls().filter((call) => call.purpose === "placement").length;
      const callsAfterPlacement = placementCalls();

      fixturePromo.define("REPLAY10", {
        ...definition,
        revision: 2,
        benefit: { type: "percentage", basisPoints: 5000 },
      });
      const changedDefinition = await checkoutAs(who, body, key);
      expect(changedDefinition.status).toBe(200);
      expect(changedDefinition.body).toEqual(first.body);
      fixturePromo.remove("REPLAY10");
      expect((await checkoutAs(who, body, key)).body).toEqual(first.body);
      const offShopper = new Shopper(off.baseUrl);
      offShopper.setCookie("fluxkit_cart", who.cookie("fluxkit_cart") ?? "");
      const featureOff = await checkoutAs(offShopper, body, key);
      expect(featureOff.status).toBe(200);
      expect(featureOff.body).toEqual(first.body);
      // A replay never asks the adjuster: no live lookup, clock or count.
      expect(placementCalls()).toBe(callsAfterPlacement);
      expect(await snapshotOrdersOf(pool, definition.definitionId)).toHaveLength(1);
    });

    it("refuses another principal, a changed code and a changed total with idempotency_key_reused", async () => {
      definePromo("REPLAY20");
      definePromo("OTHER20");
      const who = await shopperWith("REPLAY20");
      const key = randomUUID();
      const body = digitalBody(900, "REPLAY20", -100);
      expect((await track(await checkoutAs(who, body, key))).status).toBe(201);
      const stranger = new Shopper(running.baseUrl);
      for (const [shopper, changed] of [
        [stranger, body],
        [who, { ...body, discountCode: "OTHER20" }],
        [who, { ...body, expectedDiscountTotal: money(-101) }],
        [who, { ...body, expectedTotal: money(901) }],
        [who, { ...body, discountCode: undefined, expectedDiscountTotal: undefined }],
      ] as const) {
        const answer = await checkoutAs(shopper, changed, key);
        expect(answer.status).toBe(409);
        expect(answer.body.code).toBe("idempotency_key_reused");
      }
    });

    it("a code-free request replays byte for byte (version 2)", async () => {
      const who = new Shopper(running.baseUrl);
      const { variantId } = await catalog.simple({ price: 1000, digital: true });
      await who.post("/store/cart/items", { variantId, quantity: 1 });
      const key = randomUUID();
      const body = checkoutBody(1000, { shippingAddress: undefined });
      const first = await track(await checkoutAs(who, body, key));
      expect(first.status).toBe(201);
      const replayed = await checkoutAs(who, body, key);
      expect(replayed.status).toBe(200);
      expect(JSON.stringify(replayed.body)).toBe(JSON.stringify(first.body));
    });
  });
});
