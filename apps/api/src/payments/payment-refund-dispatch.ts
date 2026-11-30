import { Inject, Injectable, Logger } from "@nestjs/common";
import type { IntegrationTransportGate } from "@fluxkit/core";
import { withTransaction, type Transaction } from "../common/transaction.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { OrdersRepository } from "../orders/orders.repository.js";
import { PaymentsRepository, type PaymentRow } from "./attempts/payments.repository.js";
import { errorNameOf } from "./payment-provider-call.js";
import { loadRefundHold } from "./payment-refund-hold.js";
import {
  PAYMENT_TIMINGS,
  PAYMENTS_CONFIG,
  referenceRecoveryMarginMs,
  type PaymentsConfig,
} from "./payments-config.js";
import { PaymentProviders } from "./registry/payment-providers.js";

/** The journal key prefixes of the exactly-once refund send (`PaymentRefundsService`). */
export const REFUND_SEND_CLAIM = "system:refund-send:";
export const REFUND_RETRY_ANSWER = "system:refund-retry:";

/** ADR 0062 §5: the bounded budget of the transaction that records a send's result. */
const RESULT_RECORD_BUDGET_MS = 30_000;

/** One committed send claim and the attempt binding it was made for (captured under the claim's locks). */
export interface RefundSendClaim {
  readonly orderId: string;
  readonly paymentId: string;
  readonly refundId: string;
  /** `system:refund-send:<refundId>:<n>`: the exact claim generation. */
  readonly claimKey: string;
  /** The claim journal row's database `created_at`. */
  readonly claimedAt: Date;
  readonly binding: Pick<
    PaymentRow,
    "providerCode" | "providerPaymentId" | "integrationCredentialVersionId" | "amount" | "currency"
  >;
  readonly refundAmount: number;
}

/** No transport may start at or after this instant (`claim.created_at + refundClaimStaleMs`). */
export function refundSendBefore(claimedAt: Date): Date {
  return new Date(claimedAt.getTime() + PAYMENT_TIMINGS.refundClaimStaleMs);
}

/**
 * Until this instant a sender of the claim may still start its transport or record its result, so an operator cannot
 * supersede it: `sendBefore + margin + 30 s` (ADR 0062 §5), with the one shared recovery margin of §3. Local sender
 * exclusion only, never proof of non-acceptance.
 */
export function refundSenderWindowEnd(claimedAt: Date, config: PaymentsConfig): Date {
  return new Date(
    refundSendBefore(claimedAt).getTime() +
      referenceRecoveryMarginMs(config) +
      RESULT_RECORD_BUDGET_MS,
  );
}

/** `unused`: start was never called; `refused`: the gate refused before transport; `started`: transport began. */
export type RefundGateState = "unused" | "refused" | "started";

export interface RefundDispatch {
  readonly gate: IntegrationTransportGate;
  /**
   * Closes the gate and answers what happened. A gate closed before it started never starts later (the check and the
   * transport start run with no await between them), so neither `unused` nor `refused` ever transmits through this gate.
   * Only `refused` is taken as proof that nothing was sent: a provider breaking the port may transmit outside an unused gate.
   */
  close(): RefundGateState;
}

class RefundDispatchClosed extends Error {
  constructor() {
    super("refund_dispatch_closed");
  }
}

/**
 * Builds the per-claim refund dispatch gate of ADR 0062 §5 for providers whose refund requires it (WayForPay). One short
 * transaction locks order -> attempt -> refund rows (-> integration/version for a managed binding, through the existing
 * credential-authority check), verifies the exact claim generation, the binding, `requested`, no resolution, no refund
 * hold, the absolute deadline and the caller's abort, then starts the transport synchronously before COMMIT. The remote
 * answer is awaited after commit: no database lock spans the HTTP completion.
 */
@Injectable()
export class PaymentRefundDispatch {
  private readonly logger = new Logger("Payments");

  constructor(
    @Inject(DRIZZLE) private readonly database: Database,
    @Inject(OrdersRepository) private readonly orders: OrdersRepository,
    @Inject(PaymentsRepository) private readonly payments: PaymentsRepository,
    @Inject(PaymentProviders) private readonly registry: PaymentProviders,
    @Inject(PAYMENTS_CONFIG) private readonly config: PaymentsConfig,
  ) {}

