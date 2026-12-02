import {
  describeFieldError,
  describeProblem,
  type MessageDescriptor,
  type ProblemLike,
} from "../../lib/problem-messages";

/**
 * Reasons only the order operations answer (cash on delivery, ADR 0063 and 0066: order, shipment, COD settlement and
 * payment operations, which only the orders and payments areas call). Their `errors.reason.<code>` messages live in the
 * lazy `orders` message file, and this list lives here, in the orders area, not in the shell's `KNOWN_REASON_CODES`: both
 * stay out of the initial JavaScript (entry budget of `build-output.spec.ts`). The two areas describe their refusals with
 * the functions below; both load `orders` before they render, and `messages.spec.ts` checks that only areas loading
 * `orders` call those operations. Anywhere else such a code reads as an unknown one: the generic message and the code.
 */
export const ORDER_AREA_REASON_CODES = [
  "reservation_not_active",
  "cod_waybill_required",
  "cod_waybill_pending",
  "cod_amount_mismatch",
  "cod_dispatched",
  "cod_not_payable",
  "cod_payout_conflict",
  "cod_order_closed",
  "cod_evidence_required",
  "currency_mismatch",
  "already_resolved",
  // the COD shipment routes (`docs/api/shipping.md`, "Cash on delivery"): label, cancel, reconcile and confirm-absent,
  // and the manual waybill record (ADR 0066)
  "operation_in_progress",
  "no_open_operation",
  "not_cod_shipment",
  "cod_manual_waybill",
  "not_cod_manual",
  "cod_order_not_open",
  "cod_dispatch_deadline_passed",
  "waybill_not_found",
  "claim_too_recent",
  "zero_total",
] as const;

function isOrderAreaReason(code: string): boolean {
  return (ORDER_AREA_REASON_CODES as readonly string[]).includes(code);
}

/** `describeProblem` that also knows the orders-area reasons of a rule violation. */
export function describeOrderAreaProblem(status: number, problem: ProblemLike): MessageDescriptor {
  return problem.code === "rule_violation" &&
    problem.rule !== undefined &&
    isOrderAreaReason(problem.rule)
    ? { key: `errors.reason.${problem.rule}` }
    : describeProblem(status, problem);
}

/** `describeFieldError` that also knows the orders-area reasons of an `errors[]` entry. */
export function describeOrderAreaFieldError(code: string): MessageDescriptor {
  return isOrderAreaReason(code) ? { key: `errors.reason.${code}` } : describeFieldError(code);
}
