import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CartResult } from "../cart-helpers.js";
import { cleanupOrders, money } from "../discount-checkout.js";
import { http } from "../http.js";
import { ensureMigrated } from "../migrate.js";
import { checkoutAs, checkoutBody, orderRow } from "../order-http.js";
import { PaymentWorld } from "../payment-world.js";
import { Shopper } from "../shopper.js";
import { COUPONS_MIGRATIONS, couponCode, insertCoupon } from "./coupons-world.js";

const TTL = 30;
const ROUTE = "/store/cart/coupon";
const GENEROUS = { maxAttempts: 100_000, windowMinutes: 10 };

interface Placed {
  readonly id: string;
  readonly number: string;
  readonly accessToken: string;
}

/**
 * Discounts plan 6.2 and owner answer 1A with real coupons and online payments (PR 3, C3 checklist): a use is released only
 * by an UNPAID cancellation or expiry. An expiry deferred by a payment in flight keeps the use, and the late success that
 * pays the order keeps it for good; a refund later (full, late) keeps it too. Each case proves the use with the code's
 * last use: another cart is refused, and no `discount.released` is written. Plan 8 with a real coupon (owner decision
 * 2026-12-01): a LiqPay-style payment (signed form handoff, one partial refund per payment) of a discounted order, and a
 * 100 % code's zero total on the manual path.
 */
