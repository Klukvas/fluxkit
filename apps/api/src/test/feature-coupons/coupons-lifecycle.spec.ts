import { randomUUID } from "node:crypto";
import { reservationExpiresAt } from "@fluxkit/core";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { OrdersService } from "../../orders/orders.service.js";
import { startApp, type RunningApp } from "../app.js";
import { CartCatalog } from "../cart-fixtures.js";
import type { CartResult } from "../cart-helpers.js";
import { cleanupOrders, discountRowsOf, money } from "../discount-checkout.js";
import { requireTestDatabaseUrl } from "../env.js";
import { FakeClock } from "../fake-clock.js";
import { CATEGORY_TREE_LOCK_KEY } from "../../catalog/admin/categories/categories.repository.js";
import { ensureMigrated } from "../migrate.js";
import { checkoutAs, checkoutBody, orderRow, reservationsOfOrder } from "../order-http.js";
import { Shopper } from "../shopper.js";
import {
  COUPONS_MIGRATIONS,
  CouponCategories,
  couponCode,
  insertCoupon,
  type CouponRowsInput,
} from "./coupons-world.js";

const START = new Date("2045-11-01T08:00:00.000Z");
const MINUTE = 60_000;
const TTL_MINUTES = 45;
const ROUTE = "/store/cart/coupon";
const GENEROUS = { maxAttempts: 10_000, windowMinutes: 10 };

/**
 * Discounts plan 13, PR 3 acceptance items with real coupon rows (the same items are proven with the fixture adjuster in
 * PR 2's `apps/api/src/orders/*discount*.spec.ts`): the placement clock and TTL are sampled after the coupon-lock wait; a
 * rolled-back placement leaves no snapshot and takes no use; a paid cancellation keeps its use; a category move in progress
 * (the tree lock) makes a category-scoped placement wait and price on the moved tree; the percentage's single rounding and
 * remainder allocation across equal lines.
 */
