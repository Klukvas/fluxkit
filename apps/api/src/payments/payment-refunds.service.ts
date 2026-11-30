import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  decideRefund,
  PROVIDER_REFUND_STATUSES,
  refundStatusAfterCall,
  type Money,
  type PaymentProviderPort,
  type PaymentProviderResult,
  type ProviderRefundStatus,
  type RefundInput,
  type RefundRefusal,
} from "@fluxkit/core";
import { retryOnDeadlock } from "../common/deadlock-retry.js";
import { applyJobLimits, type JobLimits } from "../common/job-limits.js";
import { withTransaction, type Transaction } from "../common/transaction.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import {
  PaymentChanges,
  paymentStatusOf,
  refundRecordOf,
  refundStatusOf,
} from "./attempts/payment-changes.js";
import {
  PaymentsRepository,
  type PaymentRow,
  type RefundRow,
} from "./attempts/payments.repository.js";
import { moneyOf } from "./payment-facts.service.js";
import {
  callPaymentProvider,
  describePaymentCall,
  type PaymentCallOutcome,
} from "./payment-provider-call.js";
import {
  PaymentRefundDispatch,
  REFUND_RETRY_ANSWER,
  REFUND_SEND_CLAIM,
  type RefundDispatch,
} from "./payment-refund-dispatch.js";
import { loadRefundHold } from "./payment-refund-hold.js";
import { scheduleAfterChange } from "./payment-schedule.js";
import { PAYMENT_TIMINGS, PAYMENTS_CONFIG, type PaymentsConfig } from "./payments-config.js";
import { PaymentProviders } from "./registry/payment-providers.js";

export type AdminRefundResult =
  | { readonly kind: "requested"; readonly replay: boolean; readonly refund: RefundRow }
  | { readonly kind: "refused"; readonly reason: RefundRefusal }
  | { readonly kind: "not_found" }
  /** The same `Idempotency-Key` was used for another payment, amount or note. */
  | { readonly kind: "idempotency_key_reused" };

export type SendRefundResult =
  /** The provider answered; the refund is now `processing`, `succeeded` or `failed`. */
  | { readonly kind: "answered"; readonly status: ProviderRefundStatus }
  /** The answer was lost (a timeout, an error, a malformed answer): `unknown`, settled by a status read, never resent. */
  | { readonly kind: "unknown" }
  /** Throttled, nothing processed: the refund stays `requested` and is sent again later. */
  | { readonly kind: "rate_limited"; readonly retryAfterSeconds: number | null }
  /** Another sender holds the claim, or the refund is no longer `requested`: nothing was sent. */
  | { readonly kind: "skipped" };

/** One committed send claim, captured under the payment and refund row locks. */
interface RefundClaim {
  readonly kind: "claimed";
  readonly row: PaymentRow;
  readonly refund: RefundRow;
  readonly attempt: number;
  readonly claimKey: string;
  /** The claim journal row's database `created_at`. */
  readonly claimedAt: Date;
}

const SEND_CLAIM = REFUND_SEND_CLAIM;
const RETRY_ANSWER = REFUND_RETRY_ANSWER;

/** A held refund (ADR 0062 §4) is not sent; job 11 looks at it again after this long. */
const REFUND_HOLD_RECHECK_MS = 15 * 60_000;

/**
 * Refunds of a succeeded attempt (ADR 0032 decisions 11 and 13; owner answer 3). A refund never changes the order status.
 *
 * Sending is EXACTLY ONCE per claim: before the provider call, a journal row with the unique dedupe key
 * `system:refund-send:<refundId>:<n>` is committed (two senders cannot both insert it); the call runs with no transaction
 * open; the answer is recorded under the payment row lock. Throttling (`rate_limited`, nothing processed) records
 * `system:refund-retry:<refundId>:<n>`, which frees claim `n + 1`. A claim without an answer is a send that died
 * mid-call: once it is older than `PAYMENT_TIMINGS.refundClaimStaleMs` the refund becomes `unknown` and is settled from
 * the provider's refund list by our refund id (`extRef`), never by a second call (a double refund would lose money).
 *
 * ADR 0062 (WayForPay): a provider whose refund requires a dispatch gate gets the per-claim `PaymentRefundDispatch` gate
 * (selected from the trusted registered provider's capability, never from input); only a gate that refused before
 * transport proves nothing was sent, so that claim is answered like a throttled call and the refund stays `requested`
 * (a gate never started when the call timed out or threw proves nothing: `unknown`). The journal-derived
 * refund hold blocks manual admission and every send; a late answer after an operator's evidence resolution can only
 * raise `refund_mismatch` attention, never overwrite the evidence or send again. Legacy providers keep two arguments.
 */
