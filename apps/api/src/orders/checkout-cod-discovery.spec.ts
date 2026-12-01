import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { RunningApp } from "../test/app.js";
import { CheckoutCodWorld, COD_CAP } from "../test/checkout-cod-world.js";

/**
 * `POST /store/checkout/payment-methods` with cash on delivery (ADR 0063 §7, PR3a step 4): `cod` last when eligible,
 * otherwise `{code: "cod", reason}` in core's order; a shop with COD off answers exactly as before. Real Postgres.
 */
describe("COD discovery (real Postgres)", () => {
  let world: CheckoutCodWorld;
  const ONLINE = { code: "fake", kind: "online", labelKey: "payment.method.fake" };
  const COD = { code: "cod", kind: "cod", labelKey: "payment.method.cod" };

  beforeAll(async () => {
    world = await CheckoutCodWorld.start();
  });

  afterEach(() => {
    world.carrier().reset();
  });

  afterAll(async () => {
    await world.stop();
  });

  const reasonOf = (reason: string) => ({
    methods: [ONLINE],
    manualFallback: false,
    reasons: [{ code: "cod", reason }],
  });

  it("lists cod LAST, after the online methods, for an eligible order", async () => {
    const { who } = await world.cart();
    const answer = await world.discover(who, world.method.cod);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body).toEqual({ methods: [ONLINE, COD], manualFallback: false, reasons: [] });
  });

  it("with COD off the answer is unchanged: no cod entry and no reason", async () => {
    const cart = await world.cart();
    const off = world.sameCart(cart, world.shipments.orders.owner);
    expect((await world.discover(off.who, world.method.cod)).body).toEqual({
      methods: [ONLINE],
      manualFallback: false,
      reasons: [],
    });
  });

  it("reports the method reasons: no shipping method, a method without COD, store pickup", async () => {
    const digital = await world.cart([{ quantity: 1, digital: true }]);
    expect((await world.discover(digital.who)).body).toEqual(reasonOf("no_shipping_method"));
    const { who } = await world.cart();
    expect((await world.discover(who, world.method.plain)).body).toEqual(
      reasonOf("shipping_not_cod"),
    );
    // The database never lets store pickup carry cod_enabled, so its first reason is the method's.
    const pickup = await who.post("/store/checkout/payment-methods", {
      shipping: { methodCode: world.method.storePickup.code },
    });
    expect(pickup.body).toEqual(reasonOf("shipping_not_cod"));
  });

  it("reports the carrier reasons from its declared capability, without a carrier call", async () => {
    const { who } = await world.cart();
    const carrier = world.carrier();
    const calls = JSON.stringify(carrier.calls);
    carrier.cashOnDelivery = undefined;
    expect((await world.discover(who, world.method.cod)).body).toEqual(reasonOf("carrier_no_cod"));
    carrier.cashOnDelivery = { currencies: ["USD"] };
    expect((await world.discover(who, world.method.cod)).body).toEqual(
      reasonOf("currency_not_supported"),
    );
    expect(JSON.stringify(carrier.calls)).toBe(calls);
  });

  it("reports backorder_lines when any line is not on hand, and lists cod when every line is", async () => {
    const short = await world.cart([
      { quantity: 1 },
      { quantity: 3, onHand: 2, allowBackorder: true },
    ]);
    expect((await world.discover(short.who, world.method.cod)).body).toEqual(
      reasonOf("backorder_lines"),
    );
    const covered = await world.cart([{ quantity: 2, onHand: 2, allowBackorder: true }]);
    expect((await world.discover(covered.who, world.method.cod)).body.methods).toEqual([
      ONLINE,
      COD,
    ]);
  });

  it("the cap includes its bound and counts shipping: total == cap is eligible, cap + 1 is cod_amount_limit", async () => {
    const atCap = await world.cart([{ quantity: 1, price: COD_CAP }]);
    expect((await world.discover(atCap.who, world.method.cod)).body.methods).toEqual([ONLINE, COD]);
    const above = await world.cart([{ quantity: 1, price: COD_CAP + 1 }]);
    expect((await world.discover(above.who, world.method.cod)).body).toEqual(
      reasonOf("cod_amount_limit"),
    );
    // The flat 500 shipping is part of the amount collected on delivery.
    const shipped = await world.cart([{ quantity: 1, price: COD_CAP - 500 }]);
    expect((await world.discover(shipped.who, world.method.codShipped)).body.methods).toEqual([
      ONLINE,
      COD,
    ]);
    const shippedAbove = await world.cart([{ quantity: 1, price: COD_CAP - 499 }]);
    expect((await world.discover(shippedAbove.who, world.method.codShipped)).body).toEqual(
      reasonOf("cod_amount_limit"),
    );
  });

  it("a free order keeps the manual fallback (zero_total), with COD on", async () => {
    const { who } = await world.cart([{ quantity: 1, price: 0 }]);
    expect((await world.discover(who, world.method.cod)).body).toEqual({
      methods: [],
      manualFallback: true,
      reasons: [{ code: null, reason: "zero_total" }],
    });
  });

  describe("a COD-only shop (no online provider)", () => {
    let codOnly: RunningApp;

    beforeAll(async () => {
      codOnly = await world.app({
        extraPaymentProviders: [],
        cashOnDelivery: { enabled: true, maxAmount: COD_CAP },
      });
    });

    it("offers cod alone, and an ineligible order gets no method, no manual fallback and the reason", async () => {
      const cart = await world.cart();
      const { who } = world.sameCart(cart, codOnly);
      expect((await world.discover(who, world.method.cod)).body).toEqual({
        methods: [COD],
        manualFallback: false,
        reasons: [],
      });
      expect((await world.discover(who, world.method.plain)).body).toEqual({
        methods: [],
        manualFallback: false,
        reasons: [{ code: "cod", reason: "shipping_not_cod" }],
      });
    });
  });
});
