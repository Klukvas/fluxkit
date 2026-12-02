import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { ORDER_READ_PORT, type OrderReadPort } from "@fluxkit/core";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { expireDueOrders } from "../jobs/expire-due-orders.job.js";
import { JobsRepository } from "../jobs/jobs.repository.js";
import type { RunningApp } from "../test/app.js";
import {
  CheckoutCodWorld,
  COD_CAP,
  COD_TTL_HOURS,
  type CodCart,
} from "../test/checkout-cod-world.js";
import { http } from "../test/http.js";
import { orderRow, reservationsOfOrder } from "../test/order-http.js";
import {
  NOVA_POST_TEST_PROVIDER_CODE,
  testShippingProviders,
} from "../test/test-shipping-provider.js";
import { ShippingProviderRegistry } from "../shipping/registry/index.js";
import { OrdersService } from "./orders.service.js";

const HOUR_MS = 3_600_000;
const GRACE_MS = 10 * 60_000;

/**
 * `POST /store/checkout` with `paymentMethod: "cod"` (ADR 0063 §5, §7, PR3a step 4): the same predicate as discovery under
 * the checkout locks, the dispatch deadline snapshot, no payment attempt, replays, the open-order limit, and that switching
 * COD off refuses new COD checkouts while existing COD orders drain. Real Postgres.
 */
