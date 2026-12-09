import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startApp, type RunningApp } from "../test/app.js";
import { CartCatalog } from "../test/cart-fixtures.js";
import type { CartResult } from "../test/cart-helpers.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { FakeClock } from "../test/fake-clock.js";
import { ensureMigrated } from "../test/migrate.js";
import { PlacedOrders } from "../test/order-fixtures.js";
import { checkoutAs, checkoutBody } from "../test/order-http.js";
import { Shopper } from "../test/shopper.js";

const START = new Date("2041-05-01T08:00:00.000Z");
const PRICE = 1_000;

/**
 * The checkout and the variant's own order limit (ADR 0072): every line above its limit is refused in one
 * `409 checkout_refused` (`lines.N`, `quantity_limit`) with nothing written; a line exactly at its limit is ordered.
 */
describe("checkout: per-variant order limit (ADR 0072, real app, real Postgres)", () => {
  const clock = new FakeClock(START);
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const catalog = new CartCatalog(pool);
  const placedOrders = new PlacedOrders(pool);
  let running: RunningApp;
  let shopper: Shopper;

  const add = (variantId: string, quantity: number) =>
    shopper.post<CartResult>("/store/cart/items", { variantId, quantity });
  const stocked = (maxOrderQuantity: number | null) =>
    catalog.simple({ trackInventory: true, onHand: 100, price: PRICE, maxOrderQuantity });

  async function ordersOf(email: string): Promise<number> {
    const { rows } = await pool.query<{ count: number }>(
      "select count(*)::int as count from sales_order where email = $1",
      [email],
    );
    return rows[0]?.count ?? -1;
  }

  async function reservationsOf(variantIds: readonly string[]): Promise<number> {
    const { rows } = await pool.query<{ count: number }>(
      "select count(*)::int as count from reservation where variant_id = any($1::uuid[])",
      [variantIds],
    );
    return rows[0]?.count ?? -1;
  }

  beforeAll(async () => {
    await ensureMigrated();
    running = await startApp({
      adminAuthenticator: "production-default",
      clock,
      rateLimits: { checkout: { maxAttempts: 1000, windowMinutes: 10 } },
    });
    await catalog.init();
  });

  beforeEach(() => {
    clock.advanceMinutes(11);
    shopper = new Shopper(running.baseUrl);
  });

  afterEach(async () => {
    await placedOrders.cleanup();
  });

  afterAll(async () => {
    await running.app.close();
    await catalog.cleanup();
    await pool.end();
  });

  it("refuses every over-limit line in one checkout_refused, writing no order and no reservation", async () => {
    const first = await stocked(null);
    const fine = await stocked(5);
    const third = await stocked(null);
    await add(first.variantId, 4);
    await add(fine.variantId, 5);
    await add(third.variantId, 6);
    // The admin lowers two limits after the lines were added.
    await catalog.setMaxOrderQuantity(first.variantId, 2);
    await catalog.setMaxOrderQuantity(third.variantId, 3);
    const email = `limit-${randomUUID()}@example.test`;

    const refused = await checkoutAs(shopper, checkoutBody(15 * PRICE, { email }));
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body).toMatchObject({
      code: "checkout_refused",
      errors: [
        { path: "lines.0", code: "quantity_limit" },
        { path: "lines.2", code: "quantity_limit" },
      ],
    });
    expect(refused.body.errors).toHaveLength(2);
    expect(await ordersOf(email)).toBe(0);
    expect(await reservationsOf([first.variantId, fine.variantId, third.variantId])).toBe(0);
    // The cart is untouched: the shopper lowers the lines.
    const cart = (await shopper.get<CartResult>("/store/cart")).body;
    expect(cart.lines.map((line) => line.quantity)).toEqual([4, 5, 6]);
  });

  it("orders a line exactly at its limit", async () => {
    const product = await stocked(3);
    await add(product.variantId, 3);
    const email = `limit-${randomUUID()}@example.test`;
    const placed = await checkoutAs(shopper, checkoutBody(3 * PRICE, { email }));
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    placedOrders.track(placed.body.order?.number ?? "");
    expect(await ordersOf(email)).toBe(1);
  });

  it("orders once the shopper lowers the over-limit line to the limit", async () => {
    const product = await stocked(null);
    await add(product.variantId, 4);
    await catalog.setMaxOrderQuantity(product.variantId, 2);
    expect((await checkoutAs(shopper, checkoutBody(4 * PRICE))).body).toMatchObject({
      code: "checkout_refused",
      errors: [{ path: "lines.0", code: "quantity_limit" }],
    });
    const lowered = await shopper.patch<CartResult>(`/store/cart/items/${product.variantId}`, {
      quantity: 2,
    });
    expect(lowered.status).toBe(200);
    const placed = await checkoutAs(shopper, checkoutBody(2 * PRICE));
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    placedOrders.track(placed.body.order?.number ?? "");
  });
});