@Injectable()
export class PaymentRefundsService {
  private readonly logger = new Logger("Payments");

  constructor(
    @Inject(DRIZZLE) private readonly database: Database,
    @Inject(PaymentsRepository) private readonly payments: PaymentsRepository,
    @Inject(PaymentChanges) private readonly changes: PaymentChanges,
    @Inject(PaymentProviders) private readonly registry: PaymentProviders,
    @Inject(PAYMENTS_CONFIG) private readonly config: PaymentsConfig,
    @Inject(PaymentRefundDispatch) private readonly dispatch: PaymentRefundDispatch,
  ) {}

  /**
   * An admin's full or partial refund (the service method the admin route of plan step 8 calls; `payments.refund`).
   * Under the payment row lock: replay by `Idempotency-Key`, core `decideRefund` with every refund of the payment (the
   * cumulative limit holds under concurrency), insert `requested`. The send happens after commit (`sendRefund`, by the
   * route or job 11).
   */
  async requestAdminRefund(input: {
    /** The order in the route: a payment of another order is `not_found` (no oracle across orders). */
    readonly orderId: string;
    readonly paymentId: string;
    readonly adminId: string | null;
    readonly amount: Money;
    readonly note: string;
    readonly idempotencyKey: string;
    readonly now: Date;
  }): Promise<AdminRefundResult> {
    return retryOnDeadlock(
      () =>
        withTransaction(this.database, async (tx) => {
          const row = await this.payments.lockById(tx, input.paymentId);
          if (row === undefined || row.orderId !== input.orderId) {
            return { kind: "not_found" as const };
          }
          const replayed = await this.payments.findRefundByIdempotencyKey(tx, input.idempotencyKey);
          if (replayed !== undefined) {
            // The same key with another payment, amount, currency or note is another request.
            return replayed.paymentId === row.id &&
              replayed.amount === input.amount.amount &&
              replayed.currency === input.amount.currency &&
              replayed.note === input.note
              ? { kind: "requested" as const, replay: true, refund: replayed }
              : { kind: "idempotency_key_reused" as const };
          }
          const refunds = await this.payments.lockRefundsOfPayment(tx, row.id);
          if (await loadRefundHold(tx, this.payments, row, refunds)) {
            // An unexplained provider refund indication (ADR 0062 §4): no second refund, whatever the attention flag.
            this.logger.warn(`Payment ${row.id}: refund held by a provider refund indication`);
            return { kind: "refused" as const, reason: "refund_not_allowed" as const };
          }
          const provider = await this.registry.forPayment(row, tx);
          const decision = decideRefund({
            payment: {
              status: paymentStatusOf(row.status),
              amount: moneyOf(row.amount, row.currency),
              // The provider's view caps the refund: money returned outside the shop is never refunded twice.
              finalAmount: row.finalAmount === null ? null : moneyOf(row.finalAmount, row.currency),
            },
            refunds: refunds.map(refundRecordOf),
            amount: input.amount,
            capabilities: {
              partialRefunds: provider?.capabilities.partialRefunds ?? false,
              multipleRefunds: provider?.capabilities.multipleRefunds ?? false,
            },
          });
          if (!decision.ok) {
            return { kind: "refused" as const, reason: decision.reason };
          }
          const refund = await this.changes.createRefund(tx, row, {
            amount: input.amount.amount,
            reason: "admin",
            actor: "admin",
            note: input.note,
            actorAdminId: input.adminId,
            idempotencyKey: input.idempotencyKey,
            now: input.now,
          });
          await this.changes.update(
            tx,
            row,
            { nextCheckAt: input.now, checkAttempts: 0 },
            input.now,
          );
          return { kind: "requested" as const, replay: false, refund };
        }),
      (message) => this.logger.warn(message),
    );
  }

