import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ShippingOptionsResponse } from "../../shipping/store/shipping-store.schemas.js";
import { startApp, type RunningApp } from "../app.js";
import { CartCatalog } from "../cart-fixtures.js";
import { cartRowsOfToken, type CartResult } from "../cart-helpers.js";
import { cleanupOrders, discountRowsOf, money, TestShippingMethods } from "../discount-checkout.js";
import { requireTestDatabaseUrl } from "../env.js";
import { FakeClock } from "../fake-clock.js";
import { http } from "../http.js";
import { ensureMigrated } from "../migrate.js";
import { checkoutAs, checkoutBody, orderRow } from "../order-http.js";
import { Shopper } from "../shopper.js";
import {
  COUPONS_MIGRATIONS,
  CouponCategories,
  couponCode,
  insertCoupon,
  type CouponRowsInput,
} from "./coupons-world.js";

const START = new Date("2045-05-01T08:00:00.000Z");
const MINUTE = 60_000;
const ROUTE = "/store/cart/coupon";
const GENEROUS = { maxAttempts: 10_000, windowMinutes: 10 };
const RATE_LIMITS = {
  checkout: GENEROUS,
  couponApply: GENEROUS,
  couponApplyCart: GENEROUS,
  couponRemove: GENEROUS,
  couponRemoveCart: GENEROUS,
};

/**
 * Discounts plan 13, PR 3 (C1): the coupons feature loaded by the real API (`FEATURES_ENABLED=coupons`, discovered on disk
 * like in production), with real coupon rows. Its store routes behind the host's cart port; placement through the real
 * checkout with the exact rows; every lifecycle refusal as the generic 409; scopes, removed targets, sale exclusion,
 * minimum and currency; catalog deletion of targets (no foreign key); the feature switched off. Limits and contention:
 * `coupons-limits.spec.ts`.
 */
