import { Inject, Injectable } from "@nestjs/common";
import { notFound, ruleViolation } from "../../common/problem.js";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import {
  REFUND_RESOLUTION_OUTCOMES,
  type RefundResolutionOutcome,
} from "../attempts/payment-changes.js";
import { PaymentsRepository, type RefundRow } from "../attempts/payments.repository.js";
import { PaymentRefundResolutionService } from "../payment-refund-resolution.service.js";
import { refundViewOf, toAdminPayments, type AdminPaymentView } from "./admin-payment-view.js";
import type {
  AdminRefundResolutionResult,
  ResolveRefundBody,
} from "./admin-refund-resolution.schemas.js";

/**
 * Shapes the operator refund resolution route (ADR 0062 §5). The 409 rules are `rule_violation` problems:
 * `refund_resolution_conflict` (resolved before with another outcome or evidence), `refund_resolution_stale` (the
 * status changed) and `refund_resolution_not_allowed` (not a resolvable refund, or a sender may still be running).
 */
@Injectable()
export class AdminRefundResolutionService {
  constructor(
    @Inject(DRIZZLE) private readonly database: Database,
    @Inject(PaymentsRepository) private readonly payments: PaymentsRepository,
    @Inject(PaymentRefundResolutionService)
    private readonly resolutions: PaymentRefundResolutionService,
  ) {}

  async resolve(
    paymentId: string,
    refundId: string,
    adminId: string,
    body: ResolveRefundBody,
  ): Promise<AdminRefundResolutionResult> {
    const result = await this.resolutions.resolve({
      paymentId,
      refundId,
      adminId,
      expectedStatus: body.expectedStatus,
      outcome: body.outcome,
      evidenceReference: body.evidenceReference,
    });
    switch (result.kind) {
      case "not_found":
        throw notFound("Refund");
      case "conflict":
        throw ruleViolation(
          "This refund was already resolved with another outcome or evidence reference.",
          "refund_resolution_conflict",
        );
      case "stale":
        throw ruleViolation(
          "The refund changed since it was shown. Reload the payment and check it again.",
          "refund_resolution_stale",
        );
      case "not_allowed":
        throw ruleViolation(
          result.reason === "sender_active"
            ? `A send of this refund may still be running. Try again after ${result.retryAt?.toISOString() ?? "a few minutes"}.`
            : "Only an unknown or processing full refund of a succeeded WayForPay payment, with no other active refund, can be resolved.",
          "refund_resolution_not_allowed",
        );
      case "resolved":
        break;
    }
    const refunds = await this.payments.listRefundsOfPayments(this.database, [result.payment.id]);
    const events = await this.payments.listEventsOfPayments(this.database, [result.payment.id]);
    const [payment] = toAdminPayments([result.payment], refunds, events);
    if (payment === undefined) {
      throw new Error("A payment view is missing");
    }
    return { refund: toResolvedRefund(result.refund, payment), payment };
  }
}

function toResolvedRefund(
  row: RefundRow,
  payment: AdminPaymentView,
): AdminRefundResolutionResult["refund"] {
  if (
    row.resolutionOutcome === null ||
    row.resolutionEvidenceReference === null ||
    row.resolvedAt === null
  ) {
    throw new Error("A resolved refund has no stored resolution");
  }
  return {
    ...refundViewOf(payment, row.id),
    resolution: {
      outcome: outcomeOf(row.resolutionOutcome),
      evidenceReference: row.resolutionEvidenceReference,
      actorAdminId: row.resolutionActorAdminId,
      resolvedAt: row.resolvedAt.toISOString(),
    },
  };
}

function outcomeOf(value: string): RefundResolutionOutcome {
  const known = REFUND_RESOLUTION_OUTCOMES.find((outcome) => outcome === value);
  if (known === undefined) {
    throw new RangeError(`A refund has an unknown resolution outcome: ${value}`);
  }
  return known;
}
