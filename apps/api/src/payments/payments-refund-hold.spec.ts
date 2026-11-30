import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { barrier } from "../test/barrier.js";
import { http } from "../test/http.js";
import type { PaymentWorld } from "../test/payment-world.js";
import { offerStubOnlyWayForPay } from "../test/reference-recovery-world.js";
import { startRefundWorld, type RefundScenarios } from "../test/refund-world.js";

/**
 * ADR 0062 §4 against real Postgres/Redis with the TEST-ONLY WayForPay-shaped fixture provider (synthetic, not vendor
 * evidence): the journal-derived refund hold blocks automatic admission, manual admission, queued sends and job 11,
 * whatever the attention flag says.
 */
describe("journal-derived refund hold (real Postgres/Redis)", () => {
  let world: PaymentWorld;
  let scenarios: RefundScenarios;

  beforeAll(async () => {
    // Long enough that a paused provider call is not cut by the API timeout mid-scenario.
    ({ world, scenarios } = await startRefundWorld({ paymentCallTimeoutMs: 30_000 }));
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    scenarios.reset();
  });

  afterAll(async () => {
    if (world !== undefined) await world.stop();
  });

  /** A WayForPay attempt created through the real create path (TEST ONLY: `offerStubOnlyWayForPay`). */
  async function createdReference() {
    const placed = await world.place();
    offerStubOnlyWayForPay(world, scenarios.provider);
    const created = await world.createService.createPaymentForOrder({
      orderId: placed.id,
      idempotencyKey: randomUUID(),
      createdBy: "guest",
      providerCode: "wayforpay",
    });
    if (created.kind !== "created") throw new Error(`fixture create answered ${created.kind}`);
    return { orderId: placed.id, paymentId: created.payment.paymentId, total: placed.total };
  }

  /** The fixture's current state as a signed callback, through the real webhook route. */
  async function signedCallback(paymentId: string) {
    const answer = await world.webhook(scenarios.provider.webhookFor(paymentId), {
      provider: "wayforpay",
    });
    expect(answer.status).toBe(200);
  }

  it("a late Approved after cancellation with an unexplained RefundInProcessing queues no automatic refund: attention and a durable obligation note, attention clear releases nothing", async () => {
    const target = await createdReference();
    expect((await world.orders.cancel(target.orderId)).status).toBe(200);
    const source = scenarios.provider.source;
    source.setUnknownStatus(target.paymentId, "RefundInProcessing");
    await signedCallback(target.paymentId);
    source.setStatus(target.paymentId, "succeeded");
    // Back from the raw refund word to the fixture's own Approved.
    source.invoice(target.paymentId).rawStatusOverride = null;
    await signedCallback(target.paymentId);

    expect(await world.payment(target.paymentId)).toMatchObject({
      status: "succeeded",
      order_outcome: "order_not_payable",
      needs_attention: true,
    });
    expect(await world.refundsOf(target.paymentId)).toEqual([]);
    const obligation = `system:refund-obligation:${target.paymentId}:late_payment`;
    const notes = async () =>
      (await world.eventsOf(target.paymentId)).filter((entry) => entry.dedupe_key === obligation);
    expect(await notes()).toEqual([expect.objectContaining({ source: "system", applied: false })]);

    await http(world.app.baseUrl, "POST", `/admin/payments/${target.paymentId}/attention/clear`);
    expect((await world.payment(target.paymentId)).needs_attention).toBe(false);
    await world.job11(new Date(world.clock.now().getTime() + 3_600_000));
    expect((await scenarios.requestRefund(target)).status).toBe(409);
    expect(await world.refundsOf(target.paymentId)).toEqual([]);
    expect(scenarios.transportsOf(target.paymentId)).toBe(0);
    expect(await notes()).toHaveLength(1);
  });

  it.each([
    ["webhook", "RefundInProcessing"],
    ["webhook", "Voided"],
    ["poll", "Refunded"],
  ])(
    "a %s %s observation blocks manual admission, queued sends and job 11, attention clear included",
    async (source, status) => {
      const target = await scenarios.paid();
      await scenarios.journalIndication(target, status, source);
      // No other refund exists, so only the hold can refuse this one.
      const manual = await scenarios.requestRefund(target);
      expect(manual.status).toBe(409);
      expect(manual.body.rule).toBe("refund_not_allowed");
      expect(await world.refundsOf(target.paymentId)).toEqual([]);
      // An already-queued automatic refund (the late-payment row shape): only job 11 or a direct send would send it.
      const automatic = await world.pool.query<{ id: string }>(
        `insert into payment_refund (payment_id, amount, currency, payment_amount, status, reason, created_at, updated_at)
       values ($1, $2, 'UAH', $2, 'requested', 'late_payment', $3, $3) returning id`,
        [target.paymentId, target.total, world.clock.now()],
      );
      const automaticId = automatic.rows[0]?.id ?? "";

      expect(await world.refunds.sendRefund(automaticId, world.clock.now())).toEqual({
        kind: "skipped",
      });
      expect(await world.payment(target.paymentId)).toMatchObject({ needs_attention: true });
      await http(world.app.baseUrl, "POST", `/admin/payments/${target.paymentId}/attention/clear`);
      expect((await world.payment(target.paymentId)).needs_attention).toBe(false);
      expect(await world.refunds.sendRefund(automaticId, world.clock.now())).toEqual({
        kind: "skipped",
      });
      await world.job11(new Date(world.clock.now().getTime() + 3_600_000));
      expect((await scenarios.requestRefund(target)).status).toBe(409);
      expect(scenarios.transportsOf(target.paymentId)).toBe(0);
      expect(await world.refundsOf(target.paymentId)).toEqual([
        expect.objectContaining({ id: automaticId, status: "requested" }),
      ]);
      expect(
        (await world.eventsOf(target.paymentId)).filter((entry) =>
          entry.dedupe_key?.startsWith(`system:refund-send:${automaticId}:`),
        ),
      ).toEqual([]);
    },
  );

  it("the final pre-send check inside the gate sees an indication that arrived after the claim", async () => {
    const target = await scenarios.requested();
    const pause = barrier();
    scenarios.provider.beforeRefundGate = pause.wait;
    const worker = world.refunds.sendRefund(target.refundId, world.clock.now());
    await pause.ready;
    await scenarios.journalIndication(target, "Refunded");
    pause.release();
    expect(await worker).toEqual({ kind: "skipped" });
    expect(scenarios.transportsOf(target.paymentId)).toBe(0);
    expect(await scenarios.refundRow(target.refundId)).toMatchObject({ status: "requested" });
    expect(await world.payment(target.paymentId)).toMatchObject({
      needs_attention: true,
      attention_code: "external_reversal",
    });
  });

  it("never holds a legacy provider: the same raw word on a fake-provider attempt changes nothing", async () => {
    const target = await scenarios.legacyPaid();
    await scenarios.journalIndication(target, "Refunded");
    const refundSpy = vi.spyOn(world.provider(), "refund");
    const answer = await scenarios.requestRefund(target);
    expect(answer.status, JSON.stringify(answer.body)).toBe(202);
    expect(answer.body.refund.status).toBe("succeeded");
    // Legacy providers keep the two-argument call.
    expect(refundSpy.mock.calls.map((call) => call.length)).toEqual([2]);
  });
});
