import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { startApp, type RunningApp } from "../app.js";
import { CartCatalog } from "../cart-fixtures.js";
import type { CartResult } from "../cart-helpers.js";
import { createTestCustomer, deleteTestCustomers } from "../customer-fixtures.js";
import { cleanupOrders, money } from "../discount-checkout.js";
import { requireTestDatabaseUrl } from "../env.js";
import { FakeClock } from "../fake-clock.js";
import { ensureMigrated } from "../migrate.js";
import { insertDiscountedOrder } from "../order-discount-rows.js";
import { checkoutAs, checkoutBody, orderRow } from "../order-http.js";
import { Shopper } from "../shopper.js";
import {
  COUPONS_MIGRATIONS,
  couponCode,
  insertCoupon,
  type CouponRowsInput,
} from "./coupons-world.js";

const START = new Date("2045-09-01T08:00:00.000Z");
const PASSWORD = "correct horse battery staple";
const ROUTE = "/store/cart/coupon";
const GENEROUS = { maxAttempts: 10_000, windowMinutes: 10 };

/**
 * Discounts plan 6.1 steps 3 to 5, 6.2 and owner answers 1A and 4A, with real coupon rows (PR 3, C1): the host's use lock
 * (`serializeDiscountUses`, taken after the coupon row's SHARE lock) serializes the last use across independent carts, so
 * the second placement's count sees the first one's use, and a use the same customer commits while their checkout waits is
 * counted by it; a per-customer limit refuses guests,
 * and an unpaid cancellation frees its use. The counts themselves are the host's (core order history).
 */
