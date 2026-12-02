import {
  normalizeProviderFact,
  type PaymentAttentionCode,
  type ProviderPaymentFact,
} from "@fluxkit/core";

/** Trusted registered provider code; never selected from a provider fact (ADR 0062 §4). */
export const STATUS_PRECEDENCE_PROVIDER = "wayforpay";

/**
 * ADR 0062 §3: a fresh bound Declined/Expired read after the horizon may confirm WayForPay non-collection only under
 * S1-approved current-status semantics. Code-owned and blocked until S1 evidence and owner acceptance, like the
 * authenticated-absence code the real adapter does not emit yet; no environment variable or setting can enable it.
 */
const STATUS_PRECEDENCE_TERMINAL_READ_CLOSURE = "blocked_until_s1" as
  "blocked_until_s1" | "s1_approved";

/** Whether a fresh terminal reference read may write closure proof for this registered provider. */
export const terminalReadClosure = {
  allows(registeredProviderCode: string): boolean {
    return (
      registeredProviderCode !== STATUS_PRECEDENCE_PROVIDER ||
      STATUS_PRECEDENCE_TERMINAL_READ_CLOSURE === "s1_approved"
    );
  },
};

/** The vendor statuses ADR 0062 §4 maps; any other raw status is a diagnostic-only observation. */
const RECOGNISED_REFERENCE_STATUSES: ReadonlySet<string> = new Set([
  "Pending",
  "InProcessing",
  "Approved",
  "Declined",
  "Expired",
  "WaitingAuthComplete",
  "RefundInProcessing",
  "Refunded",
  "Voided",
]);

/** Statuses consistent with an invoice that never collected money; any other observation contradicts absence. */
const UNPAID_REFERENCE_STATUSES: ReadonlySet<string> = new Set([
  "Pending",
  "InProcessing",
  "Declined",
  "Expired",
]);

export function isRecognisedReferenceStatus(providerStatus: string | null): boolean {
  return providerStatus !== null && RECOGNISED_REFERENCE_STATUSES.has(providerStatus);
}

export function isUnpaidReferenceStatus(providerStatus: string | null): boolean {
  return providerStatus !== null && UNPAID_REFERENCE_STATUSES.has(providerStatus);
}

export function assertObservationClock(code: string | undefined, fact: ProviderPaymentFact): void {
  if (code === STATUS_PRECEDENCE_PROVIDER && fact.modifiedAt.getTime() !== 0) {
    throw new RangeError("WayForPay facts require the unknown-clock sentinel");
  }
}

/** The epoch is stored for paired-column CHECKs, but conveys no provider chronology. */
export function projectedProviderModifiedAt(code: string, value: Date | null): string | null {
  return value === null || (code === STATUS_PRECEDENCE_PROVIDER && value.getTime() === 0)
    ? null
    : value.toISOString();
}

/** API observation policy, keeping core's normalization and all legacy-provider decisions unchanged. */
export function decidePaymentObservation(
  registeredProviderCode: string | undefined,
  fact: ProviderPaymentFact,
  target: Parameters<typeof normalizeProviderFact>[1],
  settledFinalAmount: number | null = null,
):
  | ReturnType<typeof normalizeProviderFact>
  | { readonly kind: "refused"; readonly attentionCode: PaymentAttentionCode | null } {
  assertObservationClock(registeredProviderCode, fact);
  if (registeredProviderCode === STATUS_PRECEDENCE_PROVIDER) {
    if (
      target.status === "succeeded" &&
      settledFinalAmount !== null &&
      fact.finalAmount !== null &&
      fact.finalAmount.amount > settledFinalAmount
    ) {
      return { kind: "refused", attentionCode: "amount_mismatch" };
    }
    if (fact.status === null || fact.status === "authorized" || fact.status === "reversed") {
      return {
        kind: "refused",
        attentionCode:
          fact.status === null
            ? "unknown_provider_status"
            : fact.status === "authorized"
              ? "unexpected_provider_status"
              : "external_reversal",
      };
    }
  }
  const decision = normalizeProviderFact(fact, target);
  if (
    registeredProviderCode === STATUS_PRECEDENCE_PROVIDER &&
    decision.kind === "refused" &&
    fact.status === "processing"
  ) {
    return { kind: "refused", attentionCode: "unexpected_provider_status" };
  }
  return decision;
}