  /** Sends one `requested` refund (see the class comment). Safe to call from several places at once. */
  async sendRefund(refundId: string, now: Date, limits?: JobLimits): Promise<SendRefundResult> {
    const claimed = await this.inTransaction(limits, (tx) => this.claim(tx, refundId, now));
    if (claimed.kind !== "claimed") {
      return claimed.result;
    }
    const { refund, attempt, claimKey } = claimed;
    const provider = await this.registry.forPayment(claimed.row);
    // Selected from the trusted registered provider's capability, never from input.
    const dispatch =
      provider?.capabilities.referenceLookup === true ? this.dispatchFor(claimed) : undefined;
    const call = await this.callRefund(claimed, provider, dispatch);
    if (dispatch !== undefined && call !== undefined && provedUnsent(dispatch)) {
      return this.inTransaction(limits, (tx) =>
        this.recordUnsent(tx, refund.id, claimKey, attempt, now),
      );
    }
    const result = this.checkedAnswer(refund.id, call);
    return this.inTransaction(limits, (tx) =>
      this.recordAnswer(tx, refund.id, attempt, result, now),
    );
  }

  private dispatchFor({ row, refund, claimKey, claimedAt }: RefundClaim): RefundDispatch {
    return this.dispatch.for({
      orderId: row.orderId,
      paymentId: row.id,
      refundId: refund.id,
      claimKey,
      claimedAt,
      binding: row,
      refundAmount: refund.amount,
    });
  }

  /** The provider call, with no transaction open; `undefined` when there is no provider or provider id to call. */
  private async callRefund(
    { row, refund }: RefundClaim,
    provider: PaymentProviderPort | undefined,
    dispatch: RefundDispatch | undefined,
  ): Promise<PaymentCallOutcome<{ status: ProviderRefundStatus }> | undefined> {
    const providerPaymentId = row.providerPaymentId;
    if (provider === undefined || providerPaymentId === null) {
      return undefined;
    }
    const input: RefundInput = {
      providerPaymentId,
      refundId: refund.id,
      amount: moneyOf(refund.amount, refund.currency),
      full: refund.amount === row.amount,
    };
    return callPaymentProvider<{ status: ProviderRefundStatus }>(
      (signal) =>
        dispatch === undefined
          ? provider.refund(input, signal)
          : provider.refund(input, signal, dispatch.gate),
      this.config.providerTimeoutMs,
    );
  }

  /** The result to record; a missing provider is `not_sent`, an answer outside the port `unknown` (decision 13). */
  private checkedAnswer(
    refundId: string,
    call: PaymentCallOutcome<{ status: ProviderRefundStatus }> | undefined,
  ): PaymentProviderResult<{ status: ProviderRefundStatus }> {
    const answered: PaymentProviderResult<{ status: ProviderRefundStatus }> = call?.result ?? {
      ok: false,
      reason: "not_sent",
      providerCodes: ["provider_not_loaded"],
    };
    // A malformed answer may have reached the provider, so it is never treated as unsent.
    const result: PaymentProviderResult<{ status: ProviderRefundStatus }> =
      answered.ok && !PROVIDER_REFUND_STATUSES.includes(answered.value.status)
        ? { ok: false, reason: "unavailable", providerCodes: ["malformed_answer"] }
        : answered;
    if (call !== undefined && !result.ok) {
      this.logger.warn(
        `Refund ${refundId}: refund ${answered.ok ? "malformed answer" : describePaymentCall(call)}`,
      );
    }
    return result;
  }

  private async claim(
    tx: Transaction,
    refundId: string,
    now: Date,
  ): Promise<RefundClaim | { kind: "done"; result: SendRefundResult }> {
    const found = await this.payments.findRefund(tx, refundId);
    if (found === undefined) {
      throw new Error("No such refund");
    }
    const row = await this.payments.lockById(tx, found.paymentId);
    const refunds = await this.payments.lockRefundsOfPayment(tx, found.paymentId);
    const refund = refunds.find((entry) => entry.id === refundId);
    if (row === undefined || refund === undefined || refund.status !== "requested") {
      return { kind: "done", result: { kind: "skipped" } };
    }
    const claims = await this.payments.eventsWithKeyPrefix(
      tx,
      row.id,
      `${SEND_CLAIM}${refund.id}:`,
    );
    const answers = await this.payments.eventsWithKeyPrefix(
      tx,
      row.id,
      `${RETRY_ANSWER}${refund.id}:`,
    );
    if (claims.length > answers.length) {
      return { kind: "done", result: await this.settleOpenClaim(tx, row, refund, now) };
    }
    if (await loadRefundHold(tx, this.payments, row, refunds)) {
      return { kind: "done", result: await this.holdRequested(tx, row, refund.id, now) };
    }
    return this.insertClaim(tx, row, refund, claims.length + 1, now);
  }

