import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { ShippingProviderRegistry } from "../shipping/registry/index.js";
import { startApp, type RunningApp, type StartAppOptions } from "./app.js";
import type { PlaceLine } from "./admin-orders-world.js";
import type { HttpResult } from "./http.js";
import { ADDRESS, checkoutAs, checkoutBody, orderRow, type CheckoutResult } from "./order-http.js";
import { ShipmentWorld } from "./shipment-world.js";
import type { TestMethod } from "./shipping-fixtures.js";
import { Shopper } from "./shopper.js";
import { testPaymentProviders } from "./test-payment-provider.js";
import {
  TEST_PROVIDER_CODE,
  testShippingProviders,
  type TestShippingProvider,
} from "./test-shipping-provider.js";

/** TEST ONLY. Cash-on-delivery checkout specs (ADR 0063 §5, §7; PR3a step 4). */

/** `PAYMENT_COD_MAX_AMOUNT` of the COD apps. */
export const COD_CAP = 10_000;
/** `ORDER_COD_DISPATCH_TTL_HOURS` of the COD apps (not the default 72, so the spec proves the variable is read). */
export const COD_TTL_HOURS = 48;

export interface PaymentMethodsAnswer {
  methods: { code: string; kind: string; labelKey: string }[];
  manualFallback: boolean;
  reasons: { code: string | null; reason: string }[];
  code?: string;
}

export interface CodCart {
  who: Shopper;
  total: number;
}

/**
 * TEST ONLY. The shipment world (its owner, manager and viewer apps keep COD OFF, with the online test payment provider)
 * plus `codOn`: an app over the same database and clock with COD on, the test carrier and the same online provider.
 * So one world shows both sides of the switch: COD orders are placed through `codOn` and drain through the COD-off owner.
 * Its own methods (all of the test carrier, which collects COD in UAH): `cod` (address, free, COD on), `codShipped`
 * (address, flat 500, COD on), `plain` (address, free, COD off) and `storePickup`.
 */
export class CheckoutCodWorld {
  codOn!: RunningApp;
  method!: Record<"cod" | "codShipped" | "plain" | "storePickup", TestMethod>;
  private readonly apps: RunningApp[] = [];

  private constructor(readonly shipments: ShipmentWorld) {}

  static async start(): Promise<CheckoutCodWorld> {
    const world = new CheckoutCodWorld(
      await ShipmentWorld.start({ extraPaymentProviders: testPaymentProviders() }),
    );
    world.codOn = await world.app({ cashOnDelivery: { enabled: true, maxAmount: COD_CAP } });
    const methods = world.shipments.methods;
    const free = { type: "flat", amount: 0 };
    const carrier = { kind: "address" as const, providerCode: TEST_PROVIDER_CODE };
    world.method = {
      cod: await methods.create({ ...carrier, pricing: free, codEnabled: true }),
      codShipped: await methods.create({
        ...carrier,
        pricing: { type: "flat", amount: 500 },
        codEnabled: true,
      }),
      plain: await methods.create({ ...carrier, pricing: free }),
      storePickup: await methods.create({
        kind: "store_pickup",
        providerCode: null,
        pricing: free,
      }),
    };
    return world;
  }

  get pool() {
    return this.shipments.pool;
  }

  /** Another app over the same database and clock, closed by `stop`; COD off unless `options` says otherwise. */
  async app(options: StartAppOptions = {}): Promise<RunningApp> {
    const running = await startApp({
      clock: this.shipments.clock,
      extraShippingProviders: testShippingProviders(),
      extraPaymentProviders: testPaymentProviders(),
      orderCodDispatchTtlHours: COD_TTL_HOURS,
      rateLimits: { checkout: { maxAttempts: 100_000, windowMinutes: 10 } },
      ...options,
    });
    this.apps.push(running);
    return running;
  }

  /** The test carrier inside one app (each app has its own instance). */
  carrier(running: RunningApp = this.codOn): TestShippingProvider {
    return running.app
      .get(ShippingProviderRegistry)
      .get(TEST_PROVIDER_CODE) as TestShippingProvider;
  }

  /** A guest cart of fresh products in `running`; `total` is the subtotal. */
  async cart(lines: PlaceLine[] = [{ quantity: 1 }], running = this.codOn): Promise<CodCart> {
    const who = new Shopper(running.baseUrl);
    let total = 0;
    for (const line of lines) {
      const { variantId } = await this.shipments.orders.catalog.simple({
        trackInventory: line.digital !== true,
        allowBackorder: line.allowBackorder,
        onHand: line.onHand ?? 50,
        price: line.price ?? 1_000,
        digital: line.digital,
      });
      const added = await who.post("/store/cart/items", { variantId, quantity: line.quantity });
      expect(added.status, JSON.stringify(added.body)).toBe(200);
      total += line.quantity * (line.price ?? 1_000);
    }
    return { who, total };
  }

  /** The same cart (its cookie) seen through another app. */
  sameCart(cart: CodCart, running: RunningApp): CodCart {
    const cookie = cart.who.cookie("fluxkit_cart");
    if (cookie === undefined) throw new Error("missing cart cookie");
    const who = new Shopper(running.baseUrl);
    who.setCookie("fluxkit_cart", cookie);
    return { who, total: cart.total };
  }

  /** `POST /store/checkout/payment-methods` with an address method, or with no shipping context. */
  discover(who: Shopper, method?: TestMethod): Promise<HttpResult<PaymentMethodsAnswer>> {
    return who.post<PaymentMethodsAnswer>(
      "/store/checkout/payment-methods",
      method === undefined
        ? {}
        : { shipping: { methodCode: method.code }, shippingAddress: ADDRESS },
    );
  }

  /** `POST /store/checkout` of a cart with an address method; the order is tracked for cleanup when it is placed. */
  async place(
    cart: CodCart,
    options: {
      method?: TestMethod;
      shippingAmount?: number;
      paymentMethod?: string;
      key?: string;
      email?: string;
    } = {},
  ): Promise<HttpResult<CheckoutResult>> {
    const body = checkoutBody(cart.total + (options.shippingAmount ?? 0), {
      email: options.email ?? `cod-${randomUUID()}@example.test`,
      ...(options.method === undefined ? {} : { shipping: { methodCode: options.method.code } }),
      ...(options.paymentMethod === undefined ? {} : { paymentMethod: options.paymentMethod }),
    });
    const result = await checkoutAs(cart.who, body, options.key ?? randomUUID());
    const number = result.body.order?.number;
    if (result.status === 201 && number !== undefined) this.shipments.orders.placed.track(number);
    return result;
  }

  /** A placed COD order: its id, number and total. */
  async placeCod(
    lines: PlaceLine[] = [{ quantity: 1 }],
  ): Promise<{ id: string; number: string; total: number }> {
    const cart = await this.cart(lines);
    const result = await this.place(cart, { method: this.method.cod, paymentMethod: "cod" });
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    const number = result.body.order?.number ?? "";
    return { id: (await orderRow(this.pool, number)).id, number, total: cart.total };
  }

  async stop(): Promise<void> {
    try {
      for (const running of this.apps) {
        await running.app.close();
      }
    } finally {
      await this.shipments.stop();
    }
  }
}