describe("the coupons feature in the API (real Postgres)", () => {
  const clock = new FakeClock(START);
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const catalog = new CartCatalog(pool);
  const categories = new CouponCategories(pool);
  const methods = new TestShippingMethods(pool);
  const orderIds: string[] = [];
  let running: RunningApp;
  let off: RunningApp;
  let who: Shopper;

  const add = (variantId: string, quantity = 1, shopper = who) =>
    shopper.post<CartResult>("/store/cart/items", { variantId, quantity });
  const apply = (code: string, shopper = who) =>
    shopper.request<CartResult>("PUT", ROUTE, { body: { code } });
  const remove = (shopper = who) => shopper.request<CartResult>("DELETE", ROUTE);
  const optionsOf = async (shopper = who) =>
    (await shopper.get<ShippingOptionsResponse>("/store/shipping/options?country=UA")).body;

  /** An active coupon with a fresh code; answers the code and the definition id. */
  async function coupon(input: Omit<CouponRowsInput, "code"> = {}, prefix = "C") {
    const code = couponCode(prefix);
    return { code, id: await insertCoupon(pool, { code, ...input }) };
  }

  async function place(body: Record<string, unknown>, shopper = who) {
    const result = await checkoutAs(shopper, body, randomUUID());
    if (result.status === 201 && result.body.order !== undefined) {
      orderIds.push((await orderRow(pool, result.body.order.number)).id);
    }
    return result;
  }

  const digitalBody = (total: number, code: string, discount: number) =>
    checkoutBody(total, {
      shippingAddress: undefined,
      discountCode: code,
      expectedDiscountTotal: money(discount),
    });

  async function selectionOf(shopper = who): Promise<unknown> {
    const [row] = await cartRowsOfToken(pool, shopper.cookie("fluxkit_cart") ?? "");
    const result = await pool.query<{ discount_selection: unknown }>(
      "select discount_selection from cart where id = $1",
      [row?.id],
    );
    return result.rows[0]?.discount_selection;
  }

  /** A guest cart with one digital line of `price`. */
  async function digitalCart(price = 1000, shopper = who) {
    const line = await catalog.simple({ price, digital: true });
    expect((await add(line.variantId, 1, shopper)).status).toBe(200);
    return line;
  }

  beforeAll(async () => {
    await ensureMigrated([COUPONS_MIGRATIONS]);
    running = await startApp({ clock, enabledFeatures: ["coupons"], rateLimits: RATE_LIMITS });
    off = await startApp({ clock, rateLimits: RATE_LIMITS });
    await catalog.init();
  });
  beforeEach(async () => {
    clock.advanceMinutes(11);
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
    await categories.cleanup();
    await pool.end();
    // The next spec file starts from the core schema alone (migrate.ts: a spec that passes features resets after itself).
    await ensureMigrated();
  });

  describe("the store routes", () => {
    it("apply stores the selection under source coupons, remove clears it; both no-store", async () => {
      const { code } = await coupon();
      await digitalCart(1000);
      const applied = await apply(` ${code.toLowerCase()} `);
      expect(applied.status, JSON.stringify(applied.body)).toBe(200);
      expect(applied.headers.get("cache-control")).toContain("no-store");
      expect(applied.body).toMatchObject({
        discount: { source: "coupons", code, status: "applied" },
        discountTotal: money(-100),
        total: money(900),
      });
      expect(await selectionOf()).toEqual({ v: 1, source: "coupons", code });
      // The same code again: no change.
      expect((await apply(code)).status).toBe(200);

      const removed = await remove();
      expect(removed.status).toBe(200);
      expect(removed.headers.get("cache-control")).toContain("no-store");
      expect(removed.body).toMatchObject({ discount: null, total: money(1000) });
      expect(await selectionOf()).toBeNull();
      expect((await remove()).status).toBe(200);
    });

    it("needs the store CSRF header, a live cart and a well-formed coupon code", async () => {
      const { code } = await coupon();
      expect((await apply(code)).status).toBe(404);
      expect((await remove()).status).toBe(404);
      await digitalCart();
      const noCsrf = await who.request("PUT", ROUTE, { body: { code }, csrf: false });
      expect(noCsrf.status).toBe(403);
      expect(await selectionOf()).toBeNull();
      const malformed = await apply("ab");
      expect(malformed.status).toBe(400);
      expect(malformed.body).toMatchObject({
        code: "validation_failed",
        errors: [{ path: "code", code: "invalid_format" }],
      });
    });

    it.each([
      ["unknown", null],
      ["inactive", { active: false }],
      ["expired", { endsAt: "past" }],
      ["not yet started", { startsAt: "future" }],
      ["deleted", { deleted: true }],
    ] as const)(
      "%s code: the generic 409 discount_unavailable, the previous code kept",
      async (_, input) => {
        const kept = await coupon();
        await digitalCart();
        expect((await apply(kept.code)).status).toBe(200);
        let code = couponCode("NONE");
        if (input !== null) {
          const now = clock.now().getTime();
          const created = await coupon({
            ...("active" in input ? { active: input.active } : {}),
            ...("deleted" in input ? { deleted: true } : {}),
            ...("endsAt" in input ? { endsAt: new Date(now - MINUTE) } : {}),
            ...("startsAt" in input ? { startsAt: new Date(now + MINUTE) } : {}),
          });
          code = created.code;
        }
        const refused = await apply(code);
        expect(refused.status).toBe(409);
        expect(refused.body).toMatchObject({ code: "discount_unavailable" });
        expect(JSON.stringify(refused.body)).not.toContain(code);
        expect(await selectionOf()).toEqual({ v: 1, source: "coupons", code: kept.code });
      },
    );
  });

  describe("placement through the checkout writes the exact rows", () => {
    it("percentage: item allocations, gross shipping, one negative adjustment, the snapshot of the coupon and discount.redeemed", async () => {
      const { code, id } = await coupon({ basisPoints: 1000, revision: 3 });
      const flat = await methods.add({ type: "flat", amount: 70 });
      const first = await catalog.simple({ price: 3000 });
      const second = await catalog.simple({ price: 1000 });
      await add(first.variantId);
      await add(second.variantId, 2);
      expect((await apply(code)).body).toMatchObject({ total: money(4500) });
      const option = (await optionsOf()).options.find((entry) => entry.methodCode === flat);
      expect(option).toMatchObject({ total: money(4570), discountTotal: money(-500) });

      const placed = await place(
        checkoutBody(4570, {
          shipping: { methodCode: flat },
          discountCode: code.toLowerCase(),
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
          code,
          label: { uk: `Промокод ${code}`, en: `Promo code ${code}` },
          amount: "-500",
          included_in_price: false,
          source: "coupons",
        },
        expect.objectContaining({ kind: "shipping", amount: "70" }),
      ]);
      expect(rows.snapshots).toEqual([
        {
          id: expect.any(String),
          adjustment_id: expect.any(String),
          source: "coupons",
          source_id: id,
          revision: 3,
          code,
          type: "percentage",
          currency: "UAH",
          basis_points: 1000,
          configured_amount: null,
          merchandise_amount: "500",
          shipping_amount: "0",
          created_at: rows.order.placed_at,
        },
      ]);
      expect(rows.events).toEqual([
        {
          type: "discount.redeemed",
          payload: {
            orderId,
            discountSnapshotId: rows.snapshots[0]?.id,
            discountId: id,
            source: "coupons",
          },
        },
        expect.objectContaining({ type: "order.placed" }),
      ]);
      expect(await selectionOf()).toBeNull();
    });

    it("fixed: the currency's amount, capped at the eligible lines", async () => {
      const { code, id } = await coupon({
        type: "fixed",
        currencies: [
          { currency: "UAH", fixedAmount: 999 },
          { currency: "EUR", fixedAmount: 5 },
        ],
      });
      for (const price of [101, 101, 101]) await digitalCart(price);
      expect((await apply(code)).body).toMatchObject({ discountTotal: money(-303) });
      const placed = await place(digitalBody(0, code, -303));
      expect(placed.status, JSON.stringify(placed.body)).toBe(201);
      const rows = await discountRowsOf(pool, orderIds[0] ?? "");
      expect(rows.order).toMatchObject({
        subtotal_amount: "303",
        discount_total: "-303",
        total_amount: "0",
      });
      expect(rows.items.map((item) => item.discount_amount)).toEqual(["101", "101", "101"]);
      expect(rows.snapshots).toMatchObject([
        {
          source: "coupons",
          source_id: id,
          type: "fixed",
          configured_amount: "999",
          merchandise_amount: "303",
          shipping_amount: "0",
        },
      ]);
    });

    it("free shipping: pending until a method is chosen, then the shop charge is waived", async () => {
      const { code, id } = await coupon({ type: "free_shipping" });
      const flat = await methods.add({ type: "flat", amount: 70 });
      const line = await catalog.simple({ price: 1000 });
      await add(line.variantId);
      expect((await apply(code)).body.discount).toEqual({
        source: "coupons",
        code,
        status: "pending_shipping",
      });
      const placed = await place(
        checkoutBody(1000, {
          shipping: { methodCode: flat },
          discountCode: code,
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
      expect(rows.shipping).toEqual({ amount: "70", discount_amount: "70" });
      expect(rows.snapshots).toMatchObject([
        { source_id: id, type: "free_shipping", merchandise_amount: "0", shipping_amount: "70" },
      ]);
    });

    it("checks the definition again at placement: deactivated or expired after the apply is the generic 409, nothing placed", async () => {
      const deactivated = await coupon();
      await digitalCart();
      await apply(deactivated.code);
      await pool.query("update coupon set active = false, revision = revision + 1 where id = $1", [
        deactivated.id,
      ]);
      const refused = await place(digitalBody(900, deactivated.code, -100));
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: "discount_unavailable" });

      const expiring = await coupon({ endsAt: new Date(clock.now().getTime() + MINUTE) });
      const other = new Shopper(running.baseUrl);
      await digitalCart(1000, other);
      expect((await apply(expiring.code, other)).status).toBe(200);
      clock.advanceMinutes(2);
      const late = await place(digitalBody(900, expiring.code, -100), other);
      expect(late.status).toBe(409);
      expect(late.body).toMatchObject({ code: "discount_unavailable" });
      expect(orderIds).toEqual([]);
    });
  });

  describe("the coupon row lock (an admin edit's FOR UPDATE against the placement's FOR SHARE)", () => {
    /** An admin-style edit on another connection: `FOR UPDATE` on the coupon row, then `change`, left uncommitted. */
    async function openEdit(couponId: string, change: string) {
      const client = await pool.connect();
      await client.query("begin");
      await client.query("select id from coupon where id = $1 for update", [couponId]);
      await client.query(change, [couponId]);
      return {
        commit: async () => {
          await client.query("commit");
          client.release();
        },
        abort: async () => {
          await client.query("rollback");
          client.release();
        },
      };
    }

    /** Resolves once a backend waits for a lock in the coupon lookup of a placement (`... for share`). */
    async function waitForBlockedPlacement(): Promise<void> {
      const deadline = Date.now() + 5_000;
      for (;;) {
        const waiting = await pool.query<{ count: string }>(
          `select count(*) as count from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
              and query ilike '%from coupon where code%for share%'`,
        );
        if (Number(waiting.rows[0]?.count) >= 1) return;
        if (Date.now() > deadline)
          throw new Error("the placement did not wait for the coupon lock");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }

    async function snapshotsOf(couponId: string): Promise<number> {
      const result = await pool.query<{ count: number }>(
        "select count(*)::int as count from order_discount where source = 'coupons' and source_id = $1",
        [couponId],
      );
      return result.rows[0]?.count ?? -1;
    }

    it.each([
      [
        "A: the edit deactivates the code",
        "discount_unavailable",
        "update coupon set active = false, revision = revision + 1, updated_at = now() where id = $1",
      ],
      [
        "B: the edit changes the percentage (10 % to 20 %)",
        "cart_changed",
        "update coupon set basis_points = 2000, revision = revision + 1, updated_at = now() where id = $1",
      ],
    ] as const)(
      "%s while a checkout is started: the checkout waits for the edit, then sees it (%s), no order",
      async (_, code, change) => {
        const { id, code: couponCodeValue } = await coupon();
        await digitalCart();
        expect((await apply(couponCodeValue)).status).toBe(200);
        const edit = await openEdit(id, change);
        let placing: ReturnType<typeof place> | undefined;
        try {
          placing = place(digitalBody(900, couponCodeValue, -100));
          await waitForBlockedPlacement();
        } catch (error) {
          await edit.abort();
          throw error;
        }
        await edit.commit();
        const answer = await placing;
        expect(answer.status, JSON.stringify(answer.body)).toBe(409);
        expect(answer.body).toMatchObject({ code });
        expect(orderIds).toEqual([]);
        expect(await snapshotsOf(id)).toBe(0);
      },
    );
  });

  describe("eligibility", () => {
    it("category scope includes a product in a descendant category, and nothing else", async () => {
      const parent = await categories.create();
      const child = await categories.create(parent);
      const inChild = await catalog.simple({ price: 2000, digital: true });
      const elsewhere = await catalog.simple({ price: 1000, digital: true });
      await categories.assign(inChild.productId, child);
      const { code } = await coupon({ scope: "category", targets: [parent] });
      await add(inChild.variantId);
      await add(elsewhere.variantId);
      const applied = await apply(code);
      expect(applied.body).toMatchObject({ discountTotal: money(-200), total: money(2800) });
      const placed = await place(digitalBody(2800, code, -200));
      expect(placed.status, JSON.stringify(placed.body)).toBe(201);
      const rows = await discountRowsOf(pool, orderIds[0] ?? "");
      expect(rows.items).toEqual([
        { variant_id: inChild.variantId, line_total: "2000", discount_amount: "200" },
        { variant_id: elsewhere.variantId, line_total: "1000", discount_amount: "0" },
      ]);
    });

    it("product and variant scopes match only their targets", async () => {
      const product = await catalog.product({ withColors: true });
      const red = await catalog.variant(product.id, { price: 1000, color: "red" });
      const blue = await catalog.variant(product.id, { price: 3000, color: "blue" });
      const other = await catalog.simple({ price: 5000 });
      await add(red);
      await add(blue);
      await add(other.variantId);
      const byProduct = await coupon({ scope: "product", targets: [product.id] });
      expect((await apply(byProduct.code)).body).toMatchObject({ discountTotal: money(-400) });
      const byVariant = await coupon({ scope: "variant", targets: [blue] });
      expect((await apply(byVariant.code)).body).toMatchObject({ discountTotal: money(-300) });
    });

    it("a removed target never matches and never broadens the scope", async () => {
      const gone = await catalog.simple({ price: 1000, digital: true });
      const kept = await catalog.simple({ price: 2000, digital: true });
      const onlyGone = await coupon({ scope: "product", targets: [gone.productId] });
      const both = await coupon({ scope: "product", targets: [gone.productId, kept.productId] });
      await pool.query("delete from product where id = $1", [gone.productId]);
      const stranger = await catalog.simple({ price: 4000, digital: true });
      await add(stranger.variantId);
      expect((await apply(onlyGone.code)).status).toBe(409);
      await add(kept.variantId);
      expect((await apply(both.code)).body).toMatchObject({ discountTotal: money(-200) });
    });

    it("sale items are excluded unless the code allows them", async () => {
      const sale = await catalog.simple({ price: 800, compareAt: 1000, digital: true });
      const regular = await catalog.simple({ price: 2000, digital: true });
      await add(sale.variantId);
      await add(regular.variantId);
      const excluding = await coupon();
      expect((await apply(excluding.code)).body).toMatchObject({ discountTotal: money(-200) });
      const including = await coupon({ allowSaleItems: true });
      expect((await apply(including.code)).body).toMatchObject({ discountTotal: money(-280) });

      const onlySale = new Shopper(running.baseUrl);
      await add(sale.variantId, 1, onlySale);
      expect((await apply(excluding.code, onlySale)).status).toBe(409);
    });

    it("the minimum is checked on the eligible subtotal", async () => {
      const { code } = await coupon({ currencies: [{ currency: "UAH", minimumSubtotal: 2000 }] });
      await digitalCart(1999);
      expect((await apply(code)).status).toBe(409);
      await digitalCart(1);
      expect((await apply(code)).body).toMatchObject({ discountTotal: money(-200) });
    });

    it("a fixed code without the cart's currency is unavailable", async () => {
      const { code } = await coupon({
        type: "fixed",
        currencies: [{ currency: "EUR", fixedAmount: 500 }],
      });
      await digitalCart();
      const refused = await apply(code);
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: "discount_unavailable" });
    });
  });

  it("the catalog can still delete a targeted category, product and variant (no foreign key); the targets stay inert", async () => {
    const category = await categories.create();
    const draft = await catalog.product({ status: "draft", withColors: true });
    const keptVariant = await catalog.variant(draft.id, { color: "red" });
    const droppedVariant = await catalog.variant(draft.id, { color: "blue" });
    const draftProduct = await catalog.product({ status: "draft" });
    await catalog.variant(draftProduct.id, { isDefault: true });
    const byCategory = await coupon({ scope: "category", targets: [category] });
    const byProduct = await coupon({ scope: "product", targets: [draftProduct.id] });
    const byVariant = await coupon({ scope: "variant", targets: [droppedVariant] });

    const admin = (path: string) => http(running.baseUrl, "DELETE", path);
    expect((await admin(`/admin/products/${draft.id}/variants/${droppedVariant}`)).status).toBe(
      204,
    );
    expect((await admin(`/admin/products/${draftProduct.id}`)).status).toBe(204);
    expect((await admin(`/admin/categories/${category}`)).status).toBe(204);

    const targets = await pool.query<{ count: number }>(
      `select (select count(*) from coupon_category where coupon_id = $1)::int
            + (select count(*) from coupon_product where coupon_id = $2)::int
            + (select count(*) from coupon_variant where coupon_id = $3)::int as count`,
      [byCategory.id, byProduct.id, byVariant.id],
    );
    expect(targets.rows[0]?.count).toBe(3);
    await digitalCart();
    for (const { code } of [byCategory, byProduct, byVariant]) {
      expect((await apply(code)).status, code).toBe(409);
    }
    expect(keptVariant).not.toBe(droppedVariant);
  });

  describe("the feature switched off (the same database)", () => {
    it("has no routes, and a stored coupons selection is ignored: the code-free checkout places at the full total", async () => {
      const { code } = await coupon();
      await digitalCart(1000);
      expect((await apply(code)).status).toBe(200);

      const offShopper = new Shopper(off.baseUrl);
      offShopper.setCookie("fluxkit_cart", who.cookie("fluxkit_cart") ?? "");
      expect((await offShopper.request("PUT", ROUTE, { body: { code } })).status).toBe(404);
      expect((await offShopper.request("DELETE", ROUTE)).status).toBe(404);
      const cart = await offShopper.get<CartResult>("/store/cart");
      expect(cart.body).toMatchObject({
        discount: null,
        discountTotal: money(0),
        total: money(1000),
      });
      // The selection is kept for when the feature is back.
      expect(await selectionOf()).toEqual({ v: 1, source: "coupons", code });

      const placed = await place(checkoutBody(1000, { shippingAddress: undefined }), offShopper);
      expect(placed.status, JSON.stringify(placed.body)).toBe(201);
      const rows = await discountRowsOf(pool, orderIds[0] ?? "");
      expect(rows.order).toMatchObject({ discount_total: "0", total_amount: "1000" });
      expect(rows.snapshots).toEqual([]);
    });
  });
});