  /** A claim without an answer: skipped while its sender may still run, then `unknown` (it may have reached the provider). */
  private async settleOpenClaim(
    tx: Transaction,
    row: PaymentRow,
    refund: RefundRow,
    now: Date,
  ): Promise<SendRefundResult> {
    if (now.getTime() - refund.updatedAt.getTime() < PAYMENT_TIMINGS.refundClaimStaleMs) {
      return { kind: "skipped" };
    }
    this.logger.warn(`Refund ${refund.id}: a send has no recorded answer; it is unknown now`);
    const moved = await this.changes.transitionRefund(tx, row, refund, "unknown", "system", {
      now,
    });
    if (moved.ok) {
      await this.schedule(tx, moved.payment, now);
    }
    return { kind: "unknown" };
  }

  /** Commits claim `attempt`; a concurrent sender that inserted it first wins and this one skips. */
  private async insertClaim(
    tx: Transaction,
    row: PaymentRow,
    refund: RefundRow,
    attempt: number,
    now: Date,
  ): Promise<RefundClaim | { kind: "done"; result: SendRefundResult }> {
    const claimKey = `${SEND_CLAIM}${refund.id}:${String(attempt)}`;
    const inserted = await this.changes.note(tx, row.id, { source: "system", dedupeKey: claimKey });
    if (!inserted) {
      return { kind: "done", result: { kind: "skipped" } };
    }
    await this.payments.touchRefund(tx, refund.id, now);
    // The database time of the claim row: the dispatch gate's absolute deadline counts from it (ADR 0062 §5).
    const [claimRow] = (await this.payments.eventsWithKeyPrefix(tx, row.id, claimKey)).filter(
      (entry) => entry.dedupeKey === claimKey,
    );
    if (claimRow === undefined) {
      throw new Error("A refund send claim disappeared inside its own transaction");
    }
    return { kind: "claimed", row, refund, attempt, claimKey, claimedAt: claimRow.createdAt };
  }

  /** A held `requested` refund is not sent: attention (the first open code stays) and a later look by job 11. */
  private async holdRequested(
    tx: Transaction,
    row: PaymentRow,
    refundId: string,
    now: Date,
  ): Promise<SendRefundResult> {
    this.logger.warn(`Refund ${refundId}: not sent, held by a provider refund indication`);
    const flagged = await this.changes.raiseAttention(tx, row, "external_reversal", now);
    await this.changes.update(
      tx,
      flagged,
      { nextCheckAt: new Date(now.getTime() + REFUND_HOLD_RECHECK_MS) },
      now,
    );
    return { kind: "skipped" };
  }

  /**
   * The dispatch gate proved that this claim sent nothing: answered like a throttled call, so the refund stays
   * `requested` and a later claim may send it, unless it is no longer requested (a stale claim made it `unknown`, an
   * operator resolved it), in which case nothing is written.
   */
  private async recordUnsent(
    tx: Transaction,
    refundId: string,
    claimKey: string,
    attempt: number,
    now: Date,
  ): Promise<SendRefundResult> {
    const found = await this.payments.findRefund(tx, refundId);
    if (found === undefined) {
      throw new Error("A refund disappeared while it was sent");
    }
    const row = await this.payments.lockById(tx, found.paymentId);
    const refunds = await this.payments.lockRefundsOfPayment(tx, found.paymentId);
    const refund = refunds.find((entry) => entry.id === refundId);
    if (row === undefined || refund === undefined) {
      throw new Error("A refund disappeared while it was sent");
    }
    const claims = await this.payments.eventsWithKeyPrefix(tx, row.id, claimKey);
    if (refund.status !== "requested" || !claims.some((entry) => entry.dedupeKey === claimKey)) {
      return { kind: "skipped" };
    }
    await this.changes.note(tx, row.id, {
      source: "system",
      dedupeKey: `${RETRY_ANSWER}${refund.id}:${String(attempt)}`,
    });
    if (await loadRefundHold(tx, this.payments, row, refunds)) {
      return this.holdRequested(tx, row, refund.id, now);
    }
    await this.schedule(tx, row, now);
    return { kind: "skipped" };
  }

