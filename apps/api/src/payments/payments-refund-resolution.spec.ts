import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { http } from "../test/http.js";
import { insertAdminUserRow } from "../test/inventory-fixtures.js";
import { barrier } from "../test/barrier.js";
import type { PaymentWorld } from "../test/payment-world.js";
import {
  evidence,
  PAST_WINDOW_MINUTES,
  startRefundWorld,
  type RefundScenarios,
} from "../test/refund-world.js";
import { eq } from "drizzle-orm";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { salesOrder } from "../database/schema/index.js";
import { PersonalDataReader } from "../privacy/export/personal-data.reader.js";
import { PaymentsRepository } from "./attempts/payments.repository.js";
import { PaymentRefundResolutionService } from "./payment-refund-resolution.service.js";
import { PaymentProviders } from "./registry/payment-providers.js";

/**
 * ADR 0062 §5 against real Postgres/Redis with the TEST-ONLY WayForPay-shaped fixture provider (synthetic, not vendor
 * evidence): frozen uncertain refunds, the operator evidence resolution route and the sender exclusion of the per-claim
 * refund dispatch gate. The journal-derived refund hold has its own spec (`payments-refund-hold.spec.ts`).
 */
describe("refund uncertainty and operator evidence resolution (real Postgres/Redis)", () => {
  let world: PaymentWorld;
  let scenarios: RefundScenarios;

  beforeAll(async () => {
    // Long enough that a paused provider call is not cut by the API timeout mid-scenario.
    ({ world, scenarios } = await startRefundWorld({ paymentCallTimeoutMs: 30_000 }));
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    scenarios.reset();
    // TEST ONLY: the sender window is measured on the database clock; here it follows the fake clock (which restarts at
    // the real time) so a scenario can move time. `payments-refund-dispatch.spec.ts` keeps the real database clock.
    vi.spyOn(PaymentsRepository.prototype, "databaseNow").mockImplementation(async () =>
      world.clock.now(),
    );
  });

  afterAll(async () => {
    if (world !== undefined) await world.stop();
  });

  describe("frozen money", () => {
    it.each(["unknown", "processing"] as const)(
      "an %s full refund freezes the amount: no second refund, no resend, attention clear and resync release nothing",
      async (status) => {
        const target = await scenarios.uncertain(status);
        const second = await scenarios.requestRefund(target);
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
        expect(scenarios.transportsOf(target.paymentId)).toBe(1);
        expect(await world.refundsOf(target.paymentId)).toMatchObject([{ status }]);
        expect((await world.payment(target.paymentId)).refunded_amount).toBe(0);
      },
    );
  });

  describe("resolution", () => {
    it("is refused while the sender window of the last claim is open, then resolves succeeded once", async () => {
      const target = await scenarios.uncertain();
      const body = evidence("succeeded");
      const early = await scenarios.resolve(target.paymentId, target.refundId, body);
      expect(early.status).toBe(409);
      expect(early.body).toMatchObject({
        code: "rule_violation",
        rule: "refund_resolution_not_allowed",
      });
      expect(await scenarios.refundRow(target.refundId)).toMatchObject({
        status: "unknown",
        resolution_outcome: null,
      });
      const before = await scenarios.writes(target.paymentId, target.refundId);

      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const answer = await scenarios.resolve(target.paymentId, target.refundId, body);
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
      const after = await scenarios.writes(target.paymentId, target.refundId);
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
      expect(scenarios.transportsOf(target.paymentId)).toBe(1);
    });

    it("not_accepted fails a processing refund with operator_not_accepted, frees the amount and sends nothing", async () => {
      const target = await scenarios.uncertain("processing");
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const answer = await scenarios.resolve(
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
      expect(scenarios.transportsOf(target.paymentId)).toBe(1);
      expect((await world.payment(target.paymentId)).refunded_amount).toBe(0);
    });

    it("an exact replay writes nothing and keeps the original actor and time; anything else conflicts", async () => {
      const target = await scenarios.uncertain();
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const body = evidence("succeeded");
      expect((await scenarios.resolve(target.paymentId, target.refundId, body)).status).toBe(200);
      const stored = await scenarios.refundRow(target.refundId);
      const before = await scenarios.writes(target.paymentId, target.refundId);
      world.clock.advanceMinutes(1);
      const replay = await scenarios.resolve(target.paymentId, target.refundId, body, {
        running: world.orders.manager,
      });
      expect(replay.status).toBe(200);
      expect(replay.body.refund.resolution).toMatchObject({
        actorAdminId: world.orders.ownerId,
        resolvedAt: stored.resolved_at?.toISOString(),
      });
      expect(await scenarios.refundRow(target.refundId)).toEqual(stored);
      expect(await scenarios.writes(target.paymentId, target.refundId)).toEqual(before);
      for (const other of [
        { ...body, evidenceReference: "CASE-OTHER" },
        { ...body, outcome: "not_accepted" },
      ]) {
        const conflict = await scenarios.resolve(target.paymentId, target.refundId, other);
        expect(conflict.status).toBe(409);
        expect(conflict.body.rule).toBe("refund_resolution_conflict");
      }
      expect(await scenarios.writes(target.paymentId, target.refundId)).toEqual(before);
    });

    it("answers 409 stale for another expected status or a refund settled since, and 409 not_allowed for refunds it cannot resolve", async () => {
      const target = await scenarios.uncertain();
      const settled = await scenarios.paid();
      const done = await scenarios.requestRefund(settled);
      expect(done.body.refund.status).toBe("succeeded");
      const refused = await scenarios.paid();
      scenarios.provider.source.refundMode = "failed";
      const failed = await scenarios.requestRefund(refused);
      expect(failed.body.refund.status).toBe("failed");
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const stale = await scenarios.resolve(
        target.paymentId,
        target.refundId,
        evidence("succeeded", "processing"),
      );
      expect(stale.status).toBe(409);
      expect(stale.body.rule).toBe("refund_resolution_stale");
      const notCandidate = await scenarios.resolve(
        settled.paymentId,
        done.body.refund.id,
        evidence("succeeded"),
      );
      // A refund that moved on to succeeded or failed is no longer in the status the operator saw: stale, not ineligible.
      expect(notCandidate.status).toBe(409);
      expect(notCandidate.body.rule).toBe("refund_resolution_stale");
      const settledFailed = await scenarios.resolve(
        refused.paymentId,
        failed.body.refund.id,
        evidence("not_accepted", "processing"),
      );
      expect(settledFailed.status).toBe(409);
      expect(settledFailed.body.rule).toBe("refund_resolution_stale");

      // A legacy provider's uncertain refund is settled by its refund list, never by operator evidence.
      const legacy = await scenarios.legacyPaid();
      world.provider().failNext({ operation: "refund", afterEffect: true });
      const legacyRefund = await scenarios.requestRefund(legacy);
      expect(legacyRefund.body.refund.status).toBe("unknown");
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const legacyAnswer = await scenarios.resolve(
        legacy.paymentId,
        legacyRefund.body.refund.id,
        evidence("succeeded"),
      );
      expect(legacyAnswer.status).toBe(409);
      expect(legacyAnswer.body.rule).toBe("refund_resolution_not_allowed");
    });

    it("hides missing and wrong-parent ids behind the same 404 and refuses malformed bodies with 400", async () => {
      const target = await scenarios.uncertain();
      const other = await scenarios.paid();
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const body = evidence("succeeded");
      for (const [paymentId, refundId] of [
        [other.paymentId, target.refundId],
        [target.paymentId, randomUUID()],
        [randomUUID(), target.refundId],
      ] as const) {
        const answer = await scenarios.resolve(paymentId, refundId, body);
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
        expect((await scenarios.resolve(target.paymentId, target.refundId, malformed)).status).toBe(
          400,
        );
      }
      expect(await scenarios.refundRow(target.refundId)).toMatchObject({
        status: "unknown",
        resolution_outcome: null,
      });
    });

    it("needs payments.refund and the CSRF header, also for replays", async () => {
      const target = await scenarios.uncertain();
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const body = evidence("not_accepted");
      const refused = async () => {
        expect(
          (
            await scenarios.resolve(target.paymentId, target.refundId, body, {
              running: world.orders.anonymous,
            })
          ).status,
        ).toBe(401);
        const viewer = await scenarios.resolve(target.paymentId, target.refundId, body, {
          running: world.orders.viewer,
        });
        expect(viewer.status).toBe(403);
        expect(viewer.body.code).toBe("forbidden");
        expect(
          (await scenarios.resolve(target.paymentId, target.refundId, body, { csrf: false }))
            .status,
        ).toBe(403);
      };
      await refused();
      expect(await scenarios.refundRow(target.refundId)).toMatchObject({
        resolution_outcome: null,
      });
      expect(
        (
          await scenarios.resolve(target.paymentId, target.refundId, body, {
            running: world.orders.manager,
          })
        ).status,
      ).toBe(200);
      await refused();
      expect(await scenarios.refundRow(target.refundId)).toMatchObject({
        status: "failed",
        resolution_actor_admin_id: world.orders.managerId,
      });
    });

    it("lets exactly one of two concurrent resolutions win", async () => {
      const target = await scenarios.uncertain();
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      await world.warmPool(world.app);
      await world.warmPool(world.orders.manager);
      const answers = await Promise.all([
        scenarios.resolve(target.paymentId, target.refundId, evidence("succeeded")),
        scenarios.resolve(target.paymentId, target.refundId, evidence("not_accepted"), {
          running: world.orders.manager,
        }),
      ]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
      expect(answers.find((answer) => answer.status === 409)?.body.rule).toBe(
        "refund_resolution_conflict",
      );
      const after = await scenarios.writes(target.paymentId, target.refundId);
      expect(after.resolvedNotes).toHaveLength(1);
      const row = await world.payment(target.paymentId);
      expect(row.refunded_amount).toBe(
        (await scenarios.refundRow(target.refundId)).status === "succeeded" ? target.total : 0,
      );
    });

    it("marks only the refund the route would take as resolvable in the admin views, sender window aside", async () => {
      const refundsInOrder = async (orderId: string) =>
        (
          await http<{ payments: { refunds: { id: string; resolvable: boolean }[] }[] }>(
            world.app.baseUrl,
            "GET",
            `/admin/orders/${orderId}`,
          )
        ).body.payments.flatMap((payment) => payment.refunds);
      const target = await scenarios.uncertain();
      // Still inside the sender window: the flag is the eligibility rule only, the route refuses until the window ends.
      expect(await refundsInOrder(target.orderId)).toEqual([
        expect.objectContaining({ id: target.refundId, resolvable: true }),
      ]);
      const legacy = await scenarios.legacyPaid();
      world.provider().failNext({ operation: "refund", afterEffect: true });
      const legacyRefund = await scenarios.requestRefund(legacy);
      expect(legacyRefund.body.refund).toMatchObject({ status: "unknown", resolvable: false });
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const resolved = await scenarios.resolve(
        target.paymentId,
        target.refundId,
        evidence("succeeded"),
      );
      expect(resolved.body.refund).toMatchObject({ status: "succeeded", resolvable: false });
      expect(await refundsInOrder(target.orderId)).toEqual([
        expect.objectContaining({ id: target.refundId, resolvable: false }),
      ]);
    });

    it("keeps the evidence when the resolving admin is deleted; the replay keeps the null actor", async () => {
      const target = await scenarios.uncertain();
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
      expect(await scenarios.refundRow(target.refundId)).toMatchObject({
        status: "succeeded",
        resolution_outcome: "succeeded",
        resolution_evidence_reference: body.evidenceReference,
        resolution_actor_admin_id: null,
      });
      const replay = await scenarios.resolve(target.paymentId, target.refundId, body);
      expect(replay.status).toBe(200);
      expect(replay.body.refund.resolution.actorAdminId).toBeNull();
    });
  });

  describe("personal-data export", () => {
    it("carries the resolution outcome and time, never the evidence reference or the resolving admin", async () => {
      const target = await scenarios.uncertain();
      world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
      const body = evidence("succeeded");
      expect((await scenarios.resolve(target.paymentId, target.refundId, body)).status).toBe(200);
      const db = world.app.app.get<Database>(DRIZZLE);
      const orders = await db.select().from(salesOrder).where(eq(salesOrder.id, target.orderId));
      const [facts] = await world.app.app.get(PersonalDataReader).orderFacts(db, orders);
      const stored = await scenarios.refundRow(target.refundId);
      expect(facts?.payments[0]?.refunds).toEqual([
        expect.objectContaining({
          status: "succeeded",
          resolutionOutcome: "succeeded",
          resolvedAt: stored.resolved_at,
        }),
      ]);
      expect(JSON.stringify(facts)).not.toContain(body.evidenceReference);
      expect(JSON.stringify(facts)).not.toContain(world.orders.ownerId);
    });
  });

  describe("sender exclusion", () => {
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
      const answer = await scenarios.resolve(target.paymentId, target.refundId, evidence(outcome));
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    }

    it("a worker paused during client selection after its claim sends nothing once resumed after resolution", async () => {
      const target = await scenarios.requested();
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
      expect(scenarios.transportsOf(target.paymentId)).toBe(0);
      expect(await scenarios.refundRow(target.refundId)).toMatchObject({
        status: "failed",
        resolution_outcome: "not_accepted",
      });
    });

    it("a worker paused just before the dispatch gate sends nothing once resumed after resolution", async () => {
      const target = await scenarios.requested();
      const pause = barrier();
      scenarios.provider.beforeRefundGate = pause.wait;
      const worker = world.refunds.sendRefund(target.refundId, world.clock.now());
      await pause.ready;
      scenarios.provider.beforeRefundGate = undefined;
      await supersede(target, "succeeded");
      pause.release();
      expect(await worker).toEqual({ kind: "skipped" });
      expect(scenarios.transportsOf(target.paymentId)).toBe(0);
      expect(await scenarios.refundRow(target.refundId)).toMatchObject({ status: "succeeded" });
      expect((await world.payment(target.paymentId)).refunded_amount).toBe(target.total);
    });

    it("a gate refused only by its deadline answers the claim, so the refund stays requested and is sent once later", async () => {
      const target = await scenarios.requested();
      const pause = barrier();
      scenarios.provider.beforeRefundGate = pause.wait;
      const worker = world.refunds.sendRefund(target.refundId, world.clock.now());
      await pause.ready;
      scenarios.provider.beforeRefundGate = undefined;
      world.clock.advanceMinutes(3);
      pause.release();
      expect(await worker).toEqual({ kind: "skipped" });
      expect(scenarios.transportsOf(target.paymentId)).toBe(0);
      expect(await scenarios.refundRow(target.refundId)).toMatchObject({ status: "requested" });
      // A new claim gets a new database time; the fake clock returns to the real time it is compared with.
      world.clock.set(new Date());
      expect(await world.refunds.sendRefund(target.refundId, world.clock.now())).toEqual({
        kind: "answered",
        status: "succeeded",
      });
      expect(scenarios.transportsOf(target.paymentId)).toBe(1);
    });

    it("a contradictory late direct answer after resolution raises attention and overwrites nothing", async () => {
      const target = await scenarios.requested();
      const pause = barrier();
      scenarios.provider.afterRefundTransport = pause.wait;
      const worker = world.refunds.sendRefund(target.refundId, world.clock.now());
      await pause.ready;
      scenarios.provider.afterRefundTransport = undefined;
      await supersede(target, "not_accepted");
      pause.release();
      expect(await worker).toEqual({ kind: "answered", status: "succeeded" });
      expect(scenarios.transportsOf(target.paymentId)).toBe(1);
      expect(await scenarios.refundRow(target.refundId)).toMatchObject({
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
});
