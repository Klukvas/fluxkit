import { randomUUID } from "node:crypto";
import { MAX_AMOUNT } from "@fluxkit/core";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startApp, type RunningApp } from "../../test/app.js";
import { CartCatalog } from "../../test/cart-fixtures.js";
import type { CartResult } from "../../test/cart-helpers.js";
import { requireTestDatabaseUrl } from "../../test/env.js";
import { FakeClock } from "../../test/fake-clock.js";
import {
  fixturePromo,
  type FixturePromoDefinition,
} from "../../test/fixtures/features/promo/index.js";
import { ensureMigrated } from "../../test/migrate.js";
import { FIXTURE_FEATURES_DIR } from "../../test/notebook-feature.js";
import { insertDiscountedOrder } from "../../test/order-discount-rows.js";
import { Shopper } from "../../test/shopper.js";
import type { ShippingOptionsResponse } from "./shipping-store.schemas.js";

const money = (amount: number) => ({ amount, currency: "UAH" });
const FREE_SHIPPING: FixturePromoDefinition["benefit"] = { type: "free_shipping" };

/**
 * Discounts plan 5.2 (shipping decision table) and 9 ("options return final payable"), PR 2 stage A2: every option keeps
 * its gross `price` and adds `discountAmount` (the waived part of it), `payablePrice` and the signed `discountTotal` of
 * the order with that option; `total` is the final payable total (core `quoteShippingCharge` + `computeOrderTotals` with
 * one negative discount adjustment). Thresholds use the gross subtotal. Driven by the fixture adjuster `promo`.
 */