describe("COD placement (real Postgres)", () => {
  let world: CheckoutCodWorld;

  beforeAll(async () => {
    world = await CheckoutCodWorld.start();
  });

  afterEach(() => {
    world.carrier().reset();
  });

  afterAll(async () => {
    await world.stop();
  });

  async function ordersOf(email: string): Promise<number> {
    const result = await world.pool.query<{ count: number }>(
      "select count(*)::int as count from sales_order where email = $1",
      [email],
    );
    return result.rows[0]?.count ?? -1;
  }

  async function refused(cart: CodCart, options: Parameters<CheckoutCodWorld["place"]>[1]) {
    const email = `refused-${randomUUID()}@example.test`;
    const result = await world.place(cart, { paymentMethod: "cod", ...options, email });
    expect(result.status, JSON.stringify(result.body)).toBe(409);
    expect(result.body.code).toBe("rule_violation");
    expect(await ordersOf(email)).toBe(0);
    return result.body.rule;
  }

  it("places a COD order: method cod, dispatch deadline placed + TTL, holds + grace, no payment attempt", async () => {
    const order = await world.placeCod([{ quantity: 2, price: 1_500 }]);
    const row = await orderRow(world.pool, order.number);
    expect(row.status).toBe("awaiting_payment");
    expect(row.expires_at.getTime() - row.placed_at.getTime()).toBe(COD_TTL_HOURS * HOUR_MS);
    const holds = await reservationsOfOrder(world.pool, order.id);
    expect(holds).toHaveLength(1);
    expect(holds[0]?.status).toBe("active");
    expect(holds[0]?.expires_at.getTime()).toBe(row.expires_at.getTime() + GRACE_MS);
    const attempts = await world.pool.query("select id from payment where order_id = $1", [
      order.id,
    ]);
    expect(attempts.rows).toHaveLength(0);
    const view = await world.shipments.orders.get(`/admin/orders/${order.id}`);
    expect(view.body.paymentMethod).toBe("cod");
    expect(Number(row.total_amount)).toBe(3_000);
  });

  it("an online order of the same app keeps the payment TTL (30 minutes)", async () => {
    const cart = await world.cart();
    const result = await world.place(cart, { method: world.method.cod, paymentMethod: "fake" });
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    const row = await orderRow(world.pool, result.body.order?.number ?? "");
    expect(row.expires_at.getTime() - row.placed_at.getTime()).toBe(30 * 60_000);
  });

  it("refuses each ineligible COD choice with 409 before any write", async () => {
    expect(await refused(await world.cart(), { method: world.method.plain })).toBe(
      "payment_method_unavailable",
    );
    expect(await refused(await world.cart([{ quantity: 1, digital: true }]), {})).toBe(
      "payment_method_unavailable",
    );
    expect(
      await refused(await world.cart([{ quantity: 1, price: COD_CAP + 1 }]), {
        method: world.method.cod,
      }),
    ).toBe("cod_amount_limit");
    expect(
      await refused(await world.cart([{ quantity: 3, onHand: 2, allowBackorder: true }]), {
        method: world.method.cod,
      }),
    ).toBe("backorder_lines");
    world.carrier().cashOnDelivery = undefined;
    expect(await refused(await world.cart(), { method: world.method.cod })).toBe(
      "payment_method_unavailable",
    );
  });

  it("refuses a stale Nova Post COD method in discovery and placement without a manual fallback", async () => {
    const running = await world.app({
      extraShippingProviders: testShippingProviders({ novaPost: true }),
      extraPaymentProviders: [],
      cashOnDelivery: { enabled: true, maxAmount: COD_CAP },
    });
    const method = await world.shipments.methods.create({
      providerCode: NOVA_POST_TEST_PROVIDER_CODE,
      pricing: { type: "flat", amount: 0 },
      codEnabled: true,
    });
    const cart = await world.cart(undefined, running);
    const discovery = await world.discover(cart.who, method);
    expect(discovery.status).toBe(200);
    expect(discovery.body).toEqual({
      methods: [],
      manualFallback: false,
      reasons: [{ code: "cod", reason: "carrier_no_cod" }],
    });
    // The existing placement contract maps the carrier reason to payment_method_unavailable.
    expect(await refused(cart, { method })).toBe("payment_method_unavailable");
    expect(await refused(cart, { method, paymentMethod: undefined })).toBe(
      "payment_method_required",
    );
    expect((await cart.who.get<{ itemCount: number }>("/store/cart")).body.itemCount).toBe(1);
  });

  it("offers and places manual Nova Post COD with the stub gate on; snapshots the mode and never pins a profile", async () => {
    const running = await world.app({
      extraShippingProviders: testShippingProviders({ novaPost: true }),
      extraPaymentProviders: [],
      cashOnDelivery: { enabled: true, maxAmount: COD_CAP },
    });
    const method = await world.shipments.methods.create({
      providerCode: NOVA_POST_TEST_PROVIDER_CODE,
      pricing: { type: "flat", amount: 0 },
      codEnabled: true,
      codMode: "manual",
    });
    const carrier = running.app.get(ShippingProviderRegistry).get(NOVA_POST_TEST_PROVIDER_CODE);
    expect(carrier).toBeDefined();
    const cart = await world.cart(undefined, running);
    const discovery = await world.discover(cart.who, method);
    expect(discovery.status, JSON.stringify(discovery.body)).toBe(200);
    expect(discovery.body).toEqual({
      methods: [{ code: "cod", kind: "cod", labelKey: "payment.method.cod" }],
      manualFallback: false,
      reasons: [],
    });
    const placed = await world.place(cart, { method, paymentMethod: "cod" });
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    expect(placed.body.order).not.toHaveProperty("codCollection");
    const { id } = await orderRow(world.pool, placed.body.order?.number ?? "");
    const row = await world.pool.query(
      "select cod_collection, cod_bank_profile_version_id from sales_order where id = $1",
      [id],
    );
    expect(row.rows).toEqual([{ cod_collection: "manual", cod_bank_profile_version_id: null }]);
    await world.pool.query(
      "update shipping_method set cod_enabled = false, cod_mode = 'carrier' where id = $1",
      [method.id],
    );
    expect((await world.shipments.orders.detail(id)).body.codCollection).toBe("manual");
    const port = running.app.get<OrderReadPort>(ORDER_READ_PORT);
    expect((await port.getOrder(id))?.codCollection).toBe("manual");
    const attention = await world.shipments.orders.get("/admin/cod-attention");
    expect(attention.status).toBe(200);
    expect(attention.body).toMatchObject({
      blockedProfiles: expect.not.arrayContaining([expect.objectContaining({ orderId: id })]),
    });
  });

  it("stops offering and placing manual COD after its address carrier is disabled", async () => {
    const enabled = await world.app({
      extraShippingProviders: testShippingProviders({ novaPost: true }),
      cashOnDelivery: { enabled: true, maxAmount: COD_CAP },
    });
    const method = await world.shipments.methods.create({
      providerCode: NOVA_POST_TEST_PROVIDER_CODE,
      pricing: { type: "flat", amount: 0 },
      codEnabled: true,
      codMode: "manual",
    });
    const cart = await world.cart(undefined, enabled);
    expect((await world.discover(cart.who, method)).body.methods.map(({ code }) => code)).toContain(
      "cod",
    );

    // Env-managed providers are disabled by restarting without them, while the method and cart survive.
    const disabled = world.sameCart(cart, world.codOn);
    const discovery = await world.discover(disabled.who, method);
    expect(discovery.status).toBe(200);
    expect(discovery.body.methods.map(({ code }) => code)).not.toContain("cod");
    expect(discovery.body.reasons).toContainEqual({ code: "cod", reason: "shipping_not_cod" });
    expect(await refused(disabled, { method })).toBe("payment_method_unavailable");
  });

  it("accepts a total equal to the cap, shipping included", async () => {
    const cart = await world.cart([{ quantity: 1, price: COD_CAP - 500 }]);
    const result = await world.place(cart, {
      method: world.method.codShipped,
      shippingAmount: 500,
      paymentMethod: "cod",
    });
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    expect(result.body.order?.total.amount).toBe(COD_CAP);
  });

  it("a stale COD choice after COD was switched off is refused; the cart stays", async () => {
    const cart = await world.cart();
    expect((await world.discover(cart.who, world.method.cod)).body.methods.at(-1)?.code).toBe(
      "cod",
    );
    const off = world.sameCart(cart, world.shipments.orders.owner);
    expect(await refused(off, { method: world.method.cod })).toBe("payment_method_unavailable");
    expect((await off.who.get<{ itemCount: number }>("/store/cart")).body.itemCount).toBe(1);
  });

  it("replays the same key unchanged even after COD was switched off; another method is idempotency_key_reused", async () => {
    const cart = await world.cart();
    const key = randomUUID();
    const email = `replay-${key}@example.test`;
    const options = { method: world.method.cod, paymentMethod: "cod", key, email };
    const first = await world.place(cart, options);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const again = await world.place(world.sameCart(cart, world.shipments.orders.owner), options);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.order?.number).toBe(first.body.order?.number);
    expect(again.body.order?.paymentMethod).toBe("cod");
    const changed = await world.place(cart, { ...options, paymentMethod: "fake" });
    expect(changed.body.code).toBe("idempotency_key_reused");
  });

  describe("a COD-only shop and the open-order limit", () => {
    let codOnly: RunningApp;
    let limited: RunningApp;

    beforeAll(async () => {
      const cod = { enabled: true, maxAmount: COD_CAP };
      codOnly = await world.app({ extraPaymentProviders: [], cashOnDelivery: cod });
      limited = await world.app({ cashOnDelivery: cod, maxOpenOrders: 1 });
    });

    it("an old client's omission is payment_method_required; an explicit cod is placed", async () => {
      const cart = world.sameCart(await world.cart(), codOnly);
      expect(await refused(cart, { method: world.method.cod, paymentMethod: undefined })).toBe(
        "payment_method_required",
      );
      const placed = await world.place(cart, { method: world.method.cod, paymentMethod: "cod" });
      expect(placed.status, JSON.stringify(placed.body)).toBe(201);
      expect(placed.body.order?.paymentMethod).toBe("cod");
    });

    it("MAX_OPEN_ORDERS counts an awaiting COD order", async () => {
      const email = `limit-${randomUUID()}@example.test`;
      const first = await world.place(world.sameCart(await world.cart(), limited), {
        method: world.method.cod,
        paymentMethod: "cod",
        email,
      });
      expect(first.status, JSON.stringify(first.body)).toBe(201);
      const second = await world.place(world.sameCart(await world.cart(), limited), {
        method: world.method.cod,
        paymentMethod: "cod",
        email,
      });
      expect(second.status).toBe(409);
      expect(second.body.code).toBe("too_many_open_orders");
    });
  });

  it("switching COD off does not stop an existing COD order: label, dispatch and settlement work", async () => {
    const order = await world.placeCod();
    // The world's owner app runs with PAYMENT_COD_ENABLED=false.
    const owner = world.shipments.orders.owner;
    const shipment = await world.shipments.created(order.id, owner);
    const dispatched = await world.shipments.orders.fulfil(order.id, owner);
    expect(dispatched.status, JSON.stringify(dispatched.body)).toBe(200);
    expect(dispatched.body.status).toBe("fulfilled_unpaid");
    const settled = await http<{ status: string }>(
      owner.baseUrl,
      "POST",
      `/admin/orders/${order.id}/cod-settlement`,
      {
        body: {
          payoutReference: `PAYOUT-${order.number}`,
          gross: { amount: order.total, currency: "UAH" },
        },
      },
    );
    expect(settled.status, JSON.stringify(settled.body)).toBe(200);
    expect(settled.body.status).toBe("fulfilled");
    expect(shipment.status).toBe("created");
  });

  it("job 1 expires a COD order without a waybill at its dispatch deadline, never earlier, and releases its stock", async () => {
    const order = await world.placeCod();
    const row = await orderRow(world.pool, order.number);
    const owner = world.shipments.orders.owner.app;
    const deps = {
      database: owner.get<Database>(DRIZZLE),
      repository: owner.get(JobsRepository),
      orders: owner.get(OrdersService),
    };
    await expireDueOrders(deps, new Date(row.expires_at.getTime() - 60_000));
    expect((await orderRow(world.pool, order.number)).status).toBe("awaiting_payment");
    await expireDueOrders(deps, new Date(row.expires_at.getTime() + 1));
    expect((await orderRow(world.pool, order.number)).status).toBe("expired");
    const holds = await reservationsOfOrder(world.pool, order.id);
    expect(holds.map((hold) => hold.status)).toEqual(["released"]);
  });
});