describe("coupon use limits in the API (real Postgres)", () => {
  const clock = new FakeClock(START);
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const catalog = new CartCatalog(pool);
  const orderIds: string[] = [];
  const customers: string[] = [];
  const held: (() => Promise<void>)[] = [];
  let running: RunningApp;
  let db: Database;

  const digitalBody = (total: number, code: string, discount: number) =>
    checkoutBody(total, {
      shippingAddress: undefined,
      discountCode: code,
      expectedDiscountTotal: money(discount),
    });

  async function coupon(input: Omit<CouponRowsInput, "code">) {
    const code = couponCode("L");
    return { code, id: await insertCoupon(pool, { code, ...input }) };
  }

  async function track<T extends Awaited<ReturnType<typeof checkoutAs>>>(result: T): Promise<T> {
    if (result.status === 201 && result.body.order !== undefined) {
      orderIds.push((await orderRow(pool, result.body.order.number)).id);
    }
    return result;
  }

  async function snapshotCount(couponId: string): Promise<number> {
    const result = await pool.query<{ count: number }>(
      "select count(*)::int as count from order_discount where source = 'coupons' and source_id = $1",
      [couponId],
    );
    return result.rows[0]?.count ?? -1;
  }

  /** A shopper (a fresh guest unless given) with one digital line of 1000 and `code` applied. */
  async function shopperWith(code: string, who = new Shopper(running.baseUrl)): Promise<Shopper> {
    const { variantId } = await catalog.simple({ price: 1000, digital: true });
    expect(
      (await who.post<CartResult>("/store/cart/items", { variantId, quantity: 1 })).status,
    ).toBe(200);
    const applied = await who.request<CartResult>("PUT", ROUTE, { body: { code } });
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    return who;
  }

  async function signedIn(): Promise<Shopper> {
    const account = await createTestCustomer(db, { password: PASSWORD });
    customers.push(account.id);
    const who = new Shopper(running.baseUrl);
    const login = await who.post("/store/account/login", {
      email: account.email,
      password: PASSWORD,
    });
    expect(login.status).toBe(200);
    return who;
  }

  /**
   * Holds an admin-style `FOR UPDATE` on the coupon row on a connection of the test until `release` (or the end of the
   * test): a gate that makes both placements wait at their coupon lookup, so they reach the use lock together.
   */
  async function holdCouponLock(couponId: string): Promise<() => Promise<void>> {
    const client = await pool.connect();
    await client.query("begin");
    await client.query("select id from coupon where id = $1 for update", [couponId]);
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
    await ensureMigrated([COUPONS_MIGRATIONS]);
    running = await startApp({
      clock,
      enabledFeatures: ["coupons"],
      rateLimits: {
        checkout: GENEROUS,
        couponApply: GENEROUS,
        couponApplyCart: GENEROUS,
        login: GENEROUS,
      },
    });
    db = running.app.get<Database>(DRIZZLE);
    await catalog.init();
  });
  beforeEach(() => {
    clock.advanceMinutes(11);
  });
  afterEach(async () => {
    for (const release of held.splice(0)) await release();
    await cleanupOrders(pool, orderIds.splice(0));
    await deleteTestCustomers(db, customers.splice(0));
  });
  afterAll(async () => {
    await running.app.close();
    await catalog.cleanup();
    await pool.end();
    await ensureMigrated();
  });

  it("the last use, two independent carts: the host's use lock serializes their counts, exactly one order", async () => {
    const { code, id } = await coupon({ totalLimit: 1 });
    const first = await shopperWith(code);
    const second = await shopperWith(code);
    const release = await holdCouponLock(id);
    const racing = Promise.all(
      [first, second].map(async (who) =>
        track(await checkoutAs(who, digitalBody(900, code, -100))),
      ),
    );
    // Both placements wait at the coupon lookup (FOR SHARE against the gate's FOR UPDATE), after their cart and catalog
    // locks; released together, they share the row and serialize on the host's use lock, whose count sees the first use.
    await waitForLockWaiters(2);
    await release();
    const answers = await racing;
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
    expect(answers.find((answer) => answer.status === 409)?.body).toMatchObject({
      code: "discount_unavailable",
      cart: { discount: { source: "coupons", code, status: "invalid" } },
    });
    expect(await snapshotCount(id)).toBe(1);
    // Spent: a new apply is refused as well.
    const third = new Shopper(running.baseUrl);
    const { variantId } = await catalog.simple({ price: 1000, digital: true });
    await third.post("/store/cart/items", { variantId, quantity: 1 });
    expect((await third.request("PUT", ROUTE, { body: { code } })).status).toBe(409);
  });

  it("a per-customer limit: refused for a guest (owner answer 4A), one use per signed-in customer", async () => {
    const { code, id } = await coupon({ perCustomerLimit: 1 });
    const guest = new Shopper(running.baseUrl);
    const { variantId } = await catalog.simple({ price: 1000, digital: true });
    await guest.post("/store/cart/items", { variantId, quantity: 1 });
    const refused = await guest.request<CartResult>("PUT", ROUTE, { body: { code } });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "discount_unavailable" });

    const customer = await shopperWith(code, await signedIn());
    const placed = await track(await checkoutAs(customer, digitalBody(900, code, -100)));
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    // The same customer again: the use is counted, so the code no longer applies to their next cart.
    const next = await catalog.simple({ price: 1000, digital: true });
    await customer.post("/store/cart/items", { variantId: next.variantId, quantity: 1 });
    const second = await customer.request<CartResult>("PUT", ROUTE, { body: { code } });
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ code: "discount_unavailable" });
    // Another customer still has their own use.
    const other = await shopperWith(code, await signedIn());
    expect((await track(await checkoutAs(other, digitalBody(900, code, -100)))).status).toBe(201);
    expect(await snapshotCount(id)).toBe(2);
  });

  it("the same customer: a use of theirs committed while the checkout waits on the coupon is counted after it", async () => {
    const { code, id } = await coupon({ perCustomerLimit: 1 });
    const account = await createTestCustomer(db, { password: PASSWORD });
    customers.push(account.id);
    const who = new Shopper(running.baseUrl);
    expect(
      (await who.post("/store/account/login", { email: account.email, password: PASSWORD })).status,
    ).toBe(200);
    await shopperWith(code, who);
    const release = await holdCouponLock(id);
    const waiting = checkoutAs(who, digitalBody(900, code, -100));
    await waitForLockWaiters(1);
    // The customer's other placement (another session) commits its use first; READ COMMITTED: the count after the
    // coupon and use locks sees it.
    const other = await insertDiscountedOrder(pool, {
      source: "coupons",
      sourceId: id,
      customerId: account.id,
    });
    orderIds.push(other.orderId);
    await release();
    const answer = await track(await waiting);
    expect(answer.status, JSON.stringify(answer.body)).toBe(409);
    expect(answer.body).toMatchObject({ code: "discount_unavailable" });
    expect(await snapshotCount(id)).toBe(1);
  });

  it("an unpaid cancellation frees its use (owner answer 1A)", async () => {
    const { code, id } = await coupon({ totalLimit: 1 });
    const first = await shopperWith(code);
    const second = await shopperWith(code);
    const placed = await track(await checkoutAs(first, digitalBody(900, code, -100)));
    expect(placed.status).toBe(201);
    const refused = await checkoutAs(second, digitalBody(900, code, -100));
    expect(refused.body.code).toBe("discount_unavailable");
    const cancelled = await first.post("/store/orders/cancel", {
      number: placed.body.order?.number,
      accessToken: placed.body.accessToken,
    });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    const again = await track(await checkoutAs(second, digitalBody(900, code, -100)));
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    // Both snapshots stay as history; only one of them is a use.
    expect(await snapshotCount(id)).toBe(2);
  });
});