describe("store shipping options with a discount selection", () => {
  const clock = new FakeClock(new Date("2043-04-01T08:00:00.000Z"));
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const catalog = new CartCatalog(pool);
  const methodIds: string[] = [];
  let running: RunningApp;
  let shopper: Shopper;

  const add = (variantId: string, quantity = 1) =>
    shopper.post<CartResult>("/store/cart/items", { variantId, quantity });
  const cart = async () => (await shopper.get<CartResult>("/store/cart")).body;
  const options = async () =>
    (await shopper.get<ShippingOptionsResponse>("/store/shipping/options?country=UA")).body;
  const apply = (code: string) =>
    shopper.request<CartResult>("PUT", "/store/cart/promo", { body: { code } });
  const optionOf = (response: ShippingOptionsResponse, code: string) =>
    response.options.find((option) => option.methodCode === code);

  function define(code: string, definition: Partial<FixturePromoDefinition> = {}): string {
    const definitionId = definition.definitionId ?? randomUUID();
    fixturePromo.define(code, {
      revision: 1,
      benefit: FREE_SHIPPING,
      ...definition,
      definitionId,
    });
    return definitionId;
  }

  /**
   * A definition whose only use is taken (`totalUses: 1`): one committed use of a random definition, inert history in the
   * shared test database (a paid cancellation keeps its use and no job touches it).
   */
  async function exhausted(code: string, benefit = FREE_SHIPPING): Promise<void> {
    const definitionId = define(code, { benefit, limits: { totalUses: 1, usesPerCustomer: null } });
    await insertDiscountedOrder(pool, {
      sourceId: definitionId,
      source: "promo",
      status: "cancelled",
      paidAt: new Date(),
    });
  }

  /** A shop method in UAH serving UA; `pricing` as stored. Every method of the shop is deactivated first by `beforeEach`. */
  async function method(pricing: unknown, kind = "address"): Promise<string> {
    const code = `disc_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    const result = await pool.query<{ id: string }>(
      `insert into shipping_method (code, title, kind, pricing, currency, country_codes, is_active)
       values ($1, '{"uk":"Доставка"}', $2, $3::jsonb, 'UAH', '{UA}', true) returning id`,
      [code, kind, JSON.stringify(pricing)],
    );
    methodIds.push(result.rows[0]?.id ?? "");
    return code;
  }

  let deactivated: string[] = [];

  beforeAll(async () => {
    await ensureMigrated();
    running = await startApp({
      adminAuthenticator: "production-default",
      clock,
      enabledFeatures: ["promo"],
      featuresDir: FIXTURE_FEATURES_DIR,
    });
    await catalog.init();
  });
  beforeEach(async () => {
    clock.advanceMinutes(11);
    fixturePromo.reset();
    shopper = new Shopper(running.baseUrl);
    // Only this test's methods are offered (other specs' methods are restored afterwards).
    const result = await pool.query<{ id: string }>(
      "update shipping_method set is_active = false where is_active returning id",
    );
    deactivated = result.rows.map((row) => row.id);
  });
  afterEach(async () => {
    await pool.query("delete from shipping_method where id = any($1::uuid[])", [methodIds]);
    methodIds.length = 0;
    await pool.query("update shipping_method set is_active = true where id = any($1::uuid[])", [
      deactivated,
    ]);
  });
  afterAll(async () => {
    await running.app.close();
    await catalog.cleanup();
    await pool.end();
  });

  it("without a code adds a zero discountAmount, payablePrice = price and a zero discountTotal; total unchanged", async () => {
    const flat = await method({ type: "flat", amount: 70 });
    await add((await catalog.simple({ price: 1000 })).variantId);
    expect(optionOf(await options(), flat)).toMatchObject({
      available: true,
      price: money(70),
      discountAmount: money(0),
      payablePrice: money(70),
      discountTotal: money(0),
      total: money(1070),
    });
  });

  it("gives an unavailable option null discount fields", async () => {
    const elsewhere = await pool.query<{ id: string }>(
      `insert into shipping_method (code, title, kind, pricing, currency, country_codes, is_active)
       values ($1, '{"uk":"PL"}', 'address', '{"type":"flat","amount":10}', 'UAH', '{PL}', true) returning id`,
      [`disc_pl_${randomUUID().slice(0, 8)}`],
    );
    methodIds.push(elsewhere.rows[0]?.id ?? "");
    await add((await catalog.simple({ price: 1000 })).variantId);
    const option = (await options()).options[0];
    expect(option).toMatchObject({
      available: false,
      discountAmount: null,
      payablePrice: null,
      discountTotal: null,
    });
  });

  it("a merchandise code lowers every option's total by the merchandise discount, not its price", async () => {
    define("TENPCT", { benefit: { type: "percentage", basisPoints: 1000 } });
    const flat = await method({ type: "flat", amount: 50 });
    await add((await catalog.simple({ price: 1000 })).variantId);
    await apply("TENPCT");
    expect(optionOf(await options(), flat)).toMatchObject({
      price: money(50),
      discountAmount: money(0),
      payablePrice: money(50),
      discountTotal: money(-100),
      total: money(950),
    });
  });

  describe("free shipping, the six rows of plan 5.2", () => {
    it("method required, none selected: the cart says pending_shipping with zero savings", async () => {
      define("SHIPFREE");
      await method({ type: "flat", amount: 70 });
      await add((await catalog.simple({ price: 1000 })).variantId);
      const applied = await apply("SHIPFREE");
      expect(applied.status).toBe(200);
      expect(applied.body).toMatchObject({
        discount: { source: "promo", code: "SHIPFREE", status: "pending_shipping" },
        discountTotal: money(0),
        total: money(1000),
      });
    });

    it("no method offered: no_benefit, the code stays, no options", async () => {
      define("SHIPFREE");
      await add((await catalog.simple({ price: 1000 })).variantId);
      expect((await apply("SHIPFREE")).body.discount?.status).toBe("no_benefit");
      expect((await options()).options).toEqual([]);
      expect((await cart()).discount?.code).toBe("SHIPFREE");
    });

    it("digital-only cart: no_benefit, no options", async () => {
      define("SHIPFREE");
      await method({ type: "flat", amount: 70 });
      await add((await catalog.simple({ price: 1000, digital: true })).variantId);
      expect((await apply("SHIPFREE")).body.discount?.status).toBe("no_benefit");
      expect((await options()).options).toEqual([]);
    });

    it("recipient-paid carrier, zero-cost shop delivery and a positive shop charge, side by side", async () => {
      define("SHIPFREE");
      const carrier = await method({ type: "carrier_on_delivery" });
      const freeOver = await method({ type: "free_over", amount: 90, freeFrom: 500 });
      const flat = await method({ type: "flat", amount: 70 });
      await add((await catalog.simple({ price: 1000 })).variantId);
      await apply("SHIPFREE");
      const listed = await options();
      expect(optionOf(listed, carrier)).toMatchObject({
        payer: "recipient_on_delivery",
        price: money(0),
        discountAmount: money(0),
        payablePrice: money(0),
        discountTotal: money(0),
        total: money(1000),
      });
      expect(optionOf(listed, freeOver)).toMatchObject({
        payer: "shop_charge",
        price: money(0),
        discountAmount: money(0),
        payablePrice: money(0),
        discountTotal: money(0),
        total: money(1000),
      });
      expect(optionOf(listed, flat)).toMatchObject({
        payer: "shop_charge",
        price: money(70),
        discountAmount: money(70),
        payablePrice: money(0),
        discountTotal: money(-70),
        total: money(1000),
        discountStatus: "applied",
      });
      expect(optionOf(listed, carrier)?.discountStatus).toBe("no_benefit");
      expect(optionOf(listed, freeOver)?.discountStatus).toBe("no_benefit");
      // The cart itself has no selected method: still pending, its total before shipping.
      expect((await cart()).discount?.status).toBe("pending_shipping");
    });

    it("subtotal MAX_AMOUNT + shipping 1 - waiver 1 is payable at MAX_AMOUNT; without the code it is out of range", async () => {
      define("SHIPFREE");
      const flat = await method({ type: "flat", amount: 1 });
      await add((await catalog.simple({ price: MAX_AMOUNT })).variantId);
      expect(optionOf(await options(), flat)).toMatchObject({
        available: false,
        reason: "total_out_of_range",
      });
      await apply("SHIPFREE");
      expect(optionOf(await options(), flat)).toMatchObject({
        available: true,
        price: money(1),
        discountAmount: money(1),
        payablePrice: money(0),
        discountTotal: money(-1),
        total: money(MAX_AMOUNT),
      });
    });
  });

  describe("an exhausted code (plan 5.2, the use limit is checked for a positive benefit only)", () => {
    it("a positive shop charge: invalid, the gross payable total and no discount; free and recipient-paid rows: no_benefit", async () => {
      await exhausted("USEDUP");
      const carrier = await method({ type: "carrier_on_delivery" });
      const freeOver = await method({ type: "free_over", amount: 90, freeFrom: 500 });
      const flat = await method({ type: "flat", amount: 70 });
      await add((await catalog.simple({ price: 1000 })).variantId);
      // Pending in the cart: no positive benefit yet, so no count and the code is accepted.
      expect((await apply("USEDUP")).body.discount?.status).toBe("pending_shipping");
      const listed = await options();
      expect(optionOf(listed, flat)).toMatchObject({
        available: true,
        price: money(70),
        discountAmount: money(0),
        payablePrice: money(70),
        discountTotal: money(0),
        total: money(1070),
        discountStatus: "invalid",
      });
      expect(optionOf(listed, freeOver)).toMatchObject({
        total: money(1000),
        discountTotal: money(0),
        discountStatus: "no_benefit",
      });
      expect(optionOf(listed, carrier)).toMatchObject({
        payer: "recipient_on_delivery",
        total: money(1000),
        discountTotal: money(0),
        discountStatus: "no_benefit",
      });
      // The selection stays visible until the shopper removes it (plan 6.3).
      expect((await cart()).discount?.code).toBe("USEDUP");
    });

    it("an exhausted merchandise code is invalid in the cart and on every option", async () => {
      const flat = await method({ type: "flat", amount: 70 });
      await add((await catalog.simple({ price: 1000 })).variantId);
      // Selected while it still had a use; then its last use is taken.
      define("USEDPCT", { benefit: { type: "percentage", basisPoints: 1000 } });
      expect((await apply("USEDPCT")).status).toBe(200);
      await exhausted("USEDPCT", { type: "percentage", basisPoints: 1000 });
      expect((await cart()).discount?.status).toBe("invalid");
      expect(optionOf(await options(), flat)).toMatchObject({
        price: money(70),
        payablePrice: money(70),
        discountTotal: money(0),
        total: money(1070),
        discountStatus: "invalid",
      });
    });

    it("no code: discountStatus is null; an unavailable option has null too", async () => {
      const flat = await method({ type: "flat", amount: 70 });
      await add((await catalog.simple({ price: 1000 })).variantId);
      expect(optionOf(await options(), flat)?.discountStatus).toBeNull();
    });
  });

  describe("a definition id that is not a UUID (an adjuster bug) never answers 500", () => {
    it("treats it as unavailable on apply, GET cart and the options", async () => {
      const flat = await method({ type: "flat", amount: 70 });
      await add((await catalog.simple({ price: 1000 })).variantId);
      define("GOODCODE", {
        benefit: { type: "percentage", basisPoints: 1000 },
        limits: { totalUses: 5, usesPerCustomer: null },
      });
      expect((await apply("GOODCODE")).status).toBe(200);
      // The definition now comes back with an id that is not a UUID.
      fixturePromo.define("GOODCODE", {
        definitionId: "DEMO10",
        revision: 1,
        benefit: { type: "percentage", basisPoints: 1000 },
        limits: { totalUses: 5, usesPerCustomer: null },
      });
      const read = await shopper.get<CartResult>("/store/cart");
      expect(read.status).toBe(200);
      expect(read.body.discount?.status).toBe("invalid");
      const listed = await shopper.get<ShippingOptionsResponse>(
        "/store/shipping/options?country=UA",
      );
      expect(listed.status).toBe(200);
      expect(optionOf(listed.body, flat)).toMatchObject({
        discountTotal: money(0),
        discountStatus: "invalid",
      });
      // A fresh apply of it is the generic refusal, not a 500.
      expect((await shopper.delete<CartResult>("/store/cart/promo")).status).toBe(200);
      const reapplied = await apply("GOODCODE");
      expect(reapplied.status).toBe(409);
      expect(reapplied.body).toMatchObject({ code: "discount_unavailable" });
    });
  });

  describe("thresholds use the gross subtotal", () => {
    it("a merchandise discount does not take the cart below a free-over threshold", async () => {
      define("TENPCT", { benefit: { type: "percentage", basisPoints: 1000 } });
      const freeOver = await method({ type: "free_over", amount: 100, freeFrom: 1000 });
      await add((await catalog.simple({ price: 1000 })).variantId);
      const applied = await apply("TENPCT");
      expect(applied.body.freeShipping).toEqual({ threshold: money(1000), remaining: money(0) });
      expect(optionOf(await options(), freeOver)).toMatchObject({
        price: money(0),
        discountAmount: money(0),
        discountTotal: money(-100),
        total: money(900),
      });
    });

    it("below the threshold the shipping price stays, and the code saves on merchandise only", async () => {
      define("TENPCT", { benefit: { type: "percentage", basisPoints: 1000 } });
      const freeOver = await method({ type: "free_over", amount: 100, freeFrom: 1000 });
      await add((await catalog.simple({ price: 999 })).variantId);
      await apply("TENPCT");
      // 10 % of 999 = 99.9 -> 100.
      expect(optionOf(await options(), freeOver)).toMatchObject({
        price: money(100),
        payablePrice: money(100),
        discountTotal: money(-100),
        total: money(999),
      });
    });
  });
});
