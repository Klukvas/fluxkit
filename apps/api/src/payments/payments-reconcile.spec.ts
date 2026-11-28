import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { JobBudget } from "../jobs/job-budget.js";
import { PaymentWorld } from "../test/payment-world.js";
import { Shopper } from "../test/shopper.js";
import { captureLogs } from "../test/shipping-fixtures.js";

const MINUTE = 60_000;

/**
 * Job 11 `reconcile-payments` and refunds (ADR 0032 decisions 11 and 13): status reads by the backoff, lost webhooks,
 * closing lapsed and unknown creates, invalidation, automatic refunds sent after commit, lost refund answers settled by
 * our refund id and never resent, throttling, budget and starvation. Real Postgres, the in-repo test provider.
 */
describe("payments: job 11 reconcile-payments and refunds (real Postgres)", () => {
  let world: PaymentWorld;

  beforeAll(async () => {
    world = await PaymentWorld.start();
  });

  beforeEach(() => {
    world.resetProvider();
    world.clock.set(new Date(Math.max(Date.now(), world.clock.now().getTime()) + MINUTE));
  });

  afterEach(async () => {
    await world.orders.placed.cleanup();
  });

  afterAll(async () => {
    await world.stop();
  });

  const at = (minutes: number): Date => new Date(world.clock.now().getTime() + minutes * MINUTE);

  /** A processing attempt (its webhook arrived); job 11 is due 1 minute later. */
  async function processing(price = 2_000) {
    const placed = await world.place([{ quantity: 1, price }]);
    const attempt = await world.created(placed);
    world.provider().setStatus(attempt.invoiceId, "processing");
    await world.notify(attempt.invoiceId);
    return { placed, ...attempt };
  }

  /** A succeeded attempt whose order was cancelled before: a late payment with an automatic refund `requested`. */
  async function latePayment(price = 2_000) {
    const placed = await world.place([{ quantity: 1, price }]);
    const attempt = await world.created(placed);
    expect((await world.orders.cancel(placed.id)).status).toBe(200);
    world.provider().setStatus(attempt.invoiceId, "succeeded");
    await world.notify(attempt.invoiceId);
    const [refund] = await world.refundsOf(attempt.paymentId);
    if (refund === undefined) throw new Error("no refund queued");
    return { placed, ...attempt, refundId: refund.id };
  }

  it("pays an order whose success webhook was lost: the status read is applied like a webhook (source poll)", async () => {
    const { placed, paymentId, invoiceId } = await processing();
    world.provider().setStatus(invoiceId, "succeeded");
    expect((await world.job11(at(0))).polled).toBe(0);
    const result = await world.job11(at(1));
    expect(result).toMatchObject({ scanned: 1, polled: 1, failures: [] });
    expect(await world.payment(paymentId)).toMatchObject({
      status: "succeeded",
      order_outcome: "applied",
      next_check_at: null,
    });
    expect((await world.orderStatus(placed.id)).status).toBe("paid");
    const poll = (await world.eventsOf(paymentId)).at(-1);
    expect(poll).toMatchObject({ source: "poll", to_status: "succeeded" });
    expect(poll?.dedupe_key).toMatch(/^poll:success:/);
  });

  it("a read that says nothing new counts a check and backs off 1, 2, 5, 10, 30 minutes, then hourly; journaled once", async () => {
    const { paymentId } = await processing();
    const delays: number[] = [];
    let now = at(1);
    for (let i = 0; i < 6; i += 1) {
      await world.job11(now);
      const row = await world.payment(paymentId);
      delays.push(((row.next_check_at?.getTime() ?? 0) - now.getTime()) / MINUTE);
      now = row.next_check_at ?? now;
    }
    expect(delays).toEqual([1, 2, 5, 10, 30, 60]);
    expect((await world.payment(paymentId)).check_attempts).toBe(6);
    const polls = (await world.eventsOf(paymentId)).filter((row) => row.source === "poll");
    expect(polls).toHaveLength(1);
  });

  it("when the schedule ends a live attempt raises reconcile_gave_up and is still read hourly", async () => {
    const { paymentId } = await processing();
    await world.pool.query(
      "update payment set check_attempts = 53, next_check_at = $2 where id = $1",
      [paymentId, at(1)],
    );
    await world.job11(at(1));
    const row = await world.payment(paymentId);
    expect(row).toMatchObject({ needs_attention: true, attention_code: "reconcile_gave_up" });
    expect(row.next_check_at?.getTime()).toBe(at(61).getTime());
  });

  it("a failing read backs off the same way; one failing attempt never blocks the others", async () => {
    const first = await processing();
    const second = await processing();
    world.provider().failNext({ operation: "getPayment", reason: "unavailable" });
    // Both paid: whichever is read first (equal due times, random ids) fails, the other is applied.
    world.provider().setStatus(first.invoiceId, "succeeded");
    world.provider().setStatus(second.invoiceId, "succeeded");
    const result = await world.job11(at(2));
    expect(result).toMatchObject({ scanned: 2, polled: 1, pollFailures: 1, failures: [] });
    const rows = [await world.payment(first.paymentId), await world.payment(second.paymentId)];
    const failed = rows.find((row) => row.status === "processing");
    expect(failed?.check_attempts).toBe(1);
    expect(rows.filter((row) => row.status === "succeeded")).toHaveLength(1);
  });

  it("an awaiting_customer invoice still unpaid after its end is closed (invalidated) and then invalidated at the provider", async () => {
    const placed = await world.place();
    const { paymentId, invoiceId } = await world.created(placed);
    const end = (await world.payment(paymentId)).expires_at;
    expect((await world.job11(new Date(end.getTime() - 1))).scanned).toBe(0);
    await world.job11(end);
    expect(await world.payment(paymentId)).toMatchObject({
      status: "invalidated",
      redirect_url: null,
    });
    expect((await world.job11(end)).invalidated).toBe(1);
    expect(world.provider().invoice(invoiceId).status).toBe("expired");
    expect((await world.payment(paymentId)).next_check_at).toBeNull();
  });

  it.each([
    ["false cancellation", "created"],
    ["false cancellation", "processing"],
    ["no cancellation capability", "created"],
    ["no cancellation capability", "processing"],
  ] as const)(
    "%s with %s retains bounded observation and never unlocks a replacement",
    async (mode, status) => {
      const placed = await world.place();
      const first = await world.created(placed);
      await world.pool.query(
        "update payment set status='invalidated', redirect_url=null, next_check_at=$2 where id=$1",
        [first.paymentId, world.clock.now()],
      );
      const provider = world.provider();
      const original = provider.invalidatePayment.bind(provider);
      provider.invalidatePayment = async () => ({ ok: true, value: { invalidated: false } });
      if (mode === "no cancellation capability")
        Object.defineProperty(provider, "capabilities", {
          configurable: true,
          value: { ...provider.capabilities, invalidateUnpaid: false },
        });
      provider.setStatus(first.invoiceId, status);
      try {
        expect(await world.create(placed)).toEqual({
          kind: "refused",
          rule: "payment_in_progress",
        });
        await world.job11(at(0));
        const row = await world.payment(first.paymentId);
        expect(row.check_attempts).toBe(1);
        expect(row.next_check_at?.getTime()).toBe(at(1).getTime());
        await world.job11(at(1));
        expect((await world.payment(first.paymentId)).check_attempts).toBe(2);
        expect((await world.payment(first.paymentId)).next_check_at?.getTime()).toBe(
          at(3).getTime(),
        );
        await world.pool.query("update payment set check_attempts=53 where id=$1", [
          first.paymentId,
        ]);
        await world.job11(at(3));
        expect(await world.payment(first.paymentId)).toMatchObject({
          needs_attention: true,
          attention_code: "reconcile_gave_up",
          check_attempts: 54,
          next_check_at: at(63),
        });
        expect(
          (await world.eventsOf(first.paymentId)).some((entry) =>
            entry.dedupe_key?.startsWith("system:cancellation-confirmed:"),
          ),
        ).toBe(false);
        expect(await world.create(placed)).toEqual({
          kind: "refused",
          rule: "payment_in_progress",
        });
      } finally {
        provider.invalidatePayment = original;
        Reflect.deleteProperty(provider, "capabilities");
      }
    },
  );

  it("a create_unknown invoice closed failed stays observed without cancellation capability and detects late success", async () => {
    const placed = await world.place();
    const { paymentId, invoiceId } = await world.created(placed);
    const provider = world.provider();
    const capabilities = provider.capabilities;
    Object.defineProperty(provider, "capabilities", {
      configurable: true,
      value: { ...capabilities, invalidateUnpaid: false },
    });
    try {
      await world.pool.query(
        "update payment set status='create_unknown',redirect_url=null where id=$1",
        [paymentId],
      );
      const end = (await world.payment(paymentId)).expires_at;
      await world.job11(end);
      expect((await world.payment(paymentId)).status).toBe("failed");
      await world.job11(end);
      expect(await world.payment(paymentId)).toMatchObject({
        status: "failed",
        check_attempts: 1,
        next_check_at: new Date(end.getTime() + MINUTE),
      });
      await world.pool.query("update payment set check_attempts=53 where id=$1", [paymentId]);
      const due = new Date(end.getTime() + MINUTE);
      await world.job11(due);
      expect(await world.payment(paymentId)).toMatchObject({
        needs_attention: true,
        attention_code: "reconcile_gave_up",
        check_attempts: 54,
        next_check_at: new Date(due.getTime() + 60 * MINUTE),
      });
      expect((await world.orders.cancel(placed.id)).status).toBe(200);
      provider.setStatus(invoiceId, "succeeded");
      await world.job11(new Date(due.getTime() + 60 * MINUTE));
      expect(await world.payment(paymentId)).toMatchObject({
        status: "succeeded",
        order_outcome: "order_not_payable",
      });
      expect((await world.refundsOf(paymentId))[0]).toMatchObject({
        reason: "late_payment",
        status: "requested",
      });
      expect((await world.payment(paymentId)).next_check_at).not.toBeNull();
      expect(provider.calls.invalidatePayment).toBe(0);
    } finally {
      Reflect.deleteProperty(provider, "capabilities");
    }
  });

  it("confirmed remote invalidation is journaled before replacement admission", async () => {
    const placed = await world.place();
    const first = await world.created(placed);
    await world.pool.query(
      "update payment set status='invalidated', redirect_url=null, next_check_at=$2 where id=$1",
      [first.paymentId, world.clock.now()],
    );
    expect(await world.create(placed)).toEqual({ kind: "refused", rule: "payment_in_progress" });
    await world.job11(at(0));
    expect(
      (await world.eventsOf(first.paymentId)).some((entry) =>
        entry.dedupe_key?.startsWith(`system:cancellation-confirmed:${first.paymentId}:`),
      ),
    ).toBe(true);
    expect((await world.create(placed)).kind).toBe("created");
  });

  it.each(["created", "processing"] as const)(
    "a second confirmed cancellation after a %s contradiction resolves work and admits replacement",
    async (status) => {
      const placed = await world.place();
      const { paymentId, invoiceId } = await world.created(placed);
      await world.pool.query(
        "update payment set status='invalidated',redirect_url=null,next_check_at=$2 where id=$1",
        [paymentId, world.clock.now()],
      );
      await world.job11(at(0));
      expect((await world.payment(paymentId)).next_check_at).toBeNull();

      const provider = world.provider();
      provider.setStatus(invoiceId, status);
      await world.notify(invoiceId);
      expect((await world.payment(paymentId)).next_check_at).not.toBeNull();
      expect(await world.create(placed)).toEqual({ kind: "refused", rule: "payment_in_progress" });
      const shopper = new Shopper(world.app.baseUrl);
      const selectMethod = () =>
        shopper.post("/store/orders/payment-method", {
          number: placed.number,
          accessToken: placed.accessToken,
          paymentMethod: "fake",
          expectedPaymentMethod: null,
        });
      expect((await selectMethod()).status).toBe(409);

      const original = provider.invalidatePayment.bind(provider);
      // Exercise an authoritative cancellation success even after a processing observation.
      provider.invalidatePayment = async () => ({ ok: true, value: { invalidated: true } });
      try {
        await world.job11(at(0));
      } finally {
        provider.invalidatePayment = original;
      }
      expect((await world.payment(paymentId)).next_check_at).toBeNull();
      const switched = await selectMethod();
      expect(switched.status, JSON.stringify(switched.body)).toBe(200);
      expect((await world.create(placed)).kind).toBe("created");
      expect(
        (await world.eventsOf(paymentId)).filter((entry) =>
          entry.dedupe_key?.startsWith("system:cancellation-confirmed:"),
        ),
      ).toHaveLength(2);
    },
  );

  it("a contradiction during cancellation retains scheduled recovery until a fresh cancellation confirms it", async () => {
    const placed = await world.place();
    const { paymentId, invoiceId } = await world.created(placed);
    await world.pool.query(
      "update payment set status='invalidated',redirect_url=null,next_check_at=$2 where id=$1",
      [paymentId, world.clock.now()],
    );
    const provider = world.provider();
    const original = provider.invalidatePayment.bind(provider);
    provider.invalidatePayment = async () => {
      provider.setStatus(invoiceId, "processing");
      await world.notify(invoiceId);
      return { ok: true, value: { invalidated: true } };
    };
    try {
      expect((await world.job11(at(0))).invalidated).toBe(0);
      expect(await world.payment(paymentId)).toMatchObject({
        next_check_at: at(1),
        check_attempts: 1,
      });
      expect(await world.create(placed)).toEqual({ kind: "refused", rule: "payment_in_progress" });
      provider.invalidatePayment = async () => ({ ok: true, value: { invalidated: true } });
      expect((await world.job11(at(1))).invalidated).toBe(1);
      expect((await world.payment(paymentId)).next_check_at).toBeNull();
      expect((await world.create(placed)).kind).toBe("created");
    } finally {
      provider.invalidatePayment = original;
    }
  });

  it("invalidating an invoice the shopper paid meanwhile reads it and refunds the success as a duplicate", async () => {
    const placed = await world.place([{ quantity: 1, price: 2_000 }]);
    const first = await world.created(placed);
    world.provider().setStatus(first.invoiceId, "failed");
    await world.notify(first.invoiceId);
    const second = await world.created(placed);
    // Historical locally invalidated work can still report late success after a replacement.
    await world.pool.query("update payment set status='invalidated',next_check_at=$2 where id=$1", [
      first.paymentId,
      world.clock.now(),
    ]);
    world.provider().setStatus(first.invoiceId, "succeeded");
    world.provider().setStatus(second.invoiceId, "succeeded");
    await world.notify(second.invoiceId);
    // The first (invalidated) attempt's webhook is lost: job 11 tries to invalidate it, learns it was paid.
    await world.job11(at(0));
    expect(await world.payment(first.paymentId)).toMatchObject({
      status: "succeeded",
      order_outcome: "reference_conflict",
    });
    expect((await world.refundsOf(first.paymentId))[0]?.reason).toBe("duplicate_payment");
  });

  it.each([true, false])(
    "a cancellation answer %s preserves concurrent success and its queued refund",
    async (invalidated) => {
      const placed = await world.place();
      const { paymentId, invoiceId } = await world.created(placed);
      await world.orders.cancel(placed.id);
      const provider = world.provider();
      const original = provider.invalidatePayment.bind(provider);
      provider.invalidatePayment = async () => {
        provider.setStatus(invoiceId, "succeeded");
        await world.notify(invoiceId);
        return { ok: true, value: { invalidated } };
      };
      try {
        await world.job11(at(0));
        expect(await world.payment(paymentId)).toMatchObject({
          status: "succeeded",
          order_outcome: "order_not_payable",
          next_check_at: at(0),
        });
        expect((await world.refundsOf(paymentId))[0]).toMatchObject({
          reason: "late_payment",
          status: "requested",
        });
        expect(
          (await world.eventsOf(paymentId)).some((entry) =>
            entry.dedupe_key?.startsWith("system:cancellation-confirmed:"),
          ),
        ).toBe(false);
      } finally {
        provider.invalidatePayment = original;
      }
    },
  );

  it("invalidation failures raise attention after three tries and retain hourly observation", async () => {
    const placed = await world.place();
    const first = await world.created(placed);
    await world.orders.cancel(placed.id);
    world.provider().failNext({ operation: "invalidatePayment", times: 3 });
    for (let minute = 0; minute < 3; minute += 1) {
      await world.job11(at(minute));
    }
    expect(world.provider().calls.invalidatePayment).toBe(3);
    expect(await world.payment(first.paymentId)).toMatchObject({
      status: "invalidated",
      next_check_at: at(62),
      check_attempts: 3,
      needs_attention: true,
    });
  });

  it("a create_unknown attempt without an invoice id is closed failed at its invoice end and never created again", async () => {
    const placed = await world.place();
    world.provider().failNext({ operation: "createPayment" });
    const result = await world.create(placed);
    if (result.kind !== "provider_unavailable") throw new Error(result.kind);
    const end = (await world.payment(result.payment.paymentId)).expires_at;
    expect((await world.job11(new Date(end.getTime() - 1))).closedCreateUnknown).toBe(0);
    expect((await world.job11(end)).closedCreateUnknown).toBe(1);
    expect(await world.payment(result.payment.paymentId)).toMatchObject({
      status: "failed",
      failure_code: "create_unknown",
      next_check_at: null,
    });
    expect(world.provider().calls.createPayment).toBe(1);
  });

  describe("refunds", () => {
    it("sends an automatic refund after commit: succeeded, refunded_amount, event, the order status untouched", async () => {
      const { placed, paymentId, invoiceId, refundId } = await latePayment(2_000);
      const result = await world.job11(at(0));
      expect(result.refundsSent).toBe(1);
      expect(world.provider().refundCalls).toEqual([
        {
          providerPaymentId: invoiceId,
          refundId,
          amount: { amount: 2_000, currency: "UAH" },
          full: true,
        },
      ]);
      expect(await world.refundsOf(paymentId)).toEqual([
        expect.objectContaining({ id: refundId, status: "succeeded" }),
      ]);
      expect(await world.payment(paymentId)).toMatchObject({
        refunded_amount: 2_000,
        next_check_at: null,
      });
      expect(await world.eventTypes(refundId)).toEqual(["payment.refund_status_changed"]);
      expect((await world.orderStatus(placed.id)).status).toBe("cancelled");
    });

    it.each([
      ["the answer is lost after the refund was made", { afterEffect: true }],
      ["the call times out after the refund was made", { afterEffect: true, hang: true }],
      ["the call throws after the refund was made", { afterEffect: true, throws: true }],
    ])(
      "%s: unknown, settled from the provider's list by our refund id, never sent twice",
      async (_label, failure) => {
        const { paymentId, refundId } = await latePayment();
        world.provider().failNext({ operation: "refund", ...failure });
        await world.job11(at(0));
        expect((await world.refundsOf(paymentId))[0]).toMatchObject({ status: "unknown" });
        expect((await world.payment(paymentId)).refunded_amount).toBe(0);
        await world.job11(at(5));
        expect(world.provider().refundCalls).toHaveLength(1);
        expect((await world.refundsOf(paymentId))[0]).toMatchObject({
          id: refundId,
          status: "succeeded",
        });
        expect(await world.payment(paymentId)).toMatchObject({
          refunded_amount: 2_000,
          next_check_at: null,
        });
      },
    );

    it("an unknown refund that never appears is never failed by the system: the schedule ends, attention stays raised, nothing resent", async () => {
      const { paymentId } = await latePayment();
      world.provider().failNext({ operation: "refund" });
      await world.job11(at(0));
      await world.pool.query(
        "update payment set check_attempts = 53, next_check_at = $2 where id = $1",
        [paymentId, at(10)],
      );
      await world.job11(at(10));
      expect((await world.refundsOf(paymentId))[0]?.status).toBe("unknown");
      expect(await world.payment(paymentId)).toMatchObject({
        attention_code: "late_payment",
        needs_attention: true,
        next_check_at: null,
      });
      expect(world.provider().refundCalls).toHaveLength(1);
    });

    it("rate_limited: nothing processed, the refund stays requested, the provider is paused for the run, sent later", async () => {
      const first = await latePayment();
      const second = await latePayment();
      world
        .provider()
        .failNext({ operation: "refund", reason: "rate_limited", retryAfterSeconds: 120 });
      const result = await world.job11(at(0));
      expect(result.rateLimited).toBeGreaterThanOrEqual(1);
      expect(world.provider().refundCalls).toHaveLength(1);
      const statuses = [
        (await world.refundsOf(first.paymentId))[0]?.status,
        (await world.refundsOf(second.paymentId))[0]?.status,
      ];
      expect(statuses).toEqual(["requested", "requested"]);
      await world.job11(at(3));
      expect((await world.refundsOf(first.paymentId))[0]?.status).toBe("succeeded");
      expect((await world.refundsOf(second.paymentId))[0]?.status).toBe("succeeded");
      expect(world.provider().refundCalls).toHaveLength(3);
    });

    it("a refusal (not_cancellable) fails the refund with its code and raises refund_failed; nothing is resent", async () => {
      const { paymentId } = await latePayment();
      world.provider().failNext({
        operation: "refund",
        reason: "not_cancellable",
        providerCodes: ["CANCEL_NOT_AVAILABLE"],
      });
      await world.job11(at(0));
      expect((await world.refundsOf(paymentId))[0]).toMatchObject({
        status: "failed",
        failure_code: "CANCEL_NOT_AVAILABLE",
      });
      await world.job11(at(10));
      expect(world.provider().refundCalls).toHaveLength(1);
    });

    it("a malformed refund answer (a status outside the port) is unknown at once and never resent", async () => {
      const { paymentId, refundId } = await latePayment();
      const provider = world.provider();
      const original = provider.refund.bind(provider);
      provider.refund = async (input, signal) => {
        await original(input, signal);
        return { ok: true, value: { status: "teleported" as never } };
      };
      try {
        expect(await world.refunds.sendRefund(refundId, at(0))).toEqual({ kind: "unknown" });
        expect((await world.refundsOf(paymentId))[0]?.status).toBe("unknown");
        await world.job11(at(10));
        expect(provider.refundCalls).toHaveLength(1);
      } finally {
        provider.refund = original;
      }
    });

    it("a send that died mid-call (a claim without an answer) becomes unknown once stale and is never sent again", async () => {
      const { paymentId, refundId } = await latePayment();
      await world.pool.query(
        `insert into payment_event (payment_id, source, dedupe_key, applied) values ($1, 'system', $2, false)`,
        [paymentId, `system:refund-send:${refundId}:1`],
      );
      await world.pool.query("update payment_refund set updated_at = $2 where id = $1", [
        refundId,
        world.clock.now(),
      ]);
      // Still fresh: maybe in flight elsewhere, so nothing happens.
      expect((await world.refunds.sendRefund(refundId, at(1))).kind).toBe("skipped");
      expect((await world.refunds.sendRefund(refundId, at(3))).kind).toBe("unknown");
      expect(world.provider().refundCalls).toEqual([]);
      expect((await world.refundsOf(paymentId))[0]?.status).toBe("unknown");
    });

    it("a hanging refund call holds no database lock (the claim is committed first)", async () => {
      const { placed, paymentId, refundId } = await latePayment();
      const release = world.provider().hold("refund");
      const sending = world.refunds.sendRefund(refundId, at(0));
      for (let i = 0; i < 200 && world.provider().calls.refund === 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const probe = await world.pool.connect();
      try {
        await probe.query("begin");
        await probe.query("select 1 from sales_order where id = $1 for update nowait", [placed.id]);
        await probe.query("select 1 from payment where id = $1 for update nowait", [paymentId]);
        await probe.query("select 1 from payment_refund where id = $1 for update nowait", [
          refundId,
        ]);
        await probe.query("rollback");
      } finally {
        probe.release();
        release();
      }
      expect((await sending).kind).toBe("answered");
    });

    it("two senders of one refund at once: exactly one provider call", async () => {
      const { paymentId, refundId } = await latePayment();
      const release = world.provider().hold("refund");
      const first = world.refunds.sendRefund(refundId, at(0));
      for (let i = 0; i < 200 && world.provider().calls.refund === 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const second = await world.refunds.sendRefund(refundId, at(0));
      release();
      expect(second.kind).toBe("skipped");
      expect(await first).toEqual({ kind: "answered", status: "succeeded" });
      expect(world.provider().refundCalls).toHaveLength(1);
      expect((await world.refundsOf(paymentId))[0]?.status).toBe("succeeded");
    });

    it("admin refunds keep the cumulative limit under concurrency; a replay answers the same refund", async () => {
      const placed = await world.place([{ quantity: 1, price: 2_000 }]);
      const { paymentId, invoiceId } = await world.created(placed);
      world.provider().setStatus(invoiceId, "succeeded");
      await world.notify(invoiceId);
      const ask = (amount: number, key = randomUUID()) =>
        world.refunds.requestAdminRefund({
          orderId: placed.id,
          paymentId,
          adminId: world.orders.ownerId,
          amount: { amount, currency: "UAH" },
          note: "Returned item",
          idempotencyKey: key,
          now: world.clock.now(),
        });
      // A warm pool, so the ten transactions really run at once (review F3: on a cold pool they queued and never raced).
      await world.warmPool();
      const results = await Promise.all(Array.from({ length: 10 }, () => ask(1_200)));
      expect(results.filter((result) => result.kind === "requested")).toHaveLength(1);
      expect(results.filter((result) => result.kind === "refused")).toEqual(
        Array.from({ length: 9 }, () => ({ kind: "refused", reason: "refund_exceeds_remaining" })),
      );
      expect(await world.refundsOf(paymentId)).toHaveLength(1);
      const key = randomUUID();
      const exact = await ask(800, key);
      expect(exact.kind).toBe("requested");
      expect(await ask(800, key)).toMatchObject({ kind: "requested", replay: true });
      expect(await ask(1)).toEqual({ kind: "refused", reason: "refund_exceeds_remaining" });
      expect(await ask(500, key)).toEqual({ kind: "idempotency_key_reused" });
      await world.job11(at(0));
      expect(await world.payment(paymentId)).toMatchObject({ refunded_amount: 2_000 });
      expect((await world.orderStatus(placed.id)).status).toBe("paid");
    });

    it("refuses a refund of an attempt that did not succeed", async () => {
      const placed = await world.place();
      const { paymentId } = await world.created(placed);
      expect(
        await world.refunds.requestAdminRefund({
          orderId: placed.id,
          paymentId,
          adminId: null,
          amount: { amount: 1, currency: "UAH" },
          note: "x",
          idempotencyKey: randomUUID(),
          now: world.clock.now(),
        }),
      ).toEqual({ kind: "refused", reason: "refund_not_allowed" });
    });
  });

  describe("bounds", () => {
    it("stops at its time budget and reports truncated; what is left waits for the next run", async () => {
      await processing();
      await processing();
      let ticks = 0;
      const budget = new JobBudget(1, () => (ticks++ < 2 ? 0 : 10));
      const result = await world.job11(at(1), { budget });
      expect(result.truncated).toBe(true);
      expect(result.scanned).toBe(1);
      expect((await world.job11(at(1))).scanned).toBe(1);
    });

    it("pages through more due attempts than one page holds, oldest due first", async () => {
      for (let i = 0; i < 3; i += 1) {
        await processing();
      }
      const result = await world.job11(at(1), { batchSize: 2, maxBatches: 5 });
      expect(result).toMatchObject({ scanned: 3, polled: 3, truncated: false });
    });

    it("an attempt whose write keeps failing is reported, backed off like a failed read and not read again every run", async () => {
      const broken = await processing();
      const healthy = await processing();
      world.provider().setStatus(healthy.invoiceId, "succeeded");
      // A damaged row: every journal write of its status reads fails in the database.
      await world.pool.query(`
        create or replace function reject_test_poll() returns trigger language plpgsql as $$
        begin raise exception 'test: damaged payment row'; end $$`);
      await world.pool.query(
        `create trigger reject_test_poll before insert on payment_event for each row
           when (new.source = 'poll' and new.payment_id = '${broken.paymentId}') execute function reject_test_poll()`,
      );
      try {
        const first = await world.job11(at(1));
        expect(first).toMatchObject({ scanned: 2, polled: 1 });
        expect(first.failures.map((failure) => failure.paymentId)).toEqual([broken.paymentId]);
        const row = await world.payment(broken.paymentId);
        expect(row).toMatchObject({ status: "processing", check_attempts: 1 });
        expect(row.next_check_at?.getTime()).toBe(at(2).getTime());
        const reads = world.provider().calls.getPayment;
        expect((await world.job11(at(1))).scanned).toBe(0);
        expect(world.provider().calls.getPayment).toBe(reads);
      } finally {
        await world.pool.query("drop trigger reject_test_poll on payment_event");
        await world.pool.query("drop function reject_test_poll()");
      }
      expect((await world.payment(healthy.paymentId)).status).toBe("succeeded");
    });

    it("an attempt of a provider that is no longer enabled waits by the backoff instead of being scanned every run", async () => {
      const { paymentId } = await processing();
      await world.pool.query("update payment set provider_code = 'gone' where id = $1", [
        paymentId,
      ]);
      expect((await world.job11(at(1))).scanned).toBe(1);
      const row = await world.payment(paymentId);
      expect(row.check_attempts).toBe(1);
      expect(row.next_check_at?.getTime()).toBe(at(2).getTime());
      expect((await world.job11(at(1))).scanned).toBe(0);
    });

    it("logs ids and codes only: no signature, body, card number, token or personal data", async () => {
      const logs = captureLogs();
      try {
        const { invoiceId } = await processing();
        world.provider().failNext({ operation: "getPayment", throws: true });
        await world.job11(at(1));
        world.provider().failNext({ operation: "refund", throws: true, afterEffect: true });
        await latePayment();
        await world.job11(at(1));
        await world.webhook(world.provider().webhookFor(invoiceId), {
          headers: { "x-test-signature": "f".repeat(64) },
        });
      } finally {
        logs.stop();
      }
      const text = logs.text();
      expect(text).toContain("threw error=Error");
      expect(text).not.toMatch(/4242424242424242|tok_secret|f{64}|buyer-|Хрещатик|\+380/);
      expect(text).not.toMatch(/"invoiceId"|cancelList|paymentInfo/);
    });
  });
});
