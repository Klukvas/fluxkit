import { randomUUID } from "node:crypto";
import { MAX_AMOUNT } from "@fluxkit/core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cleanupOrders,
  definePromo,
  discountRowsOf,
  money,
  snapshotOrdersOf,
  TestShippingMethods,
} from "../test/discount-checkout.js";
import { fixturePromo } from "../test/fixtures/features/promo/index.js";
import { http } from "../test/http.js";
import { FIXTURE_FEATURES_DIR } from "../test/notebook-feature.js";
import { checkoutAs, checkoutBody, orderRow } from "../test/order-http.js";
import { PaymentWorld } from "../test/payment-world.js";
import { Shopper } from "../test/shopper.js";

interface Placed {
  readonly id: string;
  readonly number: string;
  readonly accessToken: string;
  readonly total: number;
}

/**
 * Discounts plan 8 and 12 ("combined acceptance"), PR 2 stage A3: a discounted order is paid with its immutable discounted
 * `total_amount` (the online attempt, the form handoff), its provider basket is left empty because the gross lines do
 * not add up to the discounted amount (never a gross basket with a smaller invoice, never a negative line), a zero total
 * takes the existing manual path, refunds stay capped by the discounted paid amount, and a code combines with every
 * payment choice of payment choice #372.
 */
