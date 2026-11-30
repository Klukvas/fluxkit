import { createHash, randomUUID } from "node:crypto";
import { expect } from "vitest";
import type { ProblemBody } from "../common/problem.filter.js";
import type { AdminRefundResolutionResult } from "../payments/admin/admin-refund-resolution.schemas.js";
import type { AdminRefundResult } from "../payments/admin/admin-payments.schemas.js";
import type { RunningApp, StartAppOptions } from "./app.js";
import { http, type HttpResult } from "./http.js";
import { PaymentWorld } from "./payment-world.js";
import {
  ReferenceTestPaymentProvider,
  referenceTestPaymentProviders,
} from "./reference-provider.js";
import { TEST_PAYMENT_PROVIDER_CODE, testPaymentProviders } from "./test-payment-provider.js";

/**
 * TEST ONLY. Shared scenarios of the WayForPay-shaped refund specs (ADR 0062 §4 and §5) against real Postgres/Redis with
 * the synthetic reference provider (never vendor evidence): paid attempts, refunds in each state, the resolution route
 * and journal indications as the webhook path stores them.
 */

export type Problem = Partial<Pick<ProblemBody, "code" | "detail" | "rule">>;
export type Resolved = HttpResult<AdminRefundResolutionResult & Problem>;

const HIGH = { maxAttempts: 100_000, windowMinutes: 10 };

/** Past the sender window of a claim made now: 2 min deadline + 30 s provider margin (this world) + 30 s recording. */
export const PAST_WINDOW_MINUTES = 4;

export interface Paid {
  readonly orderId: string;
  readonly paymentId: string;
  readonly total: number;
}

export interface RefundRowForResolution {
  status: string;
  failure_code: string | null;
  resolution_outcome: string | null;
  resolution_evidence_reference: string | null;
  resolution_actor_admin_id: string | null;
  resolved_at: Date | null;
}

export async function startRefundWorld(
  options: Pick<StartAppOptions, "paymentCallTimeoutMs"> = {},
): Promise<{ world: PaymentWorld; scenarios: RefundScenarios }> {
  const world = await PaymentWorld.start({
    extraPaymentProviders: [...testPaymentProviders(), ...referenceTestPaymentProviders()],
    rateLimits: { checkout: HIGH, paymentRefund: HIGH, paymentResync: HIGH },
    ...options,
  });
  return { world, scenarios: new RefundScenarios(world) };
}

export class RefundScenarios {
  readonly provider: ReferenceTestPaymentProvider;

  constructor(private readonly world: PaymentWorld) {
    this.provider = world.app.app.get(ReferenceTestPaymentProvider);
  }

  /** Resets both providers; the fake clock restarts at the real time so claim windows line up with the database. */
  reset(): void {
    this.world.resetProvider();
    this.provider.source.reset();
    this.provider.resetRefunds();
    this.world.clock.set(new Date());
  }

  /** A succeeded WayForPay attempt in env mode, with a paid fixture invoice under the attempt id. */
  async paid(): Promise<Paid> {
    const world = this.world;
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
    this.provider.seedSucceeded(paymentId, { amount: placed.total, currency: "UAH" });
    return { orderId: placed.id, paymentId, total: placed.total };
  }

  /** Refund transports that reached the fixture for one attempt (job 11 also works on other specs' leftovers). */
  transportsOf(paymentId: string): number {
    return this.provider.source.refundCalls.filter((call) => call.providerPaymentId === paymentId)
      .length;
  }

  /** A succeeded fake-provider (legacy) attempt, paid by its signed webhook. */
  async legacyPaid(): Promise<Paid> {
    const world = this.world;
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

  requestRefund(
    target: Paid,
    running: RunningApp = this.world.app,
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
  async uncertain(status: "unknown" | "processing" = "unknown") {
    const target = await this.paid();
    if (status === "unknown") {
      this.provider.source.failNext({ operation: "refund", afterEffect: true });
    } else {
      this.provider.source.refundMode = "processing";
    }
    const answer = await this.requestRefund(target);
    expect(answer.status, JSON.stringify(answer.body)).toBe(202);
    expect(answer.body.refund.status).toBe(status);
    expect(this.transportsOf(target.paymentId)).toBe(1);
    return { ...target, refundId: answer.body.refund.id };
  }

  /** A `requested` refund (stored, not sent) of a fresh paid attempt. */
  async requested(): Promise<Paid & { refundId: string }> {
    const target = await this.paid();
    const created = await this.world.refunds.requestAdminRefund({
      orderId: target.orderId,
      paymentId: target.paymentId,
      adminId: this.world.orders.ownerId,
      amount: { amount: target.total, currency: "UAH" },
      note: "Returned",
      idempotencyKey: randomUUID(),
      now: this.world.clock.now(),
    });
    if (created.kind !== "requested") throw new Error(JSON.stringify(created));
    return { ...target, refundId: created.refund.id };
  }

  resolve(
    paymentId: string,
    refundId: string,
    body: unknown,
    options: { running?: RunningApp; csrf?: boolean } = {},
  ): Promise<Resolved> {
    return http(
      (options.running ?? this.world.app).baseUrl,
      "POST",
      `/admin/payments/${paymentId}/refunds/${refundId}/resolve`,
      { body, csrf: options.csrf },
    );
  }

  async refundRow(refundId: string): Promise<RefundRowForResolution> {
    const result = await this.world.pool.query<RefundRowForResolution>(
      `select status, failure_code, resolution_outcome, resolution_evidence_reference, resolution_actor_admin_id,
         resolved_at from payment_refund where id = $1`,
      [refundId],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error("no such refund");
    return row;
  }

  /** The resolution journal notes of an attempt and the refund status events of one refund. */
  async writes(paymentId: string, refundId: string) {
    const journal = await this.world.eventsOf(paymentId);
    const outbox = await this.world.pool.query<{ payload: Record<string, unknown> }>(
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
  async journalIndication(target: Paid, status = "RefundInProcessing", source = "webhook") {
    const digest = createHash("sha256").update(randomUUID()).digest("hex");
    const key =
      source === "webhook"
        ? `webhook:${digest}`
        : `poll:${status}:1970-01-01T00:00:00.000Z:null:${digest}`;
    await this.world.pool.query(
      `insert into payment_event (payment_id, source, dedupe_key, provider_status, provider_modified_at, amount, currency,
         applied) values ($1, $2, $3, $4, to_timestamp(0), $5, 'UAH', false)`,
      [target.paymentId, source, key, status, target.total],
    );
  }

  /** The send-claim and retry-answer journal keys of one refund. */
  async sendJournal(paymentId: string, refundId: string) {
    const keys = (await this.world.eventsOf(paymentId)).map((entry) => entry.dedupe_key ?? "");
    return {
      claims: keys.filter((key) => key.startsWith(`system:refund-send:${refundId}:`)),
      retries: keys.filter((key) => key.startsWith(`system:refund-retry:${refundId}:`)),
    };
  }
}

export const evidence = (outcome: "succeeded" | "not_accepted", expectedStatus = "unknown") => ({
  expectedStatus,
  outcome,
  evidenceReference: `CASE-${randomUUID().slice(0, 8)}`,
});
