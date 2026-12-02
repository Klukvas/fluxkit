// Admin API shapes of payments. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type * as Admin from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { money } from "./common.js";

export const paymentStatus = {
  enum: [
    "creating",
    "awaiting_customer",
    "processing",
    "succeeded",
    "failed",
    "expired",
    "invalidated",
    "create_unknown",
  ],
} as const;

export const paymentRefund: Shape<Admin.AdminPaymentRefund> = {
  object: {
    id: "string",
    amount: money,
    status: { enum: ["requested", "processing", "succeeded", "failed", "unknown"] },
    reason: { enum: ["admin", "late_payment", "duplicate_payment", "amount_mismatch"] },
    note: { nullable: "string" },
    actorAdminId: { nullable: "string" },
    failureCode: { nullable: "string" },
    resolvable: "boolean",
    createdAt: "string",
    updatedAt: "string",
  },
};

export const payment: Shape<Admin.AdminPayment> = {
  object: {
    id: "string",
    providerCode: "string",
    providerPaymentId: { nullable: "string" },
    status: paymentStatus,
    amount: money,
    finalAmount: { nullable: money },
    refundedAmount: money,
    refundableAmount: money,
    providerStatus: { nullable: "string" },
    providerModifiedAt: { nullable: "string" },
    failureCode: { nullable: "string" },
    orderOutcome: {
      nullable: {
        enum: [
          "applied",
          "already_paid",
          "order_not_payable",
          "amount_mismatch",
          "reference_conflict",
        ],
      },
    },
    needsAttention: "boolean",
    attentionCode: {
      nullable: {
        enum: [
          "late_payment",
          "duplicate_payment",
          "amount_mismatch",
          "fact_not_bound",
          "unknown_provider_status",
          "unexpected_provider_status",
          "external_reversal",
          "refund_failed",
          "refund_mismatch",
          "reconcile_gave_up",
        ],
      },
    },
    card: { nullable: { object: { system: "string", last4: "string" } } },
    createdBy: { enum: ["customer", "guest", "admin"] },
    expiresAt: "string",
    createdAt: "string",
    updatedAt: "string",
    nextCheckAt: { nullable: "string" },
    refunds: { array: paymentRefund },
    history: {
      array: {
        object: {
          source: { enum: ["webhook", "poll", "create", "admin", "system"] },
          fromStatus: { nullable: paymentStatus },
          toStatus: { nullable: paymentStatus },
          providerStatus: { nullable: "string" },
          providerModifiedAt: { nullable: "string" },
          applied: "boolean",
          failureCode: { nullable: "string" },
          actorAdminId: { nullable: "string" },
          action: { nullable: { enum: ["attention_cleared"] } },
          at: "string",
        },
      },
    },
  },
};

export const paymentList: Shape<Admin.AdminPaymentList> = { object: { items: { array: payment } } };
export const paymentPage: Shape<Admin.AdminPaymentPage> = {
  object: {
    items: { array: { object: { orderId: "string", orderNumber: "string", payment } } },
    total: "integer",
    limit: "integer",
    nextCursor: { nullable: "string" },
  },
};
export const refundResult: Shape<Admin.AdminRefundResult> = {
  object: { refund: paymentRefund, payment },
};
export const resolutionOutcome = { enum: ["succeeded", "not_accepted"] } as const;
export const refundResolutionResult: Shape<Admin.AdminRefundResolutionResult> = {
  object: {
    refund: {
      object: {
        ...paymentRefund.object,
        resolution: {
          object: {
            outcome: resolutionOutcome,
            evidenceReference: "string",
            actorAdminId: { nullable: "string" },
            resolvedAt: "string",
          },
        },
      },
    },
    payment,
  },
};
