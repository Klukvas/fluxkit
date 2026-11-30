import type {
  AdminPayment,
  AdminPaymentRefund,
  RefundResolutionOutcome,
  ResolveAdminRefundBody,
} from "@fluxkit/api-client";
import { canRun } from "../../permissions";

/**
 * The operator's evidence resolution of an uncertain full refund (ADR 0062 §5, `docs/api/payments.md`). Pure. The offer
 * is a HINT: the API checks the provider, the binding, the other refunds and whether a send may still be running, under
 * its locks, and its refusal is shown. The evidence reference is an opaque case id, checked here with the API's pattern
 * only so a typo is caught before the confirmation.
 */

/** The provider whose uncertain refunds an operator may resolve (the API's trusted provider code). */
const RESOLVABLE_PROVIDER = "wayforpay";

export const REFUND_EVIDENCE_REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
export const REFUND_EVIDENCE_REFERENCE_MAX_LENGTH = 128;

export const REFUND_RESOLUTION_OUTCOMES = [
  "succeeded",
  "not_accepted",
] as const satisfies readonly RefundResolutionOutcome[];

/** The `409 rule_violation` rules of the resolution route; each has its own message. */
export const REFUND_RESOLUTION_RULES = [
  "refund_resolution_conflict",
  "refund_resolution_stale",
  "refund_resolution_not_allowed",
] as const;

/** Whether to offer "Resolve" on one refund row: an unknown or processing full refund of a succeeded WayForPay payment. */
export function isResolvableRefund(
  payment: Pick<AdminPayment, "providerCode" | "status" | "amount">,
  refund: Pick<AdminPaymentRefund, "status" | "amount">,
  permissions: readonly string[] | null,
): boolean {
  return (
    payment.providerCode === RESOLVABLE_PROVIDER &&
    payment.status === "succeeded" &&
    (refund.status === "unknown" || refund.status === "processing") &&
    refund.amount.amount === payment.amount.amount &&
    refund.amount.currency === payment.amount.currency &&
    canRun(permissions, "resolveRefund")
  );
}

export interface ResolutionValues {
  outcome: RefundResolutionOutcome | "";
  evidenceReference: string;
}

export interface ResolutionIssues {
  outcome?: "required";
  evidenceReference?: "required" | "invalid";
}

export type ResolutionPlan =
  { ok: true; body: ResolveAdminRefundBody } | { ok: false; issues: ResolutionIssues };

/** The body to send, or what is missing. `expectedStatus` is the status the admin saw (a newer one is `409 stale`). */
export function planResolution(
  values: ResolutionValues,
  refund: Pick<AdminPaymentRefund, "status">,
): ResolutionPlan {
  const reference = values.evidenceReference.trim();
  const issues: ResolutionIssues = {
    ...(values.outcome === "" ? { outcome: "required" as const } : {}),
    ...(reference === ""
      ? { evidenceReference: "required" as const }
      : REFUND_EVIDENCE_REFERENCE_PATTERN.test(reference)
        ? {}
        : { evidenceReference: "invalid" as const }),
  };
  if (
    values.outcome === "" ||
    issues.evidenceReference !== undefined ||
    (refund.status !== "unknown" && refund.status !== "processing")
  ) {
    return { ok: false, issues };
  }
  return {
    ok: true,
    body: { expectedStatus: refund.status, outcome: values.outcome, evidenceReference: reference },
  };
}
