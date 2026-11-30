import { z } from "zod";
import { timestampSchema, uuidSchema } from "../../common/openapi-formats.js";
import { adminPaymentRefundSchema, adminPaymentSchema } from "../../orders/orders.schemas.js";
import { REFUND_RESOLUTION_OUTCOMES } from "../attempts/payment-changes.js";

/** ADR 0062 §5: an opaque case or document id, never a URL, statement, account, PAN, secret or explanation. */
export const REFUND_EVIDENCE_REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/** `POST /admin/payments/{paymentId}/refunds/{refundId}/resolve`. Strict: an unknown member is a `400`. */
export const resolveRefundSchema = z.strictObject({
  expectedStatus: z.enum(["unknown", "processing"]).meta({
    description:
      "The refund status the operator saw; a refund that changed since is `409 rule_violation` `refund_resolution_stale`.",
  }),
  outcome: z.enum(REFUND_RESOLUTION_OUTCOMES).meta({
    description:
      "`succeeded`: the evidence shows the provider returned the full amount. `not_accepted`: it conclusively shows the provider never accepted the refund (silence or a pending entry is not such evidence); the refund fails with `operator_not_accepted` and nothing is sent.",
  }),
  evidenceReference: z.string().regex(REFUND_EVIDENCE_REFERENCE_PATTERN).meta({
    description:
      "The id of the case or document in the restricted operator system that identifies the bound merchant, the attempt, the full amount and currency and the outcome. 1 to 128 of `A-Z a-z 0-9 _ . : -`, starting with a letter or digit; never a URL, a statement, an account, a card number or free text.",
  }),
});

/** Restricted: only the answers of the resolution route carry it (`payments.refund`), never the order views. */
export const adminRefundResolutionSchema = z.object({
  outcome: z.enum(REFUND_RESOLUTION_OUTCOMES),
  evidenceReference: z.string(),
  actorAdminId: uuidSchema
    .nullable()
    .meta({ description: "The admin who resolved it; null once that admin user was deleted." }),
  resolvedAt: timestampSchema,
});

export const adminResolvedRefundSchema = adminPaymentRefundSchema.extend({
  resolution: adminRefundResolutionSchema,
});

export const adminRefundResolutionResultSchema = z.object({
  refund: adminResolvedRefundSchema.meta({
    description: "The refund afterwards (`succeeded` or `failed`) with its restricted resolution.",
  }),
  payment: adminPaymentSchema.meta({ description: "The payment attempt afterwards." }),
});

export type ResolveRefundBody = z.output<typeof resolveRefundSchema>;
export type AdminRefundResolutionResult = z.output<typeof adminRefundResolutionResultSchema>;