  /** The sender window end of a claim made at `claimedAt` with this API's provider timeout. */
  senderWindowEnd(claimedAt: Date): Date {
    return refundSenderWindowEnd(claimedAt, this.config);
  }

  for(claim: RefundSendClaim): RefundDispatch {
    let state: RefundGateState = "unused";
    let closed = false;
    const sendBefore = refundSendBefore(claim.claimedAt).getTime();
    const gate: IntegrationTransportGate = {
      start: async (signal, begin) => {
        if (state !== "unused" || closed) {
          state = state === "started" ? state : "refused";
          throw new RefundDispatchClosed();
        }
        try {
          const pending = await withTransaction(this.database, async (tx) => {
            const databaseNow = await this.verify(tx, claim);
            // No await from here to `begin`: the last checks and the transport start are one synchronous step.
            if (closed || state !== "unused" || signal.aborted) throw new RefundDispatchClosed();
            // The deadline counts from the claim row's database time, so it is checked on the database clock.
            if (databaseNow.getTime() >= sendBefore) throw new RefundDispatchClosed();
            state = "started";
            const started = begin();
            // Awaited after commit below; a rejection before then must not be unhandled, and is logged by class only.
            void started.completion.catch((error: unknown) => {
              this.logger.warn(
                `Refund ${claim.refundId}: refund_transport_rejected error=${errorNameOf(error)}`,
              );
            });
            return started;
          });
          return await pending.completion;
        } catch (error) {
          if (state === "unused") state = "refused";
          throw error;
        }
      },
    };
    return {
      gate,
      close: () => {
        closed = true;
        return state;
      },
    };
  }

  /** Every locked check of the gate; answers the database time read last, after the locks were taken. */
  private async verify(tx: Transaction, claim: RefundSendClaim): Promise<Date> {
    await this.orders.lockById(tx, claim.orderId);
    const row = await this.payments.lockById(tx, claim.paymentId);
    const refunds = await this.payments.lockRefundsOfPayment(tx, claim.paymentId);
    const refund = refunds.find((entry) => entry.id === claim.refundId);
    if (
      row === undefined ||
      refund === undefined ||
      row.orderId !== claim.orderId ||
      row.status !== "succeeded" ||
      row.providerCode !== claim.binding.providerCode ||
      row.providerPaymentId !== claim.binding.providerPaymentId ||
      row.integrationCredentialVersionId !== claim.binding.integrationCredentialVersionId ||
      row.amount !== claim.binding.amount ||
      row.currency !== claim.binding.currency ||
      refund.status !== "requested" ||
      refund.resolutionOutcome !== null ||
      refund.amount !== claim.refundAmount
    ) {
      throw new RefundDispatchClosed();
    }
    if (!(await this.isCurrentClaim(tx, claim))) throw new RefundDispatchClosed();
    if (await loadRefundHold(tx, this.payments, row, refunds)) throw new RefundDispatchClosed();
    // The managed binding's integration and version are locked here, after the payment rows (lifecycle order).
    await this.registry.assertFactAuthority(tx, row, claim.binding.integrationCredentialVersionId);
    return this.payments.databaseNow(tx);
  }

  /** The claim is the newest generation of this refund and nothing answered it yet. */
  private async isCurrentClaim(tx: Transaction, claim: RefundSendClaim): Promise<boolean> {
    const claims = await this.payments.eventsWithKeyPrefix(
      tx,
      claim.paymentId,
      `${REFUND_SEND_CLAIM}${claim.refundId}:`,
    );
    const generation = claim.claimKey.slice(`${REFUND_SEND_CLAIM}${claim.refundId}:`.length);
    const newest = claims.reduce<string | undefined>(
      (latest, entry) =>
        latest === undefined || generationOf(entry.dedupeKey) > generationOf(latest)
          ? entry.dedupeKey
          : latest,
      undefined,
    );
    return (
      newest === claim.claimKey &&
      !(await this.payments.hasEvent(tx, `${REFUND_RETRY_ANSWER}${claim.refundId}:${generation}`))
    );
  }
}

function generationOf(key: string): number {
  return Number(key.slice(key.lastIndexOf(":") + 1));
}
