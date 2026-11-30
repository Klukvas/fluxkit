import { Inject, Injectable, Logger } from "@nestjs/common";
import { CLOCK, type Clock } from "../auth/clock.js";
import { retryOnDeadlock } from "../common/deadlock-retry.js";
import { withTransaction, type Transaction } from "../common/transaction.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { OrdersRepository } from "../orders/orders.repository.js";
import {
  PaymentChanges,
  paymentStatusOf,
  refundStatusOf,
  type RefundResolutionOutcome,
} from "./attempts/payment-changes.js";
import {
  PaymentsRepository,
  type PaymentRow,
  type RefundRow,
} from "./attempts/payments.repository.js";
import { STATUS_PRECEDENCE_PROVIDER } from "./payment-observation-policy.js";
import { PaymentRefundDispatch, REFUND_SEND_CLAIM } from "./payment-refund-dispatch.js";
import { scheduleAfterChange } from "./payment-schedule.js";

export interface ResolveRefundInput {
  readonly paymentId: string;
  readonly refundId: string;
  /** From the session only. */
  readonly adminId: string;
  readonly expectedStatus: "unknown" | "processing";
  readonly outcome: RefundResolutionOutcome;
  readonly evidenceReference: string;
}

export type ResolveRefundResult =
  | {
      readonly kind: "resolved";
      /** The same outcome and evidence again: nothing was written. */
      readonly replay: boolean;
      readonly refund: RefundRow;
      readonly payment: PaymentRow;
    }
  /** Missing or another attempt's refund: indistinguishable. */
  | { readonly kind: "not_found" }
  /** Already resolved with another outcome or evidence. */
  | { readonly kind: "conflict" }
  /** The refund is no longer in the status the operator saw. */
  | { readonly kind: "stale" }
  | {
      readonly kind: "not_allowed";
      readonly reason: "not_eligible" | "sender_active";
      /** With `sender_active`: when the sender window closes. */
      readonly retryAt: Date | null;
    };

/**
 * An operator's evidence resolution of an `unknown` or `processing` full WayForPay refund (ADR 0062 §5,
 * `POST /admin/payments/{paymentId}/refunds/{refundId}/resolve`). A local accounting decision under order -> attempt ->
 * refund locks: it never opens credentials or calls the provider, so it also works for a disabled or revoked provider's
 * retained attempt. A stored resolution is checked before the expected status (exact replay or conflict); a sender whose
 * claim may still start transport or record its result is never superseded (`PaymentRefundDispatch.senderWindowEnd`).
 * Time establishes local sender exclusion only; the operator's evidence is what proves the outcome.
 */
@Injectable()
export class PaymentRefundResolutionService {
  private readonly logger = new Logger("Payments");

  constructor(
    @Inject(DRIZZLE) private readonly database: Database,
    @Inject(OrdersRepository) private readonly orders: OrdersRepository,
    @Inject(PaymentsRepository) private readonly payments: PaymentsRepository,
    @Inject(PaymentChanges) private readonly changes: PaymentChanges,
    @Inject(PaymentRefundDispatch) private readonly dispatch: PaymentRefundDispatch,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async resolve(input: ResolveRefundInput): Promise<ResolveRefundResult> {
    const found = await this.payments.findById(this.database, input.paymentId);
    if (found === undefined) {
      return { kind: "not_found" };
    }
    return retryOnDeadlock(
      () =>
        withTransaction(this.database, async (tx) => {
          // The lock order of every payment write: the order row, the attempt, then its refunds.
          await this.orders.lockById(tx, found.orderId);
          const row = await this.payments.lockById(tx, found.id);
          if (row === undefined) {
            throw new Error("A payment attempt disappeared under its order lock");
          }
          const refunds = await this.payments.lockRefundsOfPayment(tx, row.id);
          const refund = refunds.find((entry) => entry.id === input.refundId);
          if (refund === undefined) {
            return { kind: "not_found" as const };
          }
          return this.decide(tx, row, refund, refunds, input);
        }),
      (message) => this.logger.warn(message),
    );
  }

  private async decide(
    tx: Transaction,
    row: PaymentRow,
    refund: RefundRow,
    refunds: readonly RefundRow[],
    input: ResolveRefundInput,
  ): Promise<ResolveRefundResult> {
    if (refund.resolutionOutcome !== null) {
      return refund.resolutionOutcome === input.outcome &&
        refund.resolutionEvidenceReference === input.evidenceReference
        ? { kind: "resolved", replay: true, refund, payment: row }
        : { kind: "conflict" };
    }
    if (!isEligible(row, refund, refunds)) {
      return { kind: "not_allowed", reason: "not_eligible", retryAt: null };
    }
    if (refundStatusOf(refund.status) !== input.expectedStatus) {
      return { kind: "stale" };
    }
    const now = this.clock.now();
    const windowEnd = await this.senderWindowEnd(tx, row.id, refund.id);
    if (windowEnd !== null && now.getTime() < windowEnd.getTime()) {
      return { kind: "not_allowed", reason: "sender_active", retryAt: windowEnd };
    }
    const moved = await this.changes.resolveRefund(tx, row, refund, {
      outcome: input.outcome,
      evidenceReference: input.evidenceReference,
      actorAdminId: input.adminId,
      now,
    });
    if (!moved.ok) {
      throw new Error(`A verified refund resolution was refused: ${moved.reason}`);
    }
    const payment = await this.schedule(tx, moved.payment, now);
    return { kind: "resolved", replay: false, refund: moved.refund, payment };
  }

  /** The newest send claim's window; `null` when the refund was never claimed (no sender can exist). */
  private async senderWindowEnd(
    tx: Transaction,
    paymentId: string,
    refundId: string,
  ): Promise<Date | null> {
    const claims = await this.payments.eventsWithKeyPrefix(
      tx,
      paymentId,
      `${REFUND_SEND_CLAIM}${refundId}:`,
    );
    const newest = claims.reduce<Date | null>(
      (latest, claim) =>
        latest === null || claim.createdAt.getTime() > latest.getTime() ? claim.createdAt : latest,
      null,
    );
    return newest === null ? null : this.dispatch.senderWindowEnd(newest);
  }

  /** Remaining work of the attempt is scheduled afresh; unrelated attention stays as it is. */
  private async schedule(tx: Transaction, row: PaymentRow, now: Date): Promise<PaymentRow> {
    const refunds = await this.payments.lockRefundsOfPayment(tx, row.id);
    return this.changes.update(
      tx,
      row,
      scheduleAfterChange(
        {
          status: paymentStatusOf(row.status),
          previousStatus: null,
          expiresAt: row.expiresAt,
          nextCheckAt: row.nextCheckAt,
          checkAttempts: row.checkAttempts,
          refundStatuses: refunds.map((entry) => refundStatusOf(entry.status)),
        },
        now,
      ),
      now,
    );
  }
}

/**
 * Only the one full refund of a succeeded WayForPay attempt with its stable binding, still `unknown` or `processing`
 * (requested, failed and succeeded refunds are not resolution candidates), and no other refund that is not `failed`.
 */
function isEligible(row: PaymentRow, refund: RefundRow, refunds: readonly RefundRow[]): boolean {
  return (
    row.providerCode === STATUS_PRECEDENCE_PROVIDER &&
    row.status === "succeeded" &&
    row.providerPaymentId !== null &&
    (refund.status === "unknown" || refund.status === "processing") &&
    refund.amount === row.amount &&
    refund.paymentAmount === row.amount &&
    refund.currency === row.currency &&
    refunds.every((entry) => entry.id === refund.id || entry.status === "failed")
  );
}
