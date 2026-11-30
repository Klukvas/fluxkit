import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProblemBody } from "../common/problem.filter.js";
import type { RunningApp } from "../test/app.js";
import { insertAdminUserRow } from "../test/inventory-fixtures.js";
import { http, type HttpResult } from "../test/http.js";
import { PaymentWorld } from "../test/payment-world.js";
import { TEST_PAYMENT_PROVIDER_CODE, testPaymentProviders } from "../test/test-payment-provider.js";
import type { AdminRefundResolutionResult } from "./admin/admin-refund-resolution.schemas.js";
import type { AdminRefundResult } from "./admin/admin-payments.schemas.js";
import { PaymentRefundResolutionService } from "./payment-refund-resolution.service.js";
import { PaymentProviders } from "./registry/payment-providers.js";
import {
  ReferenceTestPaymentProvider,
  referenceTestPaymentProviders,
} from "./test-support/reference-provider.js";

type Problem = Partial<Pick<ProblemBody, "code" | "detail" | "rule">>;
type Resolved = HttpResult<AdminRefundResolutionResult & Problem>;

const HIGH = { maxAttempts: 100_000, windowMinutes: 10 };
/** Past the sender window of a claim made now: 2 min deadline + 30 s provider margin (this world) + 30 s recording. */
const PAST_WINDOW_MINUTES = 4;

interface Paid {
  readonly orderId: string;
  readonly paymentId: string;
  readonly total: number;
}

/**
 * ADR 0062 §4 and §5 against real Postgres/Redis with the TEST-ONLY WayForPay-shaped fixture provider (synthetic, not
 * vendor evidence): frozen uncertain refunds, the operator evidence resolution route, the per-claim refund dispatch gate
 * and the journal-derived refund hold.
 */
