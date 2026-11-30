import { createHash, randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import { MAX_AMOUNT } from "@fluxkit/core";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShippingOptionsResponse } from "../shipping/store/shipping-store.schemas.js";
import { startApp, type RunningApp } from "../test/app.js";
import { CartCatalog } from "../test/cart-fixtures.js";
import { cartRowsOfToken, type CartResult } from "../test/cart-helpers.js";
import {
  cleanupOrders,
  definePromo,
  discountRowsOf,
  money,
  snapshotOrdersOf,
  TestShippingMethods,
} from "../test/discount-checkout.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { FakeClock } from "../test/fake-clock.js";
import { fixturePromo } from "../test/fixtures/features/promo/index.js";
import { ensureMigrated } from "../test/migrate.js";
import { FIXTURE_FEATURES_DIR } from "../test/notebook-feature.js";
import { openApiComponentValidator, readOpenApiDocument } from "../test/openapi-problem.js";
import { checkoutAs, checkoutBody, orderRow } from "../test/order-http.js";
import { sentinelSubject, sentinelsIn } from "../test/pii-sentinel.js";
import { Shopper } from "../test/shopper.js";
import { canonicalJson } from "./checkout-fingerprint.js";

const START = new Date("2044-03-01T08:00:00.000Z");
const LABEL = { uk: "Промокод TENPCT", en: "Promo code TENPCT" };

/**
 * Discounts plan 6.1 (steps 1 to 7), 6.3 and 9 ("Checkout/order"), PR 2 stage A3: the placement of a cart with a
 * discount selection, driven by the fixture adjuster `promo` through the real checkout route: the exact item, shipping,
 * header, adjustment and snapshot rows; the consent (`discountCode` absence matches the selection's absence,
 * `expectedTotal` and `expectedDiscountTotal`); the generic `discount_unavailable`; rollback; events; no personal data or
 * code in logs, events or errors. Contention, clock and replay: `checkout-discount-races.spec.ts`.
 */