describe("coupon uses and online payments (real Postgres, test payment provider)", () => {
  let world: PaymentWorld;
  const orderIds: string[] = [];

  beforeAll(async () => {
    world = await PaymentWorld.start(
      {
        enabledFeatures: ["coupons"],
        orderPaymentTtlMinutes: TTL,
        rateLimits: {
          checkout: GENEROUS,
          couponApply: GENEROUS,
          couponApplyCart: GENEROUS,
          paymentRefund: GENEROUS,
        },
      },
      [COUPONS_MIGRATIONS],
    );
  });
  beforeEach(() => {
    world.resetProvider();
    world.clock.advanceMinutes(1);
  });
  afterEach(async () => {
    await cleanupOrders(world.pool, orderIds.splice(0));
  });
  afterAll(async () => {
    await world.stop();
    // The next spec file starts from the core schema alone (migrate.ts: a spec that passes features resets after itself).
    await ensureMigrated();
  });

  /** A coupon with one use (10 % off the whole order). */
  async function lastUseCoupon(): Promise<{ code: string; id: string }> {
    const code = couponCode("P");
    return { code, id: await insertCoupon(world.pool, { code, totalLimit: 1 }) };
  }

  /** A guest cart of one digital line of 1000 with `code` applied; answers the apply's status. */
  async function cartWith(code: string): Promise<{ who: Shopper; status: number }> {
    const who = new Shopper(world.app.baseUrl);
    const { variantId } = await world.orders.catalog.simple({ price: 1_000, digital: true });
    expect((await who.post("/store/cart/items", { variantId, quantity: 1 })).status).toBe(200);
    const applied = await who.request<CartResult>("PUT", ROUTE, { body: { code } });
    return { who, status: applied.status };
  }

  /** Places the cart of `cartWith(code)`: 1000 less `discount` (10 % unless the code says otherwise). */
  async function placeWith(code: string, discount = 100): Promise<Placed> {
    const { who, status } = await cartWith(code);
    expect(status).toBe(200);
    const answer = await checkoutAs(
      who,
      checkoutBody(1_000 - discount, {
        shippingAddress: undefined,
        email: `coupon-payment-${randomUUID()}@example.test`,
        discountCode: code,
        expectedDiscountTotal: money(-discount),
      }),
    );
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    const row = await orderRow(world.pool, answer.body.order?.number ?? "");
    orderIds.push(row.id);
    return { id: row.id, number: row.number, accessToken: answer.body.accessToken ?? "" };
  }

  /** The code's one use is taken: another cart is refused at apply, and the order wrote no `discount.released`. */
  async function expectUseKept(code: string, placed: Placed): Promise<void> {
    expect((await cartWith(code)).status).toBe(409);
    expect(await world.eventTypes(placed.id)).not.toContain("discount.released");
  }

  it("an expiry deferred by a payment in flight keeps the use; the late success pays the order and keeps it", async () => {
    const { code } = await lastUseCoupon();
    const placed = await placeWith(code);
    const { paymentId, invoiceId } = await world.created(placed);
    const deadline = (await world.orderStatus(placed.id)).expires_at;
    expect(await world.orderService.expireOne(placed.id, deadline)).toBe("deferred");
    expect((await world.orderStatus(placed.id)).status).toBe("awaiting_payment");
    await expectUseKept(code, placed);

    // The success arrives after the original deadline, inside the deferral.
    world.clock.set(new Date(deadline.getTime() + 5 * 60_000));
    world.provider().setStatus(invoiceId, "succeeded");
    await world.notify(invoiceId);
    expect((await world.payment(paymentId)).status).toBe("succeeded");
    expect((await world.orderStatus(placed.id)).status).toBe("paid");
    await expectUseKept(code, placed);
  });

  it("a late full refund of the paid order keeps the use", async () => {
    const { code } = await lastUseCoupon();
    const placed = await placeWith(code);
    const { paymentId, invoiceId } = await world.created(placed);
    world.provider().setStatus(invoiceId, "succeeded");
    await world.notify(invoiceId);
    expect((await world.orderStatus(placed.id)).status).toBe("paid");

    world.clock.advanceMinutes(60 * 24 * 20);
    const refund = await world.refunds.requestAdminRefund({
      orderId: placed.id,
      paymentId,
      adminId: world.orders.ownerId,
      amount: money(900),
      note: "Late refund",
      idempotencyKey: randomUUID(),
      now: world.clock.now(),
    });
    expect(refund).toMatchObject({ kind: "requested" });
    expect((await world.orderStatus(placed.id)).status).toBe("paid");
    await expectUseKept(code, placed);
  });

  /** An admin refund of `amount` through the real route (sent to the provider after commit). */
  function adminRefund(placed: Placed, paymentId: string, amount: number) {
    return http<{ refund: { status: string }; rule?: string }>(
      world.app.baseUrl,
      "POST",
      `/admin/orders/${placed.id}/payments/${paymentId}/refunds`,
      {
        body: { amount: money(amount), note: "LiqPay single refund" },
        headers: { "idempotency-key": randomUUID() },
      },
    );
  }

  it("LiqPay-style provider: the discounted total is signed and caps the one partial refund; a second refund is refused", async () => {
    // The real LiqPay plugin's capabilities (`@fluxkit/provider-liqpay`, its `capabilities`): form handoff, partial
    // refunds, ONE refund per payment. The API cannot import a provider package; the test provider takes its shape.
    world.provider().formHandoff = true;
    world.provider().multipleRefunds = false;
    const { code } = await lastUseCoupon();
    const placed = await placeWith(code);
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
    const paymentId = created.body.paymentId;
    const handoff = await http<{ fields: { data: string } }>(
      world.app.baseUrl,
      "POST",
      "/store/orders/payments/handoff",
      { body: { number: placed.number, accessToken: placed.accessToken, paymentId } },
    );
    expect(handoff.status, JSON.stringify(handoff.body)).toBe(200);
    const signed = JSON.parse(Buffer.from(handoff.body.fields.data, "base64").toString("utf8")) as {
      amount: number;
    };
    expect(signed.amount).toBe(900);
    const invoiceId = (await world.payment(paymentId)).provider_payment_id ?? "";
    world.provider().setStatus(invoiceId, "succeeded");
    await world.notify(invoiceId);
    expect((await world.orderStatus(placed.id)).status).toBe("paid");
    expect(await world.payment(paymentId)).toMatchObject({ amount: 900, refunded_amount: 0 });

    // The cap is the discounted 900, not the gross 1000: one minor unit above it is refused.
    const over = await adminRefund(placed, paymentId, 901);
    expect(over.status).toBe(409);
    expect(over.body).toMatchObject({ code: "rule_violation", rule: "refund_exceeds_remaining" });
    const first = await adminRefund(placed, paymentId, 400);
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    expect(first.body.refund).toMatchObject({ status: "succeeded" });
    expect(await world.payment(paymentId)).toMatchObject({ amount: 900, refunded_amount: 400 });

    // LiqPay takes one refund per payment: the rest of the discounted cap (500) is still refused.
    const second = await adminRefund(placed, paymentId, 100);
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ code: "rule_violation", rule: "refund_not_allowed" });
    expect(await world.refundsOf(paymentId)).toMatchObject([{ amount: 400, status: "succeeded" }]);
    expect(await world.payment(paymentId)).toMatchObject({ refunded_amount: 400 });
    await expectUseKept(code, placed);
  });

  it("a 100 % coupon makes a zero total: no online attempt, marked paid manually with 0; the use is kept", async () => {
    const code = couponCode("Z");
    await insertCoupon(world.pool, { code, basisPoints: 10_000, totalLimit: 1 });
    const placed = await placeWith(code, 1_000);
    expect(await orderRow(world.pool, placed.number)).toMatchObject({
      total_amount: "0",
      discount_total: "-1000",
    });
    expect((await world.create(placed)).kind).not.toBe("created");
    expect(world.provider().creates).toEqual([]);
    const paid = await world.orderService.markPaidManually(
      placed.id,
      { amount: money(0), providerReference: `manual-${randomUUID()}`, source: "manual" },
      { type: "admin", adminId: world.orders.ownerId },
    );
    expect(paid, JSON.stringify(paid)).toMatchObject({ ok: true });
    expect((await world.orderStatus(placed.id)).status).toBe("paid");
    await expectUseKept(code, placed);
  });
});
