import type {
  AdminPaymentRefund,
  RefundResolutionOutcome,
  ResolveAdminRefundBody,
} from "@fluxkit/api-client";
import { canRun } from "../../permissions";

/**
 * The operator's evidence resolution of an uncertain full refund (ADR 0062 §5, `docs/api/payments.md`). Pure. The offer
 * follows the API's own `resolvable` flag (its eligibility rule, computed from the rows it read), and it is still a HINT:
 * the API checks everything again under its locks, including whether a send may still be running, and its refusal is
 * shown. The evidence reference is an opaque case id, checked here with the API's pattern only so a typo is caught
 * before the confirmation.
 */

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

/** Whether to offer "Resolve" on one refund row: the API marks it `resolvable` and the admin may run the route. */
export function isResolvableRefund(
  refund: Pick<AdminPaymentRefund, "resolvable">,
  permissions: readonly string[] | null,
): boolean {
  return refund.resolvable && canRun(permissions, "resolveRefund");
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