describe("checkout with a discount selection (real Postgres, fixture adjuster)", () => {
  const clock = new FakeClock(START);
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const catalog = new CartCatalog(pool);
  const methods = new TestShippingMethods(pool);
  const orderIds: string[] = [];
  let running: RunningApp;
  let off: RunningApp;
  let who: Shopper;

  const add = (variantId: string, quantity = 1, shopper = who) =>
    shopper.post<CartResult>("/store/cart/items", { variantId, quantity });
  const apply = (code: string, shopper = who) =>
    shopper.request<CartResult>("PUT", "/store/cart/promo", { body: { code } });
  const optionsOf = async (shopper = who) =>
    (await shopper.get<ShippingOptionsResponse>("/store/shipping/options?country=UA")).body;

  async function place(body: Record<string, unknown>, key = randomUUID(), shopper = who) {
    const result = await checkoutAs(shopper, body, key);
    if (result.status === 201 && result.body.order !== undefined) {
      orderIds.push((await orderRow(pool, result.body.order.number)).id);
    }
    return result;
  }

  async function selectionOf(shopper = who): Promise<unknown> {
    const [row] = await cartRowsOfToken(pool, shopper.cookie("fluxkit_cart") ?? "");
    const result = await pool.query<{ discount_selection: unknown }>(
      "select discount_selection from cart where id = $1",
      [row?.id],
    );
    return result.rows[0]?.discount_selection;
  }

  async function cartLineCount(shopper = who): Promise<number> {
    const [row] = await cartRowsOfToken(pool, shopper.cookie("fluxkit_cart") ?? "");
    const result = await pool.query<{ count: number }>(
      "select count(*)::int as count from cart_item where cart_id = $1",
      [row?.id],
    );
    return result.rows[0]?.count ?? -1;
  }

  beforeAll(async () => {
    await ensureMigrated();
    running = await startApp({
      clock,
      enabledFeatures: ["promo"],
      featuresDir: FIXTURE_FEATURES_DIR,
      rateLimits: { checkout: { maxAttempts: 1000, windowMinutes: 10 } },
    });
    off = await startApp({
      clock,
      rateLimits: { checkout: { maxAttempts: 1000, windowMinutes: 10 } },
    });
    await catalog.init();
  });
  beforeEach(async () => {
    clock.advanceMinutes(11);
    fixturePromo.reset();
    who = new Shopper(running.baseUrl);
    await methods.isolate();
  });
  afterEach(async () => {
    await cleanupOrders(pool, orderIds.splice(0));
    await methods.restore();
  });
  afterAll(async () => {
    await running.app.close();
    await off.app.close();
    await catalog.cleanup();
    await pool.end();
  });

  describe("placements write the exact rows", () => {
    it("percentage: item allocations, gross shipping, one negative adjustment, the snapshot and discount.redeemed", async () => {
      const definition = definePromo("TENPCT", {
        benefit: { type: "percentage", basisPoints: 1000 },
        revision: 4,
      });
      const flat = await methods.add({ type: "flat", amount: 70 });
      const first = await catalog.simple({ price: 3000 });
      const second = await catalog.simple({ price: 1000 });
      await add(first.variantId);
      await add(second.variantId, 2);
      expect((await apply("TENPCT")).body).toMatchObject({ total: money(4500) });
      const option = (await optionsOf()).options.find((entry) => entry.methodCode === flat);
      expect(option).toMatchObject({ total: money(4570), discountTotal: money(-500) });

      const placed = await place(
        checkoutBody(4570, {
          shipping: { methodCode: flat },
          discountCode: "tenpct ",
          expectedDiscountTotal: money(-500),
        }),
      );
      expect(placed.status, JSON.stringify(placed.body)).toBe(201);
      const orderId = orderIds[0] ?? "";
      const rows = await discountRowsOf(pool, orderId);
      expect(rows.order).toMatchObject({
        subtotal_amount: "5000",
        shipping_total: "70",
        discount_total: "-500",
        tax_total: "0",
        total_amount: "4570",
      });
      expect(rows.items).toEqual([
        { variant_id: first.variantId, line_total: "3000", discount_amount: "300" },
        { variant_id: second.variantId, line_total: "2000", discount_amount: "200" },
      ]);
      expect(rows.shipping).toEqual({ amount: "70", discount_amount: "0" });
      expect(rows.adjustments).toEqual([
        {
          kind: "discount",
          code: "TENPCT",
          label: LABEL,
          amount: "-500",
          included_in_price: false,
          source: "promo",
        },
        expect.objectContaining({ kind: "shipping", amount: "70" }),
      ]);
      const placedAt = rows.order.placed_at as Date;
      expect(rows.snapshots).toEqual([
        {
          id: expect.any(String),
          adjustment_id: expect.any(String),
          source: "promo",
          source_id: definition.definitionId,
          revision: 4,
          code: "TENPCT",
          type: "percentage",
          currency: "UAH",
          basis_points: 1000,
          configured_amount: null,
          merchandise_amount: "500",
          shipping_amount: "0",
          created_at: placedAt,
        },
      ]);
      // One transaction stamps both rows with the same `created_at`: compared by type.
      expect(rows.events).toEqual([
        {
          type: "discount.redeemed",
          payload: {
            orderId,
            discountSnapshotId: rows.snapshots[0]?.id,
            discountId: definition.definitionId,
            source: "promo",
          },
        },
        expect.objectContaining({ type: "order.placed" }),
      ]);
      expect(placed.body.order).toMatchObject({
        discountTotal: money(-500),
        total: money(4570),
      });
      // The cart is empty and its selection cleared, in the same transaction.
      expect(await cartLineCount()).toBe(0);
      expect(await selectionOf()).toBeNull();
      // The placement time is the adjuster's clock reading after its lock.
      const placement = fixturePromo.calls().filter((call) => call.purpose === "placement");
      expect(placement).toHaveLength(1);
      expect(placement[0]?.now).toEqual(placedAt);
    });

    it("fixed: the configured amount capped at the eligible base, allocated by remainder", async () => {
      definePromo("FIXED999", { benefit: { type: "fixed", amounts: { UAH: 999 } } });
      const one = await catalog.simple({ price: 101, digital: true });
      const two = await catalog.simple({ price: 101, digital: true });
      const three = await catalog.simple({ price: 101, digital: true });
      for (const line of [one, two, three]) await add(line.variantId);
      await apply("FIXED999");
      const placed = await place(
        checkoutBody(0, {
          shippingAddress: undefined,
          discountCode: "FIXED999",
          expectedDiscountTotal: money(-303),
        }),
      );
      expect(placed.status, JSON.stringify(placed.body)).toBe(201);
      const rows = await discountRowsOf(pool, orderIds[0] ?? "");
      expect(rows.order).toMatchObject({
        subtotal_amount: "303",
        discount_total: "-303",
        total_amount: "0",
        payment_method: null,
      });
      expect(rows.items.map((item) => item.discount_amount)).toEqual(["101", "101", "101"]);
      expect(rows.shipping).toBeUndefined();
      expect(rows.snapshots).toMatchObject([
        {
          type: "fixed",
          configured_amount: "999",
          merchandise_amount: "303",
          shipping_amount: "0",
        },
      ]);
    });

    it("free shipping: the shop charge stays gross on the shipping row, its waiver is the shipping allocation", async () => {
      definePromo("SHIPFREE", { benefit: { type: "free_shipping" } });
      const flat = await methods.add({ type: "flat", amount: 70 });
      const line = await catalog.simple({ price: 1000 });
      await add(line.variantId);
      expect((await apply("SHIPFREE")).body.discount?.status).toBe("pending_shipping");
      const placed = await place(
        checkoutBody(1000, {
          shipping: { methodCode: flat },
          discountCode: "SHIPFREE",
          expectedDiscountTotal: money(-70),
        }),
      );
      expect(placed.status, JSON.stringify(placed.body)).toBe(201);
      const rows = await discountRowsOf(pool, orderIds[0] ?? "");
      expect(rows.order).toMatchObject({
        subtotal_amount: "1000",
        shipping_total: "70",
        discount_total: "-70",
        total_amount: "1000",
      });
      expect(rows.items).toEqual([
        { variant_id: line.variantId, line_total: "1000", discount_amount: "0" },
      ]);
      expect(rows.shipping).toEqual({ amount: "70", discount_amount: "70" });
      expect(rows.snapshots).toMatchObject([
        { type: "free_shipping", merchandise_amount: "0", shipping_amount: "70" },
      ]);
      expect(rows.events.map((event) => event.type)).toEqual(["discount.redeemed", "order.placed"]);
    });

    describe("MAX_AMOUNT parity with the options (plan 5.2 required regression)", () => {
      async function codeFreeRefused(flat: string): Promise<void> {
        const codeFree = new Shopper(running.baseUrl);
        await add((await catalog.simple({ price: MAX_AMOUNT })).variantId, 1, codeFree);
        expect(
          (await optionsOf(codeFree)).options.find((entry) => entry.methodCode === flat),
        ).toMatchObject({ available: false, reason: "total_out_of_range" });
        const refused = await place(
          checkoutBody(MAX_AMOUNT, { shipping: { methodCode: flat } }),
          randomUUID(),
          codeFree,
        );
        expect(refused.status).toBe(409);
        expect(refused.body).toMatchObject({ code: "rule_violation", rule: "total_out_of_range" });
      }

      async function placesAtMax(code: string, flat: string): Promise<void> {
        expect(
          (await optionsOf()).options.find((entry) => entry.methodCode === flat),
        ).toMatchObject({ available: true, total: money(MAX_AMOUNT), discountTotal: money(-1) });
        const placed = await place(
          checkoutBody(MAX_AMOUNT, {
            shipping: { methodCode: flat },
            discountCode: code,
            expectedDiscountTotal: money(-1),
          }),
        );
        expect(placed.status, JSON.stringify(placed.body)).toBe(201);
        expect(placed.body.order?.total).toEqual(money(MAX_AMOUNT));
      }

      it("a fixed discount of 1: subtotal MAX_AMOUNT + shipping 1 - 1 is discovered and placed at MAX_AMOUNT", async () => {
        definePromo("ONEOFF", { benefit: { type: "fixed", amounts: { UAH: 1 } } });
        const flat = await methods.add({ type: "flat", amount: 1 });
        await codeFreeRefused(flat);
        await add((await catalog.simple({ price: MAX_AMOUNT })).variantId);
        expect((await apply("ONEOFF")).body.discount?.status).toBe("applied");
        const discovery = await who.post("/store/checkout/payment-methods", {
          shipping: { methodCode: flat },
          shippingAddress: checkoutBody(0).shippingAddress,
        });
        expect(discovery.status, JSON.stringify(discovery.body)).toBe(200);
        await placesAtMax("ONEOFF", flat);
      });

      it("a free-shipping waiver of 1: subtotal MAX_AMOUNT + shipping 1 - 1 places at MAX_AMOUNT", async () => {
        definePromo("SHIPFREE", { benefit: { type: "free_shipping" } });
        const flat = await methods.add({ type: "flat", amount: 1 });
        await codeFreeRefused(flat);
        await add((await catalog.simple({ price: MAX_AMOUNT })).variantId);
        expect((await apply("SHIPFREE")).body.discount?.status).toBe("pending_shipping");
        await placesAtMax("SHIPFREE", flat);
        expect((await discountRowsOf(pool, orderIds[0] ?? "")).shipping).toEqual({
          amount: "1",
          discount_amount: "1",
        });
      });
    });

    it("a code without benefit (free shipping on zero-cost delivery): no snapshot, no event, the code still in the fingerprint", async () => {
      const definition = definePromo("SHIPFREE", { benefit: { type: "free_shipping" } });
      const pickup = await methods.add({ type: "flat", amount: 0 });
      await add((await catalog.simple({ price: 1000 })).variantId);
      await apply("SHIPFREE");
      const body = checkoutBody(1000, {
        shipping: { methodCode: pickup },
        discountCode: "SHIPFREE",
        expectedDiscountTotal: money(0),
      });
      const key = randomUUID();
      const placed = await place(body, key);
      expect(placed.status, JSON.stringify(placed.body)).toBe(201);
      const rows = await discountRowsOf(pool, orderIds[0] ?? "");
      expect(rows.order).toMatchObject({ discount_total: "0", total_amount: "1000" });
      expect(rows.snapshots).toEqual([]);
      expect(rows.adjustments.map((row) => row.kind)).toEqual(["shipping"]);
      expect(rows.events.map((event) => event.type)).toEqual(["order.placed"]);
      expect(await snapshotOrdersOf(pool, definition.definitionId)).toEqual([]);
      // The same key without the code is another request.
      const codeFree = { ...body, discountCode: undefined, expectedDiscountTotal: undefined };
      expect((await checkoutAs(who, codeFree, key)).body.code).toBe("idempotency_key_reused");
      expect((await checkoutAs(who, body, key)).status).toBe(200);
    });

    it("a code-free placement on an app with the adjuster keeps the version-2 fingerprint byte for byte", async () => {
      const line = await catalog.simple({ price: 1000, digital: true });
      await add(line.variantId);
      const body = checkoutBody(1000, { shippingAddress: undefined });
      const placed = await place(body);
      expect(placed.status, JSON.stringify(placed.body)).toBe(201);
      const [cart] = await cartRowsOfToken(pool, who.cookie("fluxkit_cart") ?? "");
      const expected = createHash("sha256")
        .update(
          canonicalJson({
            v: 2,
            cartId: cart?.id,
            email: "buyer@example.test",
            phone: "+380501234567",
            firstName: "Іван",
            lastName: "Петренко",
            shippingAddress: null,
            billingAddress: null,
            locale: "uk",
            expectedTotal: money(1000),
            shipping: null,
          }),
        )
        .digest("hex");
      const order = await orderRow(pool, placed.body.order?.number ?? "");
      expect(order.request_fingerprint).toBe(expected);
    });
  });

  describe("consent: discountCode, expectedTotal and expectedDiscountTotal", () => {
    async function tenPercentCart(): Promise<{ flat: string; variantId: string }> {
      definePromo("TENPCT");
      const flat = await methods.add({ type: "flat", amount: 70 });
      const { variantId } = await catalog.simple({ price: 1000 });
      await add(variantId);
      await apply("TENPCT");
      return { flat, variantId };
    }

    async function expectNothingPersisted(definitionId?: string): Promise<void> {
      expect(orderIds).toEqual([]);
      expect(await cartLineCount()).toBe(1);
      if (definitionId !== undefined) {
        expect(await snapshotOrdersOf(pool, definitionId)).toEqual([]);
      }
    }

    it("a code sent while the cart has none, and none sent while it has one: cart_changed with the fresh cart", async () => {
      const { flat } = await tenPercentCart();
      const missing = await place(checkoutBody(970, { shipping: { methodCode: flat } }));
      expect(missing.status).toBe(409);
      expect(missing.body).toMatchObject({
        code: "cart_changed",
        cart: { discount: { code: "TENPCT", status: "applied" }, discountTotal: money(-100) },
      });
      await who.delete("/store/cart/promo");
      const extra = await place(
        checkoutBody(1070, {
          shipping: { methodCode: flat },
          discountCode: "TENPCT",
          expectedDiscountTotal: money(0),
        }),
      );
      expect(extra.status).toBe(409);
      expect(extra.body).toMatchObject({ code: "cart_changed", cart: { discount: null } });
      await expectNothingPersisted();
    });

    it("a changed code at the same total: cart_changed, nothing persists", async () => {
      const { flat } = await tenPercentCart();
      const definition = definePromo("OTHER10");
      const changed = await place(
        checkoutBody(970, {
          shipping: { methodCode: flat },
          discountCode: "OTHER10",
          expectedDiscountTotal: money(-100),
        }),
      );
      expect(changed.status).toBe(409);
      expect(changed.body).toMatchObject({
        code: "cart_changed",
        cart: { discount: { code: "TENPCT" } },
      });
      await expectNothingPersisted(definition.definitionId);
    });

    it("a changed expectedTotal or expectedDiscountTotal: cart_changed with the fresh discounted cart", async () => {
      const { flat } = await tenPercentCart();
      for (const [total, discount] of [
        [1070, -100],
        [970, -99],
        [970, 0],
      ] as const) {
        const answer = await place(
          checkoutBody(total, {
            shipping: { methodCode: flat },
            discountCode: "TENPCT",
            expectedDiscountTotal: money(discount),
          }),
        );
        expect(answer.status, `${String(total)} ${String(discount)}`).toBe(409);
        expect(answer.body).toMatchObject({
          code: "cart_changed",
          cart: { discount: { code: "TENPCT" }, total: money(900) },
        });
      }
      await expectNothingPersisted();
    });

    it("a changed allocation at the same code and total is accepted and the recomputed allocation is stored", async () => {
      const first = await catalog.simple({ price: 1000, digital: true });
      const second = await catalog.simple({ price: 1000, digital: true });
      const definition = definePromo("FIX100", {
        benefit: { type: "fixed", amounts: { UAH: 100 } },
        scope: { type: "variants", ids: [first.variantId] },
      });
      await add(first.variantId);
      await add(second.variantId);
      await apply("FIX100");
      // The admin moves the target between the quote and the submit: same code, same totals.
      fixturePromo.define("FIX100", {
        ...definition,
        revision: 2,
        scope: { type: "variants", ids: [second.variantId] },
      });
      const placed = await place(
        checkoutBody(1900, {
          shippingAddress: undefined,
          discountCode: "FIX100",
          expectedDiscountTotal: money(-100),
        }),
      );
      expect(placed.status, JSON.stringify(placed.body)).toBe(201);
      const rows = await discountRowsOf(pool, orderIds[0] ?? "");
      expect(rows.items).toEqual([
        { variant_id: first.variantId, line_total: "1000", discount_amount: "0" },
        { variant_id: second.variantId, line_total: "1000", discount_amount: "100" },
      ]);
      expect(rows.snapshots).toMatchObject([{ revision: 2, merchandise_amount: "100" }]);
    });

    it("the admin flips the method's payer between quote and submit (same total, other discount total): cart_changed", async () => {
      definePromo("SHIPFREE", { benefit: { type: "free_shipping" } });
      const method = await methods.add({ type: "flat", amount: 70 });
      await add((await catalog.simple({ price: 1000 })).variantId);
      await apply("SHIPFREE");
      const quoted = (await optionsOf()).options.find((option) => option.methodCode === method);
      expect(quoted).toMatchObject({ total: money(1000), discountTotal: money(-70) });
      await methods.setPricing(method, { type: "carrier_on_delivery" });
      const requoted = (await optionsOf()).options.find((option) => option.methodCode === method);
      expect(requoted).toMatchObject({ total: money(1000), discountTotal: money(0) });
      const answer = await place(
        checkoutBody(1000, {
          shipping: { methodCode: method },
          discountCode: "SHIPFREE",
          expectedDiscountTotal: money(-70),
        }),
      );
      expect(answer.status).toBe(409);
      expect(answer.body.code).toBe("cart_changed");
      await expectNothingPersisted();
    });

    it.each([
      ["percentage", "TENPCT", { type: "percentage", basisPoints: 1000 }, -100],
      ["free shipping", "SHIPFREE", { type: "free_shipping" }, -70],
    ] as const)(
      "shipping_changed with a code (%s): the changed option is quoted with the cart's discount, exactly as the options list it",
      async (_name, code, benefit, discountTotal) => {
        definePromo(code, { benefit });
        const flat = await methods.add({ type: "flat", amount: 70 });
        await add((await catalog.simple({ price: 1000 })).variantId);
        await apply(code);
        const listed = (await optionsOf()).options.find((option) => option.methodCode === flat);
        expect(listed).toMatchObject({ total: money(1070 + discountTotal) });
        // A request shaped for another kind (a pickup point ref for an address method): the fresh option answers.
        const answer = await place(
          checkoutBody(1070 + discountTotal, {
            shipping: { methodCode: flat, pickupPointRef: "test-city-kyiv-point-1" },
            discountCode: code,
            expectedDiscountTotal: money(discountTotal),
          }),
        );
        expect(answer.status).toBe(409);
        expect(answer.body.code).toBe("shipping_changed");
        expect((answer.body as { shipping?: unknown }).shipping).toEqual(listed);
        await expectNothingPersisted();
      },
    );

    it("feature off: a stale code echo is cart_changed, then a code-free submit at the refreshed full total succeeds", async () => {
      const { flat } = await tenPercentCart();
      const offShopper = new Shopper(off.baseUrl);
      offShopper.setCookie("fluxkit_cart", who.cookie("fluxkit_cart") ?? "");
      const stale = await place(
        checkoutBody(970, {
          shipping: { methodCode: flat },
          discountCode: "TENPCT",
          expectedDiscountTotal: money(-100),
        }),
        randomUUID(),
        offShopper,
      );
      expect(stale.status).toBe(409);
      expect(stale.body).toMatchObject({
        code: "cart_changed",
        cart: { discount: null, discountTotal: money(0), total: money(1000) },
      });
      const fresh = await place(
        checkoutBody(1070, { shipping: { methodCode: flat } }),
        randomUUID(),
        offShopper,
      );
      expect(fresh.status, JSON.stringify(fresh.body)).toBe(201);
      const rows = await discountRowsOf(pool, orderIds[0] ?? "");
      expect(rows.order).toMatchObject({ discount_total: "0", total_amount: "1070" });
      expect(rows.snapshots).toEqual([]);
      expect(await selectionOf()).toBeNull();
    });
  });

  describe("an unusable code: 409 discount_unavailable with the fresh cart, nothing persists", () => {
    it("the definition is gone between the quote and the submit", async () => {
      definePromo("TENPCT");
      await add((await catalog.simple({ price: 1000, digital: true })).variantId);
      await apply("TENPCT");
      fixturePromo.remove("TENPCT");
      const answer = await place(
        checkoutBody(900, {
          shippingAddress: undefined,
          discountCode: "TENPCT",
          expectedDiscountTotal: money(-100),
        }),
      );
      expect(answer.status).toBe(409);
      expect(answer.body).toMatchObject({
        code: "discount_unavailable",
        cart: { discount: { code: "TENPCT", status: "invalid" }, total: money(1000) },
      });
      expect(JSON.stringify(answer.body)).not.toMatch(/unavailable_reason|definition/);
      expect(orderIds).toEqual([]);
      expect(await selectionOf()).toEqual({ v: 1, source: "promo", code: "TENPCT" });
    });

    it("the 409 discount_unavailable and cart_changed bodies with a code validate against ProblemDetailsDoc", async () => {
      const problem = await openApiComponentValidator("ProblemDetailsDoc");
      const document = await readOpenApiDocument();
      const cartMember = document.components.schemas["ProblemDetailsDoc"] as {
        properties: Record<string, { description?: string }>;
      };
      expect(cartMember.properties["cart"]?.description).toMatch(/`discount_unavailable`/);
      definePromo("TENPCT");
      await add((await catalog.simple({ price: 1000, digital: true })).variantId);
      await apply("TENPCT");
      const changed = await place(
        checkoutBody(900, {
          shippingAddress: undefined,
          discountCode: "TENPCT",
          expectedDiscountTotal: money(-99),
        }),
      );
      expect(changed.body).toMatchObject({
        status: 409,
        code: "cart_changed",
        cart: { discount: { code: "TENPCT" } },
      });
      fixturePromo.remove("TENPCT");
      const unavailable = await place(
        checkoutBody(900, {
          shippingAddress: undefined,
          discountCode: "TENPCT",
          expectedDiscountTotal: money(-100),
        }),
      );
      expect(unavailable.body).toMatchObject({
        status: 409,
        code: "discount_unavailable",
        cart: { discount: { status: "invalid" } },
      });
      for (const body of [changed.body, unavailable.body]) {
        const checked = problem.safeParse(body);
        expect(checked.success, JSON.stringify(checked.error?.issues)).toBe(true);
      }
      // `cart` is checked against the full cart schema, not an open object.
      expect(problem.safeParse({ ...unavailable.body, cart: { total: money(1000) } }).success).toBe(
        false,
      );
    });

    it("a guest with a code that has a per-customer limit (owner answer 4A)", async () => {
      const definition = definePromo("TENPCT");
      await add((await catalog.simple({ price: 1000, digital: true })).variantId);
      await apply("TENPCT");
      fixturePromo.define("TENPCT", {
        ...definition,
        limits: { totalUses: null, usesPerCustomer: 1 },
      });
      const answer = await place(
        checkoutBody(900, {
          shippingAddress: undefined,
          discountCode: "TENPCT",
          expectedDiscountTotal: money(-100),
        }),
      );
      expect(answer.status).toBe(409);
      expect(answer.body.code).toBe("discount_unavailable");
      expect(await snapshotOrdersOf(pool, definition.definitionId)).toEqual([]);
    });
  });

  it("a stock refusal after the order insert rolls everything back: no order, snapshot, adjustment, event or cleared selection", async () => {
    const definition = definePromo("TENPCT");
    const scarce = await catalog.simple({
      price: 1000,
      digital: true,
      trackInventory: true,
      onHand: 1,
    });
    await add(scarce.variantId, 2);
    await apply("TENPCT");
    const answer = await place(
      checkoutBody(1800, {
        shippingAddress: undefined,
        discountCode: "TENPCT",
        expectedDiscountTotal: money(-200),
      }),
    );
    expect(answer.status).toBe(409);
    expect(answer.body.code).toBe("checkout_refused");
    expect(orderIds).toEqual([]);
    expect(await snapshotOrdersOf(pool, definition.definitionId)).toEqual([]);
    expect(await selectionOf()).toEqual({ v: 1, source: "promo", code: "TENPCT" });
    expect(await cartLineCount()).toBe(1);
  });

  it("puts no code and no contact data into logs, events or error answers (PII sentinel)", async () => {
    const subject = sentinelSubject(1, catalog.runId);
    const secretCode = `SENTINELCODE${catalog.runId.toUpperCase()}`;
    const logged: string[] = [];
    const spies = (["log", "warn", "error", "debug", "verbose"] as const).map((level) =>
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(JSON.stringify(args));
      }),
    );
    try {
      definePromo(secretCode);
      await add((await catalog.simple({ price: 1000, digital: true })).variantId);
      await apply(secretCode);
      const body = checkoutBody(900, {
        shippingAddress: undefined,
        email: subject.email,
        phone: subject.phone,
        firstName: subject.firstName,
        lastName: subject.lastName,
        discountCode: secretCode,
        expectedDiscountTotal: money(-100),
      });
      const refused = await place({ ...body, expectedDiscountTotal: money(-99) });
      fixturePromo.remove(secretCode);
      const unavailable = await place(body);
      definePromo(secretCode);
      const placed = await place(body);
      expect(placed.status, JSON.stringify(placed.body)).toBe(201);
      const values = [...subject.values, secretCode];
      for (const answer of [refused, unavailable]) {
        const problem: Record<string, unknown> = { ...answer.body, cart: undefined };
        expect(sentinelsIn(JSON.stringify(problem), values)).toEqual([]);
      }
      const events = await pool.query<{ payload: unknown }>(
        "select payload from domain_event where aggregate_id = $1",
        [orderIds[0]],
      );
      expect(sentinelsIn(JSON.stringify(events.rows), values)).toEqual([]);
      expect(sentinelsIn(logged.join("\n"), values)).toEqual([]);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("with a method required and none chosen, answers shipping_method_required as without a code", async () => {
    definePromo("TENPCT");
    await methods.add({ type: "flat", amount: 70 });
    await add((await catalog.simple({ price: 1000 })).variantId);
    await apply("TENPCT");
    const answer = await place(
      checkoutBody(900, { discountCode: "TENPCT", expectedDiscountTotal: money(0) }),
    );
    expect(answer.status).toBe(400);
    expect(answer.body.code).toBe("shipping_method_required");
  });
});
