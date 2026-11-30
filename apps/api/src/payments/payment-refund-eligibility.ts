import type { PaymentRow, RefundRow } from "./attempts/payments.repository.js";
import { STATUS_PRECEDENCE_PROVIDER } from "./payment-observation-policy.js";

/**
 * Whether the operator evidence resolution of ADR 0062 §5 may take this refund, apart from the sender window: only the
 * one full refund of a succeeded WayForPay attempt with its stable binding, still `unknown` or `processing` (requested,
 * failed and succeeded refunds are not resolution candidates), and no other refund that is not `failed`. Pure; the
 * resolution service decides with it under its locks, and the admin refund view (`resolvable`) shows the same rule.
 */
export function isResolvableRefund(
  row: PaymentRow,
  refund: RefundRow,
  refunds: readonly RefundRow[],
): boolean {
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