describe("coupon lifecycle at checkout (real Postgres)", () => {
  const clock = new FakeClock(START);
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const catalog = new CartCatalog(pool);
  const categories = new CouponCategories(pool);
  const orderIds: string[] = [];
  const held: (() => Promise<void>)[] = [];
  let running: RunningApp;

  async function coupon(input: Omit<CouponRowsInput, "code"> = {}) {
    const code = couponCode("F");
    return { code, id: await insertCoupon(pool, { code, ...input }) };
  }

  async function cartWith(
    code: string,
    lines: { price: number; quantity?: number; onHand?: number }[],
  ): Promise<Shopper> {
    const who = new Shopper(running.baseUrl);
    for (const line of lines) {
      const { variantId } = await catalog.simple({
        price: line.price,
        digital: true,
        ...(line.onHand === undefined ? {} : { trackInventory: true, onHand: line.onHand }),
      });
      expect(
        (
          await who.post<CartResult>("/store/cart/items", {
            variantId,
            quantity: line.quantity ?? 1,
          })
        ).status,
      ).toBe(200);
    }
    const applied = await who.request<CartResult>("PUT", ROUTE, { body: { code } });
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    return who;
  }

  const digitalBody = (total: number, code: string, discount: number) =>
    checkoutBody(total, {
      shippingAddress: undefined,
      discountCode: code,
      expectedDiscountTotal: money(discount),
    });

  async function place(who: Shopper, body: Record<string, unknown>) {
    const result = await checkoutAs(who, body, randomUUID());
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

  /** An admin-style `FOR UPDATE` on the coupon row, held until released. */
  async function holdCoupon(couponId: string): Promise<() => Promise<void>> {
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

  async function waitForCouponWaiter(): Promise<void> {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const waiting = await pool.query<{ count: string }>(
        `select count(*) as count from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'
            and query ilike '%from coupon where code%for share%'`,
      );
      if (Number(waiting.rows[0]?.count) >= 1) return;
      if (Date.now() > deadline) throw new Error("the placement did not wait for the coupon row");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  beforeAll(async () => {
    await ensureMigrated([COUPONS_MIGRATIONS]);
    running = await startApp({
      clock,
      enabledFeatures: ["coupons"],
      orderPaymentTtlMinutes: TTL_MINUTES,
      rateLimits: { checkout: GENEROUS, couponApply: GENEROUS, couponApplyCart: GENEROUS },
    });
    await catalog.init();
  });
  beforeEach(() => {
    clock.advanceMinutes(11);
  });
  afterEach(async () => {
    for (const release of held.splice(0)) await release();
    await cleanupOrders(pool, orderIds.splice(0));
  });
  afterAll(async () => {
    await running.app.close();
    await catalog.cleanup();
    await categories.cleanup();
    await pool.end();
    await ensureMigrated();
  });

  it("samples the placement clock after the coupon-lock wait: no TTL is spent waiting", async () => {
    const { code, id } = await coupon();
    const who = await cartWith(code, [{ price: 1000, onHand: 5 }]);
    const release = await holdCoupon(id);
    const before = clock.now();
    const waiting = place(who, digitalBody(900, code, -100));
    await waitForCouponWaiter();
    clock.advanceMinutes(30);
    const afterWait = clock.now();
    await release();
    const answer = await waiting;
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    const order = await orderRow(pool, answer.body.order?.number ?? "");
    expect(order.placed_at).toEqual(afterWait);
    expect(order.placed_at.getTime()).toBeGreaterThan(before.getTime());
    expect(order.expires_at.getTime()).toBe(afterWait.getTime() + TTL_MINUTES * MINUTE);
    const [reservation] = await reservationsOfOrder(pool, order.id);
    expect(reservation?.expires_at).toEqual(reservationExpiresAt(order.expires_at));
  });

  it("a placement rolled back after the order insert (stock) leaves no snapshot and takes no use", async () => {
    const { code, id } = await coupon({ totalLimit: 1 });
    const scarce = await cartWith(code, [{ price: 1000, quantity: 2, onHand: 1 }]);
    const refused = await place(scarce, digitalBody(1800, code, -200));
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("checkout_refused");
    expect(await snapshotCount(id)).toBe(0);
    // The only use is still free.
    const other = await cartWith(code, [{ price: 1000 }]);
    expect((await place(other, digitalBody(900, code, -100))).status).toBe(201);
    expect(await snapshotCount(id)).toBe(1);
  });

  it("a paid cancellation keeps its use (owner answer 1A): the last use stays taken", async () => {
    const { code, id } = await coupon({ totalLimit: 1 });
    const first = await place(
      await cartWith(code, [{ price: 1000 }]),
      digitalBody(900, code, -100),
    );
    expect(first.status).toBe(201);
    const orders = running.app.get(OrdersService);
    const orderId = (await orderRow(pool, first.body.order?.number ?? "")).id;
    const paid = await orders.markPaid(orderId, {
      amount: money(900),
      providerReference: `manual-${randomUUID()}`,
      source: "manual",
    });
    expect(paid.ok, JSON.stringify(paid)).toBe(true);
    const cancelled = await orders.cancelAsAdmin(orderId, null, "Customer asked");
    expect(cancelled.ok, JSON.stringify(cancelled)).toBe(true);
    const who = new Shopper(running.baseUrl);
    const { variantId } = await catalog.simple({ price: 1000, digital: true });
    await who.post("/store/cart/items", { variantId, quantity: 1 });
    const refused = await who.request<CartResult>("PUT", ROUTE, { body: { code } });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "discount_unavailable" });
    expect(await snapshotCount(id)).toBe(1);
  });

  it("a category move holding the tree lock: the category-scoped placement waits and is priced on the moved tree", async () => {
    const parent = await categories.create();
    const child = await categories.create(parent);
    const { code, id } = await coupon({ scope: "category", targets: [parent] });
    const who = new Shopper(running.baseUrl);
    const { productId, variantId } = await catalog.simple({ price: 1000, digital: true });
    await categories.assign(productId, child);
    await who.post("/store/cart/items", { variantId, quantity: 1 });
    const applied = await who.request<CartResult>("PUT", ROUTE, { body: { code } });
    expect(applied.body).toMatchObject({ discountTotal: money(-100) });

    // An admin move of the child out of the targeted parent, in progress: the tree lock exclusive, the row moved.
    const mover = await pool.connect();
    let open = true;
    try {
      await mover.query("begin");
      await mover.query("select pg_advisory_xact_lock($1)", [CATEGORY_TREE_LOCK_KEY]);
      await mover.query("update category set parent_id = null where id = $1", [child]);
      const waiting = place(who, digitalBody(900, code, -100));
      const deadline = Date.now() + 5_000;
      for (;;) {
        const waiters = await pool.query<{ count: string }>(
          `select count(*) as count from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
              and query ilike '%pg_advisory_xact_lock_shared%'`,
        );
        if (Number(waiters.rows[0]?.count) >= 1) break;
        if (Date.now() > deadline)
          throw new Error("the placement did not wait for the category tree");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await mover.query("commit");
      open = false;
      // Priced after the move: the product is no longer under the target, so the code gives nothing; no order.
      const answer = await waiting;
      expect(answer.status, JSON.stringify(answer.body)).toBe(409);
      expect(answer.body).toMatchObject({ code: "discount_unavailable" });
      expect(await snapshotCount(id)).toBe(0);
    } finally {
      if (open) await mover.query("rollback");
      mover.release();
    }
  });

  it("15 % of three lines of 333: one rounding (149.85 -> 150), allocated 50 + 50 + 50", async () => {
    const { code, id } = await coupon({ basisPoints: 1500 });
    const who = await cartWith(code, [{ price: 333 }, { price: 333 }, { price: 333 }]);
    const placed = await place(who, digitalBody(849, code, -150));
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    const rows = await discountRowsOf(pool, orderIds.at(-1) ?? "");
    expect(rows.order).toMatchObject({
      subtotal_amount: "999",
      discount_total: "-150",
      total_amount: "849",
    });
    expect(rows.items.map((item) => item.discount_amount)).toEqual(["50", "50", "50"]);
    expect(rows.snapshots).toMatchObject([
      { source_id: id, merchandise_amount: "150", basis_points: 1500 },
    ]);
  });
});