describe("payments of discounted orders (real Postgres, test payment provider, fixture adjuster)", () => {
  let world: PaymentWorld;
  const orderIds: string[] = [];

  beforeAll(async () => {
    world = await PaymentWorld.start({
      enabledFeatures: ["promo"],
      featuresDir: FIXTURE_FEATURES_DIR,
    });
  });
  beforeEach(() => {
    world.resetProvider();
    world.clock.advanceMinutes(1);
    fixturePromo.reset();
  });
  afterEach(async () => {
    await cleanupOrders(world.pool, orderIds.splice(0));
  });
  afterAll(async () => {
    await world.stop();
  });

  async function paymentMethodOf(orderId: string): Promise<string | null> {
    const result = await world.pool.query<{ payment_method: string | null }>(
      "select payment_method from sales_order where id = $1",
      [orderId],
    );
    return result.rows[0]?.payment_method ?? null;
  }

  /** Two units of 1500 (digital), `code` applied (10% unless defined otherwise), placed by a guest. */
  async function placeDiscounted(
    code: string,
    discount: number,
    extra: Record<string, unknown> = {},
  ): Promise<Placed> {
    const who = new Shopper(world.app.baseUrl);
    const { variantId } = await world.orders.catalog.simple({ price: 1_500, digital: true });
    expect((await who.post("/store/cart/items", { variantId, quantity: 2 })).status).toBe(200);
    expect((await who.request("PUT", "/store/cart/promo", { body: { code } })).status).toBe(200);
    const total = 3_000 - discount;
    const answer = await checkoutAs(
      who,
      checkoutBody(total, {
        shippingAddress: undefined,
        email: `discounted-${randomUUID()}@example.test`,
        discountCode: code,
        expectedDiscountTotal: money(-discount),
        ...extra,
      }),
    );
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    const row = await orderRow(world.pool, answer.body.order?.number ?? "");
    orderIds.push(row.id);
    return { id: row.id, number: row.number, accessToken: answer.body.accessToken ?? "", total };
  }

  it("creates the attempt for the discounted total with an empty basket (the gross lines do not add up to it)", async () => {
    definePromo("TENPCT");
    const placed = await placeDiscounted("TENPCT", 300);
    expect(await orderRow(world.pool, placed.number)).toMatchObject({ total_amount: "2700" });
    const created = await world.created(placed);
    expect((await world.payment(created.paymentId)).amount).toBe(2_700);
    const [request] = world.provider().creates;
    expect(request?.amount).toEqual(money(2_700));
    expect(request?.lines).toEqual([]);
  });

  it("hands the discounted amount to a form-handoff provider (the LiqPay signed data)", async () => {
    definePromo("TENPCT");
    world.provider().formHandoff = true;
    const placed = await placeDiscounted("TENPCT", 300);
    const created = await http<{ paymentId: string }>(
      world.app.baseUrl,
      "POST",
      "/store/orders/payments",
      {
        body: { number: placed.number, accessToken: placed.accessToken },
        headers: { "idempotency-key": randomUUID() },
      },
    );
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const handoff = await http<{ fields: { data: string } }>(
      world.app.baseUrl,
      "POST",
      "/store/orders/payments/handoff",
      {
        body: {
          number: placed.number,
          accessToken: placed.accessToken,
          paymentId: created.body.paymentId,
        },
      },
    );
    expect(handoff.status, JSON.stringify(handoff.body)).toBe(200);
    const signed = JSON.parse(Buffer.from(handoff.body.fields.data, "base64").toString("utf8")) as {
      amount: number;
    };
    expect(signed.amount).toBe(2_700);
  });

  it("refuses a refund above the discounted paid amount and accepts exactly that amount", async () => {
    definePromo("TENPCT");
    const placed = await placeDiscounted("TENPCT", 300);
    const created = await world.created(placed);
    world.provider().setStatus(created.invoiceId, "succeeded");
    await world.notify(created.invoiceId);
    expect((await world.orderStatus(placed.id)).status).toBe("paid");
    const refund = (amount: number) =>
      world.refunds.requestAdminRefund({
        orderId: placed.id,
        paymentId: created.paymentId,
        adminId: world.orders.ownerId,
        amount: money(amount),
        note: "test",
        idempotencyKey: randomUUID(),
        now: new Date(),
      });
    expect(await refund(2_701)).toMatchObject({ kind: "refused" });
    expect(await refund(2_700)).toMatchObject({ kind: "requested" });
  });

  it("a zero total (a 100% code) takes the manual path: no method, no online attempt, marked paid with 0", async () => {
    definePromo("FREE", { benefit: { type: "percentage", basisPoints: 10_000 } });
    const placed = await placeDiscounted("FREE", 3_000, { paymentMethod: "fake" });
    expect(await orderRow(world.pool, placed.number)).toMatchObject({
      total_amount: "0",
      discount_total: "-3000",
    });
    expect(await paymentMethodOf(placed.id)).toBeNull();
    const attempt = await world.create(placed);
    expect(attempt.kind).not.toBe("created");
    expect(world.provider().creates).toEqual([]);
    const paid = await world.orderService.markPaidManually(
      placed.id,
      { amount: money(0), providerReference: `manual-${randomUUID()}`, source: "manual" },
      { type: "admin", adminId: world.orders.ownerId },
    );
    expect(paid, JSON.stringify(paid)).toMatchObject({ ok: true });
  });

  it("payment method discovery prices the cart's code: a 100% code is a zero total with the manual fallback", async () => {
    definePromo("FREE", { benefit: { type: "percentage", basisPoints: 10_000 } });
    const who = new Shopper(world.app.baseUrl);
    const { variantId } = await world.orders.catalog.simple({ price: 1_500, digital: true });
    await who.post("/store/cart/items", { variantId, quantity: 1 });
    const before = await who.post("/store/checkout/payment-methods", {});
    expect(before.body).toMatchObject({ methods: [{ code: "fake" }] });
    await who.request("PUT", "/store/cart/promo", { body: { code: "FREE" } });
    const after = await who.post("/store/checkout/payment-methods", {});
    expect(after.status, JSON.stringify(after.body)).toBe(200);
    expect(after.body).toEqual({
      methods: [],
      manualFallback: true,
      reasons: [{ code: null, reason: "zero_total" }],
    });
  });

  describe("discovery prices the cart's code with the chosen method (as the placement does)", () => {
    let methods: TestShippingMethods;
    const shippingTo = (methodCode: string) => ({
      shipping: { methodCode },
      shippingAddress: checkoutBody(0).shippingAddress,
    });

    beforeEach(async () => {
      methods = new TestShippingMethods(world.pool);
      await methods.isolate();
    });
    afterEach(async () => {
      await methods.restore();
    });

    async function cartWithCode(price: number, code: string): Promise<Shopper> {
      const who = new Shopper(world.app.baseUrl);
      const { variantId } = await world.orders.catalog.simple({ price });
      expect((await who.post("/store/cart/items", { variantId, quantity: 1 })).status).toBe(200);
      expect((await who.request("PUT", "/store/cart/promo", { body: { code } })).status).toBe(200);
      return who;
    }

    async function placeWith(who: Shopper, body: Record<string, unknown>) {
      const answer = await checkoutAs(who, body);
      expect(answer.status, JSON.stringify(answer.body)).toBe(201);
      const row = await orderRow(world.pool, answer.body.order?.number ?? "");
      orderIds.push(row.id);
      return row;
    }

    it("subtotal MAX_AMOUNT + shipping 1 + a free-shipping code: discovery offers the online method the placement accepts", async () => {
      definePromo("SHIPFREE", { benefit: { type: "free_shipping" } });
      const flat = await methods.add({ type: "flat", amount: 1 });
      const who = await cartWithCode(MAX_AMOUNT, "SHIPFREE");
      const discovery = await who.post("/store/checkout/payment-methods", shippingTo(flat));
      expect(discovery.status, JSON.stringify(discovery.body)).toBe(200);
      expect(discovery.body).toMatchObject({ methods: [{ code: "fake" }], manualFallback: false });
      const row = await placeWith(
        who,
        checkoutBody(MAX_AMOUNT, {
          ...shippingTo(flat),
          email: `discovery-${randomUUID()}@example.test`,
          paymentMethod: "fake",
          discountCode: "SHIPFREE",
          expectedDiscountTotal: money(-1),
        }),
      );
      expect(row).toMatchObject({ total_amount: String(MAX_AMOUNT) });
      expect(await paymentMethodOf(row.id)).toBe("fake");
    });

    it("zero-priced goods + a positive shop charge + a free-shipping code: discovery is total 0 and manual only, as the placement", async () => {
      definePromo("SHIPFREE", { benefit: { type: "free_shipping" } });
      const flat = await methods.add({ type: "flat", amount: 70 });
      const who = await cartWithCode(0, "SHIPFREE");
      const discovery = await who.post("/store/checkout/payment-methods", shippingTo(flat));
      expect(discovery.status, JSON.stringify(discovery.body)).toBe(200);
      expect(discovery.body).toEqual({
        methods: [],
        manualFallback: true,
        reasons: [{ code: null, reason: "zero_total" }],
      });
      const row = await placeWith(
        who,
        checkoutBody(0, {
          ...shippingTo(flat),
          email: `discovery-${randomUUID()}@example.test`,
          paymentMethod: "fake",
          discountCode: "SHIPFREE",
          expectedDiscountTotal: money(-70),
        }),
      );
      expect(row).toMatchObject({ total_amount: "0" });
      expect(await paymentMethodOf(row.id)).toBeNull();
    });
  });

  it("a late success on an unpaid-cancelled discounted order: refunded as before, no use taken again, no second discount.redeemed", async () => {
    fixturePromo.define("ONCE", {
      definitionId: randomUUID(),
      revision: 1,
      benefit: { type: "percentage", basisPoints: 1000 },
      limits: { totalUses: 1, usesPerCustomer: null },
    });
    const placed = await placeDiscounted("ONCE", 300);
    const { paymentId, invoiceId } = await world.created(placed);
    expect((await world.orders.cancel(placed.id)).status).toBe(200);
    world.provider().setStatus(invoiceId, "succeeded");
    await world.notify(invoiceId);
    expect(await world.payment(paymentId)).toMatchObject({
      status: "succeeded",
      order_outcome: "order_not_payable",
      attention_code: "late_payment",
    });
    expect(await world.refundsOf(paymentId)).toEqual([
      expect.objectContaining({ amount: 2_700, status: "requested", reason: "late_payment" }),
    ]);
    expect(await world.orderStatus(placed.id)).toMatchObject({ status: "cancelled" });
    const types = (await discountRowsOf(world.pool, placed.id)).events.map((event) => event.type);
    expect(types.filter((type) => type === "discount.redeemed")).toHaveLength(1);
    expect(types.filter((type) => type === "discount.released")).toHaveLength(1);
    expect(types).not.toContain("order.paid");
    // The one use stays released: another cart can still apply the code and place an order with it.
    const again = await placeDiscounted("ONCE", 300);
    expect((await discountRowsOf(world.pool, again.id)).snapshots).toHaveLength(1);
  });

  describe("a code with each payment choice of #372", () => {
    it.each([
      ["no method sent", {}],
      ["the online method", { paymentMethod: "fake" }],
    ])("%s: placed with the code and the method stored", async (_name, extra) => {
      definePromo("TENPCT");
      const placed = await placeDiscounted("TENPCT", 300, extra);
      expect(await paymentMethodOf(placed.id)).toBe("paymentMethod" in extra ? "fake" : null);
      expect(await orderRow(world.pool, placed.number)).toMatchObject({ total_amount: "2700" });
    });

    it("cash on delivery is refused as without a code, and nothing of the discount persists", async () => {
      const definition = definePromo("TENPCT");
      const who = new Shopper(world.app.baseUrl);
      const { variantId } = await world.orders.catalog.simple({ price: 1_500, digital: true });
      await who.post("/store/cart/items", { variantId, quantity: 2 });
      await who.request("PUT", "/store/cart/promo", { body: { code: "TENPCT" } });
      const answer = await checkoutAs(
        who,
        checkoutBody(2_700, {
          shippingAddress: undefined,
          paymentMethod: "cod",
          discountCode: "TENPCT",
          expectedDiscountTotal: money(-300),
        }),
      );
      expect(answer.status).toBe(409);
      expect(answer.body).toMatchObject({ rule: "payment_method_unavailable" });
      expect(await snapshotOrdersOf(world.pool, definition.definitionId)).toEqual([]);
    });
  });
});