describe("refund uncertainty and operator evidence resolution (real Postgres/Redis)", () => {
  let world: PaymentWorld;
  let provider: ReferenceTestPaymentProvider;

  beforeAll(async () => {
    world = await PaymentWorld.start({
      extraPaymentProviders: [...testPaymentProviders(), ...referenceTestPaymentProviders()],
      // Long enough that a paused provider call is not cut by the API timeout mid-scenario.
      paymentCallTimeoutMs: 30_000,
      rateLimits: { checkout: HIGH, paymentRefund: HIGH, paymentResync: HIGH },
    });
    provider = world.app.app.get(ReferenceTestPaymentProvider);
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    world.resetProvider();
    provider.source.reset();
    provider.resetRefunds();
    // Claims carry the database time; the fake clock restarts at the real time so window checks line up.
    world.clock.set(new Date());
  });

  afterAll(async () => {
    if (world !== undefined) await world.stop();
  });

  /** A succeeded WayForPay attempt in env mode, with a paid fixture invoice under the attempt id. */
  async function paid(): Promise<Paid> {
    const placed = await world.place();
    const paymentId = randomUUID();
    await world.pool.query(
      `insert into payment (id, order_id, provider_code, provider_payment_id, amount, currency, status, expires_at,
         next_check_at, created_by, idempotency_key, created_at, updated_at)
       values ($1::uuid, $2::uuid, 'wayforpay', $1::uuid::text, $3, 'UAH', 'succeeded', $4, null, 'guest', $5::uuid,
         $6, $6)`,
      [
        paymentId,
        placed.id,
        placed.total,
        new Date(world.clock.now().getTime() + 600_000),
        randomUUID(),
        world.clock.now(),
      ],
    );
    provider.seedSucceeded(paymentId, { amount: placed.total, currency: "UAH" });
    return { orderId: placed.id, paymentId, total: placed.total };
  }

  /** Refund transports the gate started for one attempt (job 11 also works on other specs' leftovers). */
  const transportsOf = (paymentId: string) =>
    provider.source.refundCalls.filter((call) => call.providerPaymentId === paymentId).length;

  /** A succeeded fake-provider (legacy) attempt, paid by its signed webhook. */
  async function legacyPaid(): Promise<Paid> {
    const placed = await world.place();
    const created = await world.createService.createPaymentForOrder({
      orderId: placed.id,
      idempotencyKey: randomUUID(),
      createdBy: "guest",
      providerCode: TEST_PAYMENT_PROVIDER_CODE,
    });
    if (created.kind !== "created") throw new Error(JSON.stringify(created));
    const row = await world.payment(created.payment.paymentId);
    world.provider().setStatus(row.provider_payment_id ?? "", "succeeded");
    await world.notify(row.provider_payment_id ?? "");
    return { orderId: placed.id, paymentId: row.id, total: row.amount };
  }

  function requestRefund(
    target: Paid,
    running: RunningApp = world.app,
  ): Promise<HttpResult<AdminRefundResult & Problem>> {
    return http(
      running.baseUrl,
      "POST",
      `/admin/orders/${target.orderId}/payments/${target.paymentId}/refunds`,
      {
        body: { amount: { amount: target.total, currency: "UAH" }, note: "Returned" },
        headers: { "idempotency-key": randomUUID() },
      },
    );
  }

  /** A full refund whose answer was lost after the provider applied it: `unknown`, one transport started. */
  async function uncertain(status: "unknown" | "processing" = "unknown") {
    const target = await paid();
    if (status === "unknown") {
      provider.source.failNext({ operation: "refund", afterEffect: true });
    } else {
      provider.source.refundMode = "processing";
    }
    const answer = await requestRefund(target);
    expect(answer.status, JSON.stringify(answer.body)).toBe(202);
    expect(answer.body.refund.status).toBe(status);
    expect(transportsOf(target.paymentId)).toBe(1);
    return { ...target, refundId: answer.body.refund.id };
  }

  function resolve(
    paymentId: string,
    refundId: string,
    body: unknown,
    options: { running?: RunningApp; csrf?: boolean } = {},
  ): Promise<Resolved> {
    return http(
      (options.running ?? world.app).baseUrl,
      "POST",
      `/admin/payments/${paymentId}/refunds/${refundId}/resolve`,
      {
        body,
        csrf: options.csrf,
      },
    );
  }

  const evidence = (outcome: "succeeded" | "not_accepted", expectedStatus = "unknown") => ({
    expectedStatus,
    outcome,
    evidenceReference: `CASE-${randomUUID().slice(0, 8)}`,
  });

  async function refundRow(refundId: string) {
    const result = await world.pool.query<{
      status: string;
      failure_code: string | null;
      resolution_outcome: string | null;
      resolution_evidence_reference: string | null;
      resolution_actor_admin_id: string | null;
      resolved_at: Date | null;
    }>(
      `select status, failure_code, resolution_outcome, resolution_evidence_reference, resolution_actor_admin_id,
         resolved_at from payment_refund where id = $1`,
      [refundId],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error("no such refund");
    return row;
  }

  async function writes(paymentId: string, refundId: string) {
    const journal = await world.eventsOf(paymentId);
    const outbox = await world.pool.query<{ payload: Record<string, unknown> }>(
      "select payload from domain_event where aggregate_id = $1 and type = 'payment.refund_status_changed' order by created_at, id",
      [refundId],
    );
    return {
      resolvedNotes: journal.filter((entry) =>
        entry.dedupe_key?.startsWith("admin:refund-resolved:"),
      ),
      outbox: outbox.rows.map((row) => row.payload),
    };
  }

  /** A signed WayForPay refund indication as the journal stores it (sentinel clock, normalized fields only). */
  async function journalIndication(
    target: Paid,
    status = "RefundInProcessing",
    source = "webhook",
  ) {
    const digest = createHash("sha256").update(randomUUID()).digest("hex");
    const key =
      source === "webhook"
        ? `webhook:${digest}`
        : `poll:${status}:1970-01-01T00:00:00.000Z:null:${digest}`;
    await world.pool.query(
      `insert into payment_event (payment_id, source, dedupe_key, provider_status, provider_modified_at, amount, currency,
         applied) values ($1, $2, $3, $4, to_timestamp(0), $5, 'UAH', false)`,
      [target.paymentId, source, key, status, target.total],
    );
  }

  function barrier() {
    let release: () => void = () => undefined;
    let entered: () => void = () => undefined;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    return {
      ready,
      release,
      wait: async () => {
        entered();
        await waiting;
      },
    };
  }

  describe("frozen money", () => {
    it.each(["unknown", "processing"] as const)(
      "an %s full refund freezes the amount: no second refund, no resend, attention clear and resync release nothing",
      async (status) => {
        const target = await uncertain(status);
        const second = await requestRefund(target);
        expect(second.status).toBe(409);
        expect(second.body.code).toBe("rule_violation");
        world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
        await world.job11();
        await http(
          world.app.baseUrl,
          "POST",
          `/admin/payments/${target.paymentId}/attention/clear`,
        );
        await http(
          world.app.baseUrl,
          "POST",
          `/admin/orders/${target.orderId}/payments/${target.paymentId}/resync`,
        );
        await world.job11(new Date(world.clock.now().getTime() + 3_600_000));
        expect(transportsOf(target.paymentId)).toBe(1);
        expect(await world.refundsOf(target.paymentId)).toMatchObject([{ status }]);
        expect((await world.payment(target.paymentId)).refunded_amount).toBe(0);
      },
    );
  });

  describe("resolution", () => {
    it("is refused while the sender window of the last claim is open, then resolves succeeded once", async () => {
      const target = await uncertain();
      const body = evidence("succeeded");
      const early = await resolve(target.paymentId, target.refundId, body);
      expect(early.status).toBe(409);
      expect(early.body).toMatchObject({
        code: "rule_violation",
        rule: "refund_resolution_not_allowed",
      });
      expect(await refundRow(target.refundId)).toMatchObject({
        status: "unknown",
        resolution_outcome: null,
      });
      const before = await writes(target.paymentId, target.refundId);

      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const answer = await resolve(target.paymentId, target.refundId, body);
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      expect(answer.body.refund).toMatchObject({
        id: target.refundId,
        status: "succeeded",
        failureCode: null,
        resolution: {
          outcome: "succeeded",
          evidenceReference: body.evidenceReference,
          actorAdminId: world.orders.ownerId,
        },
      });
      expect(answer.body.payment.refundedAmount).toEqual({ amount: target.total, currency: "UAH" });
      expect(answer.body.payment.refundableAmount.amount).toBe(0);
      const after = await writes(target.paymentId, target.refundId);
      expect(after.resolvedNotes).toEqual([
        expect.objectContaining({
          source: "admin",
          dedupe_key: `admin:refund-resolved:${target.refundId}:succeeded`,
          actor_admin_id: null,
        }),
      ]);
      expect(after.outbox).toHaveLength(before.outbox.length + 1);
      // The existing event payload, unchanged: same members as the provider-driven one, no evidence or actor.
      expect(Object.keys(after.outbox.at(-1) ?? {}).sort()).toEqual(
        Object.keys(after.outbox[0] ?? {}).sort(),
      );
      expect(after.outbox.at(-1)).toMatchObject({ refundId: target.refundId, status: "succeeded" });
      expect(JSON.stringify(after.outbox)).not.toContain(body.evidenceReference);
      expect(transportsOf(target.paymentId)).toBe(1);
    });

    it("not_accepted fails a processing refund with operator_not_accepted, frees the amount and sends nothing", async () => {
      const target = await uncertain("processing");
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const answer = await resolve(
        target.paymentId,
        target.refundId,
        evidence("not_accepted", "processing"),
      );
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      expect(answer.body.refund).toMatchObject({
        status: "failed",
        failureCode: "operator_not_accepted",
      });
      expect(answer.body.payment.refundedAmount.amount).toBe(0);
      expect(answer.body.payment.refundableAmount.amount).toBe(target.total);
      await world.job11(new Date(world.clock.now().getTime() + 3_600_000));
      expect(transportsOf(target.paymentId)).toBe(1);
      expect((await world.payment(target.paymentId)).refunded_amount).toBe(0);
    });

    it("an exact replay writes nothing and keeps the original actor and time; anything else conflicts", async () => {
      const target = await uncertain();
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const body = evidence("succeeded");
      expect((await resolve(target.paymentId, target.refundId, body)).status).toBe(200);
      const stored = await refundRow(target.refundId);
      const before = await writes(target.paymentId, target.refundId);
      world.clock.advanceMinutes(1);
      const replay = await resolve(target.paymentId, target.refundId, body, {
        running: world.orders.manager,
      });
      expect(replay.status).toBe(200);
      expect(replay.body.refund.resolution).toMatchObject({
        actorAdminId: world.orders.ownerId,
        resolvedAt: stored.resolved_at?.toISOString(),
      });
      expect(await refundRow(target.refundId)).toEqual(stored);
      expect(await writes(target.paymentId, target.refundId)).toEqual(before);
      for (const other of [
        { ...body, evidenceReference: "CASE-OTHER" },
        { ...body, outcome: "not_accepted" },
      ]) {
        const conflict = await resolve(target.paymentId, target.refundId, other);
        expect(conflict.status).toBe(409);
        expect(conflict.body.rule).toBe("refund_resolution_conflict");
      }
      expect(await writes(target.paymentId, target.refundId)).toEqual(before);
    });

    it("answers 409 stale for another expected status and 409 not_allowed for refunds it cannot resolve", async () => {
      const target = await uncertain();
      const settled = await paid();
      const done = await requestRefund(settled);
      expect(done.body.refund.status).toBe("succeeded");
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const stale = await resolve(
        target.paymentId,
        target.refundId,
        evidence("succeeded", "processing"),
      );
      expect(stale.status).toBe(409);
      expect(stale.body.rule).toBe("refund_resolution_stale");
      const notCandidate = await resolve(
        settled.paymentId,
        done.body.refund.id,
        evidence("succeeded"),
      );
      expect(notCandidate.status).toBe(409);
      expect(notCandidate.body.rule).toBe("refund_resolution_not_allowed");

      // A legacy provider's uncertain refund is settled by its refund list, never by operator evidence.
      const legacy = await legacyPaid();
      world.provider().failNext({ operation: "refund", afterEffect: true });
      const legacyRefund = await requestRefund(legacy);
      expect(legacyRefund.body.refund.status).toBe("unknown");
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const legacyAnswer = await resolve(
        legacy.paymentId,
        legacyRefund.body.refund.id,
        evidence("succeeded"),
      );
      expect(legacyAnswer.status).toBe(409);
      expect(legacyAnswer.body.rule).toBe("refund_resolution_not_allowed");
    });

    it("hides missing and wrong-parent ids behind the same 404 and refuses malformed bodies with 400", async () => {
      const target = await uncertain();
      const other = await paid();
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const body = evidence("succeeded");
      for (const [paymentId, refundId] of [
        [other.paymentId, target.refundId],
        [target.paymentId, randomUUID()],
        [randomUUID(), target.refundId],
      ] as const) {
        const answer = await resolve(paymentId, refundId, body);
        expect(answer.status).toBe(404);
        expect(answer.body.code).toBe("not_found");
      }
      for (const malformed of [
        { ...body, extra: true },
        { ...body, evidenceReference: "https://evidence.test/1" },
        { ...body, evidenceReference: "has space" },
        { ...body, evidenceReference: "a".repeat(129) },
        { ...body, evidenceReference: "" },
        { ...body, outcome: "refunded" },
        { ...body, expectedStatus: "requested" },
        { outcome: "succeeded", evidenceReference: "CASE-1" },
      ]) {
        expect((await resolve(target.paymentId, target.refundId, malformed)).status).toBe(400);
      }
      expect(await refundRow(target.refundId)).toMatchObject({
        status: "unknown",
        resolution_outcome: null,
      });
    });

    it("needs payments.refund and the CSRF header, also for replays", async () => {
      const target = await uncertain();
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const body = evidence("not_accepted");
      const refused = async () => {
        expect(
          (
            await resolve(target.paymentId, target.refundId, body, {
              running: world.orders.anonymous,
            })
          ).status,
        ).toBe(401);
        const viewer = await resolve(target.paymentId, target.refundId, body, {
          running: world.orders.viewer,
        });
        expect(viewer.status).toBe(403);
        expect(viewer.body.code).toBe("forbidden");
        expect(
          (await resolve(target.paymentId, target.refundId, body, { csrf: false })).status,
        ).toBe(403);
      };
      await refused();
      expect(await refundRow(target.refundId)).toMatchObject({ resolution_outcome: null });
      expect(
        (await resolve(target.paymentId, target.refundId, body, { running: world.orders.manager }))
          .status,
      ).toBe(200);
      await refused();
      expect(await refundRow(target.refundId)).toMatchObject({
        status: "failed",
        resolution_actor_admin_id: world.orders.managerId,
      });
    });

    it("lets exactly one of two concurrent resolutions win", async () => {
      const target = await uncertain();
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      await world.warmPool(world.app);
      await world.warmPool(world.orders.manager);
      const answers = await Promise.all([
        resolve(target.paymentId, target.refundId, evidence("succeeded")),
        resolve(target.paymentId, target.refundId, evidence("not_accepted"), {
          running: world.orders.manager,
        }),
      ]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
      expect(answers.find((answer) => answer.status === 409)?.body.rule).toBe(
        "refund_resolution_conflict",
      );
      const after = await writes(target.paymentId, target.refundId);
      expect(after.resolvedNotes).toHaveLength(1);
      const row = await world.payment(target.paymentId);
      expect(row.refunded_amount).toBe(
        (await refundRow(target.refundId)).status === "succeeded" ? target.total : 0,
      );
    });

    it("keeps the evidence when the resolving admin is deleted; the replay keeps the null actor", async () => {
      const target = await uncertain();
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const adminId = await insertAdminUserRow(world.pool);
      const body = evidence("succeeded");
      const resolved = await world.app.app.get(PaymentRefundResolutionService).resolve({
        paymentId: target.paymentId,
        refundId: target.refundId,
        adminId,
        expectedStatus: "unknown",
        outcome: body.outcome,
        evidenceReference: body.evidenceReference,
      });
      expect(resolved.kind).toBe("resolved");
      await world.pool.query("delete from admin_user where id = $1", [adminId]);
      expect(await refundRow(target.refundId)).toMatchObject({
        status: "succeeded",
        resolution_outcome: "succeeded",
        resolution_evidence_reference: body.evidenceReference,
        resolution_actor_admin_id: null,
      });
      const replay = await resolve(target.paymentId, target.refundId, body);
      expect(replay.status).toBe(200);
      expect(replay.body.refund.resolution.actorAdminId).toBeNull();
    });
  });

  describe("sender exclusion", () => {
    /** A `requested` refund (stored, not sent) of a fresh paid attempt. */
    async function requested(): Promise<Paid & { refundId: string }> {
      const target = await paid();
      const created = await world.refunds.requestAdminRefund({
        orderId: target.orderId,
        paymentId: target.paymentId,
        adminId: world.orders.ownerId,
        amount: { amount: target.total, currency: "UAH" },
        note: "Returned",
        idempotencyKey: randomUUID(),
        now: world.clock.now(),
      });
      if (created.kind !== "requested") throw new Error(JSON.stringify(created));
      return { ...target, refundId: created.refund.id };
    }

    /** Another worker finds the claim stale (`unknown`); the operator resolves it after the window. */
    async function supersede(
      target: { paymentId: string; refundId: string },
      outcome: "succeeded" | "not_accepted",
    ) {
      world.clock.advanceMinutes(3);
      expect(await world.refunds.sendRefund(target.refundId, world.clock.now())).toEqual({
        kind: "unknown",
      });
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const answer = await resolve(target.paymentId, target.refundId, evidence(outcome));
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    }

    it("a worker paused during client selection after its claim sends nothing once resumed after resolution", async () => {
      const target = await requested();
      const pause = barrier();
      const registry = world.app.app.get(PaymentProviders);
      const original = registry.forPayment.bind(registry);
      vi.spyOn(registry, "forPayment").mockImplementationOnce(async (...args) => {
        await pause.wait();
        return original(...args);
      });
      const worker = world.refunds.sendRefund(target.refundId, world.clock.now());
      await pause.ready;
      await supersede(target, "not_accepted");
      pause.release();
      expect(await worker).toEqual({ kind: "skipped" });
      expect(transportsOf(target.paymentId)).toBe(0);
      expect(await refundRow(target.refundId)).toMatchObject({
        status: "failed",
        resolution_outcome: "not_accepted",
      });
    });

    it("a worker paused just before the dispatch gate sends nothing once resumed after resolution", async () => {
      const target = await requested();
      const pause = barrier();
      provider.beforeRefundGate = pause.wait;
      const worker = world.refunds.sendRefund(target.refundId, world.clock.now());
      await pause.ready;
      provider.beforeRefundGate = undefined;
      await supersede(target, "succeeded");
      pause.release();
      expect(await worker).toEqual({ kind: "skipped" });
      expect(transportsOf(target.paymentId)).toBe(0);
      expect(await refundRow(target.refundId)).toMatchObject({ status: "succeeded" });
      expect((await world.payment(target.paymentId)).refunded_amount).toBe(target.total);
    });

    it("a gate refused only by its deadline answers the claim, so the refund stays requested and is sent once later", async () => {
      const target = await requested();
      const pause = barrier();
      provider.beforeRefundGate = pause.wait;
      const worker = world.refunds.sendRefund(target.refundId, world.clock.now());
      await pause.ready;
      provider.beforeRefundGate = undefined;
      world.clock.advanceMinutes(3);
      pause.release();
      expect(await worker).toEqual({ kind: "skipped" });
      expect(transportsOf(target.paymentId)).toBe(0);
      expect(await refundRow(target.refundId)).toMatchObject({ status: "requested" });
      // A new claim gets a new database time; the fake clock returns to the real time it is compared with.
      world.clock.set(new Date());
      expect(await world.refunds.sendRefund(target.refundId, world.clock.now())).toEqual({
        kind: "answered",
        status: "succeeded",
      });
      expect(transportsOf(target.paymentId)).toBe(1);
    });

    it("a contradictory late direct answer after resolution raises attention and overwrites nothing", async () => {
      const target = await requested();
      const pause = barrier();
      provider.afterRefundTransport = pause.wait;
      const worker = world.refunds.sendRefund(target.refundId, world.clock.now());
      await pause.ready;
      provider.afterRefundTransport = undefined;
      await supersede(target, "not_accepted");
      pause.release();
      expect(await worker).toEqual({ kind: "answered", status: "succeeded" });
      expect(transportsOf(target.paymentId)).toBe(1);
      expect(await refundRow(target.refundId)).toMatchObject({
        status: "failed",
        failure_code: "operator_not_accepted",
        resolution_outcome: "not_accepted",
      });
      expect(await world.payment(target.paymentId)).toMatchObject({
        refunded_amount: 0,
        needs_attention: true,
        attention_code: "refund_mismatch",
      });
    });
  });

  describe("journal-derived refund hold", () => {
    it.each([
      ["webhook", "RefundInProcessing"],
      ["webhook", "Voided"],
      ["poll", "Refunded"],
    ])(
      "a %s %s observation blocks manual admission, queued sends and job 11, attention clear included",
      async (source, status) => {
        const target = await paid();
        await journalIndication(target, status, source);
        // No other refund exists, so only the hold can refuse this one.
        const manual = await requestRefund(target);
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
        await http(
          world.app.baseUrl,
          "POST",
          `/admin/payments/${target.paymentId}/attention/clear`,
        );
        expect((await world.payment(target.paymentId)).needs_attention).toBe(false);
        expect(await world.refunds.sendRefund(automaticId, world.clock.now())).toEqual({
          kind: "skipped",
        });
        await world.job11(new Date(world.clock.now().getTime() + 3_600_000));
        expect((await requestRefund(target)).status).toBe(409);
        expect(transportsOf(target.paymentId)).toBe(0);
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
      const target = await paid();
      const created = await world.refunds.requestAdminRefund({
        orderId: target.orderId,
        paymentId: target.paymentId,
        adminId: world.orders.ownerId,
        amount: { amount: target.total, currency: "UAH" },
        note: "Returned",
        idempotencyKey: randomUUID(),
        now: world.clock.now(),
      });
      if (created.kind !== "requested") throw new Error(JSON.stringify(created));
      const pause = barrier();
      provider.beforeRefundGate = pause.wait;
      const worker = world.refunds.sendRefund(created.refund.id, world.clock.now());
      await pause.ready;
      await journalIndication(target, "Refunded");
      pause.release();
      expect(await worker).toEqual({ kind: "skipped" });
      expect(transportsOf(target.paymentId)).toBe(0);
      expect(await refundRow(created.refund.id)).toMatchObject({ status: "requested" });
      expect(await world.payment(target.paymentId)).toMatchObject({
        needs_attention: true,
        attention_code: "external_reversal",
      });
    });

    it("never holds a legacy provider: the same raw word on a fake-provider attempt changes nothing", async () => {
      const target = await legacyPaid();
      await journalIndication(target, "Refunded");
      const refundSpy = vi.spyOn(world.provider(), "refund");
      const answer = await requestRefund(target);
      expect(answer.status, JSON.stringify(answer.body)).toBe(202);
      expect(answer.body.refund.status).toBe("succeeded");
      // Legacy providers keep the two-argument call.
      expect(refundSpy.mock.calls.map((call) => call.length)).toEqual([2]);
    });
  });
});