  private async recordAnswer(
    tx: Transaction,
    refundId: string,
    attempt: number,
    result: PaymentProviderResult<{ status: ProviderRefundStatus }>,
    now: Date,
  ): Promise<SendRefundResult> {
    const found = await this.payments.findRefund(tx, refundId);
    if (found === undefined) {
      throw new Error("A refund disappeared while it was sent");
    }
    let row = await this.payments.lockById(tx, found.paymentId);
    const refund = (await this.payments.lockRefundsOfPayment(tx, found.paymentId)).find(
      (entry) => entry.id === refundId,
    );
    if (row === undefined || refund === undefined) {
      throw new Error("A refund disappeared while it was sent");
    }
    const outcome = refundStatusAfterCall(result);
    const current = refundStatusOf(refund.status);
    if (outcome.status === "requested") {
      if (current === "requested") {
        await this.changes.note(tx, row.id, {
          source: "system",
          dedupeKey: `${RETRY_ANSWER}${refund.id}:${String(attempt)}`,
        });
        const waitMs =
          outcome.retryAfterSeconds === null
            ? PAYMENT_TIMINGS.rateLimitedRetryMs
            : outcome.retryAfterSeconds * 1_000;
        await this.changes.update(tx, row, { nextCheckAt: new Date(now.getTime() + waitMs) }, now);
      }
      return { kind: "rate_limited", retryAfterSeconds: outcome.retryAfterSeconds };
    }
    if (refund.resolutionOutcome !== null) {
      // An operator already resolved it from evidence: a late answer never overwrites it or sends again (ADR 0062 §5).
      if (contradictsResolution(refund.resolutionOutcome, outcome.status)) {
        this.logger.warn(
          `Refund ${refund.id}: a late answer contradicts the operator's resolution`,
        );
        row = await this.changes.raiseAttention(tx, row, "refund_mismatch", now);
      }
      await this.schedule(tx, row, now);
      return outcome.status === "unknown"
        ? { kind: "unknown" }
        : { kind: "answered", status: outcome.status };
    }
    if (current === "requested" || (current === "unknown" && outcome.status !== "unknown")) {
      // Our own call's answer (system); a refund a stale claim already made `unknown` is settled by it as a provider report.
      const actor = current === "requested" ? "system" : "provider";
      const moved = await this.changes.transitionRefund(tx, row, refund, outcome.status, actor, {
        now,
        columns: outcome.status === "failed" ? { failureCode: outcome.failureCode } : {},
      });
      if (moved.ok) {
        row = moved.payment;
        if (outcome.attentionCode !== null) {
          row = await this.changes.raiseAttention(tx, row, outcome.attentionCode, now);
        }
      }
    }
    await this.schedule(tx, row, now);
    return outcome.status === "unknown"
      ? { kind: "unknown" }
      : { kind: "answered", status: outcome.status };
  }

  private async schedule(tx: Transaction, row: PaymentRow, now: Date): Promise<void> {
    const refunds = await this.payments.lockRefundsOfPayment(tx, row.id);
    const status = paymentStatusOf(row.status);
    await this.changes.update(
      tx,
      row,
      scheduleAfterChange(
        {
          status,
          // Treated as entered, so unsettled refund work starts its backoff afresh.
          previousStatus: null,
          expiresAt: row.expiresAt,
          nextCheckAt: row.nextCheckAt,
          checkAttempts: row.checkAttempts,
          refundStatuses: refunds.map((refund) => refundStatusOf(refund.status)),
        },
        now,
      ),
      now,
    );
  }

  private inTransaction<T>(
    limits: JobLimits | undefined,
    work: (tx: Transaction) => Promise<T>,
  ): Promise<T> {
    return retryOnDeadlock(
      () =>
        withTransaction(this.database, async (tx) => {
          if (limits !== undefined) {
            await applyJobLimits(tx, limits);
          }
          return work(tx);
        }),
      (message) => this.logger.warn(message),
    );
  }
}

/**
 * Only a gate that REFUSED before its transport proves this claim sent nothing. A gate never started when the call timed
 * out or threw proves nothing: the port forbids transmitting outside `dispatch.start`, but a provider that breaks that
 * obligation may have sent the refund, and treating it as unsent would free a second claim (a double refund). Such a call
 * is recorded like any lost answer (`unknown`, never resent).
 */
function provedUnsent(dispatch: RefundDispatch): boolean {
  return dispatch.close() === "refused";
}

/** Evidence of the opposite outcome: a provider acceptance after `not_accepted`, a refusal after `succeeded`. */
function contradictsResolution(resolution: string, answered: string): boolean {
  return resolution === "not_accepted"
    ? answered === "succeeded" || answered === "processing"
    : answered === "failed";
}
