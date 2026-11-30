import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PaymentWorld } from "../test/payment-world.js";
import { testPaymentProviders } from "../test/test-payment-provider.js";
import { startApp } from "../test/app.js";
import { PaymentFactsService } from "./payment-facts.service.js";
import { PaymentProviders } from "./registry/payment-providers.js";
import { AdminPaymentsService } from "./admin/admin-payments.service.js";
import {
  ReferenceTestPaymentProvider,
  referenceTestPaymentProviders,
} from "../test/reference-provider.js";
import { offerStubOnlyWayForPay } from "../test/reference-recovery-world.js";

describe("WayForPay precedence (real Postgres/Redis; TEST ONLY provider)", () => {
  let world: PaymentWorld;
  let provider: ReferenceTestPaymentProvider;
  beforeAll(async () => {
    world = await PaymentWorld.start({
      extraPaymentProviders: [...testPaymentProviders(), ...referenceTestPaymentProviders()],
    });
    provider = world.app.app.get(ReferenceTestPaymentProvider);
  });
  beforeEach(() => {
    vi.restoreAllMocks();
    // WayForPay is stub-only (ADR 0062 §7): the TEST ONLY fixture is offered explicitly, as the real gate would refuse it.
    offerStubOnlyWayForPay(world, provider);
    provider.source.reset();
    world.clock.advanceMinutes(1);
  });
  afterAll(async () => {
    if (world !== undefined) await world.stop();
  });

  async function notify(id: string) {
    expect(await world.webhook(provider.webhookFor(id), { provider: "wayforpay" })).toEqual({
      status: 200,
      text: "",
    });
  }

  async function attempt() {
    const placed = await world.place();
    const id = randomUUID();
    const expiresAt = new Date(world.clock.now().getTime() + 20 * 60_000);
    // TEST ONLY seed of an already-issued invoice. New-work eligibility/wiring is PR2 step 5.
    const answer = await provider.createPayment(
      {
        paymentId: id,
        orderNumber: placed.number,
        amount: { amount: placed.total, currency: "UAH" },
        description: "Synthetic ordering fixture",
        lines: [],
        returnUrl: "https://shop.example.test/uk/payment/return",
        webhookUrl: "https://shop.example.test/webhooks/payments/wayforpay",
        expiresAt,
      },
      new AbortController().signal,
    );
    if (!answer.ok) throw new Error("synthetic invoice setup failed");
    await world.pool.query(
      `insert into payment
      (id, order_id, provider_code, provider_payment_id, amount, currency, status,
       redirect_url, expires_at, next_check_at, created_by, idempotency_key)
      values ($1::uuid, $2::uuid, 'wayforpay', $1::uuid::text, $3, 'UAH', 'awaiting_customer', $4, $5, $5, 'guest', $6::uuid)`,
      [id, placed.id, placed.total, answer.value.redirectUrl, expiresAt, randomUUID()],
    );
    return { placed, paymentId: id, invoiceId: id };
  }

  it("retains settlement metadata after an unknown observation", async () => {
    const { placed, paymentId, invoiceId } = await attempt();
    provider.source.setStatus(invoiceId, "succeeded");
    await notify(invoiceId);
    provider.source.setUnknownStatus(invoiceId, "RefundInProcessing");
    await notify(invoiceId);
    expect(await world.payment(paymentId)).toMatchObject({
      status: "succeeded",
      provider_status: "Approved",
      provider_modified_at: new Date(0),
      card_system: "visa",
      card_last4: "4242",
      final_amount: null,
      refunded_amount: 0,
      order_outcome: "applied",
      needs_attention: true,
    });
    expect(await world.eventTypes(placed.id)).toEqual(["order.placed", "order.paid"]);
  });

  it("accepts Expired -> Approved once under concurrent replays with one order/stock effect", async () => {
    const { placed, paymentId, invoiceId } = await attempt();
    provider.source.setStatus(invoiceId, "expired");
    await notify(invoiceId);
    expect((await world.payment(paymentId)).status).toBe("expired");
    provider.source.setStatus(invoiceId, "succeeded");
    await world.warmPool();
    await Promise.all(Array.from({ length: 4 }, () => notify(invoiceId)));
    expect(await world.payment(paymentId)).toMatchObject({
      status: "succeeded",
      order_outcome: "applied",
    });
    expect(await world.eventTypes(placed.id)).toEqual(["order.placed", "order.paid"]);
    const stock = await world.pool.query<{ on_hand: number; reserved: number }>(
      "select on_hand, reserved from inventory_level where variant_id = $1",
      [placed.lines[0]?.variantId],
    );
    expect(stock.rows).toEqual([{ on_hand: 49, reserved: 0 }]);
  });

  it.each(["", "2099-01-01T00:00:00.000Z"])(
    "ignores unsigned modifiedDate %j and callback money, then accepts Approved",
    async (modifiedDate) => {
      const { placed, paymentId, invoiceId } = await attempt();
      provider.source.setUnknownStatus(invoiceId, "RefundInProcessing");
      const input = provider.webhookFor(invoiceId);
      const body = JSON.parse(Buffer.from(input.rawBody).toString("utf8"));
      expect(
        (
          await world.webhook(
            {
              ...input,
              rawBody: Buffer.from(
                JSON.stringify({
                  ...body,
                  modifiedDate,
                  processingDate: modifiedDate,
                  settlementDate: modifiedDate,
                  finalAmount: 0,
                  refundAmount: 2000,
                }),
              ),
            },
            { provider: "wayforpay" },
          )
        ).status,
      ).toBe(200);
      expect(await world.payment(paymentId)).toMatchObject({
        status: "awaiting_customer",
        provider_status: null,
        provider_modified_at: null,
        final_amount: null,
        refunded_amount: 0,
      });
      provider.source.setStatus(invoiceId, "succeeded");
      provider.source.invoice(invoiceId).rawStatusOverride = null;
      await notify(invoiceId);
      expect((await world.orderStatus(placed.id)).status).toBe("paid");
    },
  );

  it("a processing resync after success preserves the settled view and projects no provider clock", async () => {
    const { placed, paymentId, invoiceId } = await attempt();
    provider.source.setStatus(invoiceId, "succeeded");
    await notify(invoiceId);
    provider.source.setStatus(invoiceId, "processing");
    const admin = world.app.app.get(AdminPaymentsService);
    const view = await admin.resync(placed.id, paymentId);
    expect(view).toMatchObject({
      status: "succeeded",
      providerStatus: "Approved",
      providerModifiedAt: null,
    });
    expect(view.history.every((entry) => entry.providerModifiedAt === null)).toBe(true);
    expect(await world.eventTypes(placed.id)).toEqual(["order.placed", "order.paid"]);
  });

  it("retains the bound provider policy when availability disappears after a read starts", async () => {
    const { paymentId, invoiceId } = await attempt();
    provider.source.setStatus(invoiceId, "succeeded");
    await notify(invoiceId);
    provider.source.setUnknownStatus(invoiceId, "RefundInProcessing");
    const inFlightFact = provider.factOf(invoiceId);
    const disabled = await startApp({ clock: world.clock, extraPaymentProviders: [] });
    try {
      expect(
        await disabled.app.get(PaymentProviders).forPayment({
          providerCode: "wayforpay",
          integrationCredentialVersionId: null,
        }),
      ).toBeUndefined();
      await disabled.app.get(PaymentFactsService).applyProviderFact({
        providerCode: "wayforpay",
        source: "poll",
        readPaymentId: paymentId,
        fact: inFlightFact,
        now: world.clock.now(),
      });
      expect(await world.payment(paymentId)).toMatchObject({
        status: "succeeded",
        provider_status: "Approved",
        final_amount: null,
        refunded_amount: 0,
        order_outcome: "applied",
      });
    } finally {
      await disabled.app.close();
    }
  });
});
