import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startApp, type RunningApp } from "../test/app.js";
import { CartCatalog } from "../test/cart-fixtures.js";
import { cleanupOrders, definePromo, discountRowsOf, money } from "../test/discount-checkout.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { FakeClock } from "../test/fake-clock.js";
import {
  fixturePromo,
  type FixturePromoDefinition,
} from "../test/fixtures/features/promo/index.js";
import { ensureMigrated } from "../test/migrate.js";
import { FIXTURE_FEATURES_DIR } from "../test/notebook-feature.js";
import { checkoutAs, checkoutBody, orderRow } from "../test/order-http.js";
import { Shopper } from "../test/shopper.js";
import { OrdersService } from "./orders.service.js";

const START = new Date("2044-07-01T08:00:00.000Z");
const MINUTE = 60_000;

interface Placed {
  readonly id: string;
  readonly number: string;
  readonly accessToken: string;
  readonly total: number;
}

/**
 * Discounts plan 6.2 and 9 (events), owner answer 1A, PR 2 stage A3: an UNPAID cancellation or expiry of an order with a
 * discount snapshot writes `discount.released` in the transaction of the transition (its use no longer counts); a paid
 * cancellation keeps the use and writes nothing; an order without a snapshot never writes it.
 */
describe("discount.released on unpaid cancellation and expiry (real Postgres)", () => {
  const clock = new FakeClock(START);
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const catalog = new CartCatalog(pool);
  const orderIds: string[] = [];
  let running: RunningApp;
  let orders: OrdersService;

  /** A guest order of one digital line of 1000 with `code` (10% when defined), placed through the real checkout. */
  async function placeWith(code: string | null): Promise<Placed> {
    const who = new Shopper(running.baseUrl);
    const { variantId } = await catalog.simple({ price: 1000, digital: true });
    await who.post("/store/cart/items", { variantId, quantity: 1 });
    if (code !== null) {
      expect((await who.request("PUT", "/store/cart/promo", { body: { code } })).status).toBe(200);
    }
    const total = code === null ? 1000 : 900;
    const answer = await checkoutAs(
      who,
      checkoutBody(total, {
        shippingAddress: undefined,
        ...(code === null ? {} : { discountCode: code, expectedDiscountTotal: money(-100) }),
      }),
      randomUUID(),
    );
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    const row = await orderRow(pool, answer.body.order?.number ?? "");
    orderIds.push(row.id);
    return { id: row.id, number: row.number, accessToken: answer.body.accessToken ?? "", total };
  }

  async function eventsOf(orderId: string) {
    return (await discountRowsOf(pool, orderId)).events;
  }

  beforeAll(async () => {
    await ensureMigrated();
    running = await startApp({
      clock,
      enabledFeatures: ["promo"],
      featuresDir: FIXTURE_FEATURES_DIR,
      rateLimits: {
        checkout: { maxAttempts: 1000, windowMinutes: 10 },
        guestCancel: { maxAttempts: 1000, windowMinutes: 10 },
      },
    });
    orders = running.app.get(OrdersService);
    await catalog.init();
  });
  let definition: FixturePromoDefinition;
  beforeEach(() => {
    clock.advanceMinutes(11);
    fixturePromo.reset();
    definition = definePromo("RELEASE10");
  });
  afterEach(async () => {
    await cleanupOrders(pool, orderIds.splice(0));
  });
  afterAll(async () => {
    await running.app.close();
    await catalog.cleanup();
    await pool.end();
  });

  it("an unpaid guest cancellation writes discount.released with the snapshot's ids", async () => {
    const placed = await placeWith("RELEASE10");
    const answer = await new Shopper(running.baseUrl).post("/store/orders/cancel", {
      number: placed.number,
      accessToken: placed.accessToken,
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const rows = await discountRowsOf(pool, placed.id);
    expect(rows.events.map((event) => event.type)).toEqual([
      "discount.redeemed",
      "discount.released",
      "order.cancelled",
      "order.placed",
    ]);
    expect(rows.events.find((event) => event.type === "discount.released")).toEqual({
      type: "discount.released",
      payload: {
        orderId: placed.id,
        discountSnapshotId: rows.snapshots[0]?.id,
        discountId: definition.definitionId,
        source: "promo",
      },
    });
  });

  it("the expiry of an unpaid order writes discount.released", async () => {
    const placed = await placeWith("RELEASE10");
    const due = new Date((await orderRow(pool, placed.number)).expires_at.getTime() + MINUTE);
    expect(await orders.expireOne(placed.id, due)).toBe("expired");
    const types = (await eventsOf(placed.id)).map((event) => event.type);
    expect(types).toContain("discount.released");
    expect(types).toContain("order.expired");
  });

  it("a paid cancellation keeps the use: no discount.released, and the use still counts", async () => {
    fixturePromo.define("RELEASE10", {
      ...definition,
      limits: { totalUses: 2, usesPerCustomer: null },
    });
    const placed = await placeWith("RELEASE10");
    const paid = await orders.markPaid(placed.id, {
      amount: money(placed.total),
      providerReference: `manual-${randomUUID()}`,
      source: "manual",
    });
    expect(paid.ok, JSON.stringify(paid)).toBe(true);
    const cancelled = await orders.cancelAsAdmin(placed.id, null, "Customer asked");
    expect(cancelled.ok, JSON.stringify(cancelled)).toBe(true);
    const types = (await eventsOf(placed.id)).map((event) => event.type);
    expect(types).toContain("order.cancelled");
    expect(types).not.toContain("discount.released");
    // Two uses allowed: the paid cancellation holds one, a second placement takes the other, a third is refused.
    await placeWith("RELEASE10");
    const who = new Shopper(running.baseUrl);
    const { variantId } = await catalog.simple({ price: 1000, digital: true });
    await who.post("/store/cart/items", { variantId, quantity: 1 });
    expect(
      (await who.request("PUT", "/store/cart/promo", { body: { code: "RELEASE10" } })).body,
    ).toMatchObject({
      code: "discount_unavailable",
    });
  });

  it("an order without a snapshot (code-free) writes no discount.released when it is cancelled", async () => {
    const placed = await placeWith(null);
    await new Shopper(running.baseUrl).post("/store/orders/cancel", {
      number: placed.number,
      accessToken: placed.accessToken,
    });
    const types = (await eventsOf(placed.id)).map((event) => event.type);
    expect(types).toEqual(["order.cancelled", "order.placed"]);
  });

  it("other transitions (paid) write no discount event", async () => {
    const placed = await placeWith("RELEASE10");
    await orders.markPaid(placed.id, {
      amount: money(placed.total),
      providerReference: `manual-${randomUUID()}`,
      source: "manual",
    });
    expect((await eventsOf(placed.id)).map((event) => event.type)).toEqual([
      "discount.redeemed",
      "order.paid",
      "order.placed",
    ]);
  });
});
