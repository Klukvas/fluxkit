import {
  COD_PAYMENT_METHOD,
  decideCodEligibility,
  type CodIneligibleReason,
  type CodShippingMethodFacts,
} from "@fluxkit/core";
import { ruleViolation } from "../common/problem.js";
import type { PaymentsConfig } from "./payments-config.js";

/**
 * Cash on delivery at checkout (ADR 0063 §7): the one place discovery and placement ask core `decideCodEligibility`, with
 * the shop's switch and cap from `PAYMENT_COD_ENABLED` / `PAYMENT_COD_MAX_AMOUNT` and the facts the checkout read. No I/O,
 * no network: a carrier's COD capability is its declared `cashOnDelivery` member, read from memory.
 */

/** What the checkout knows besides the total (built by `apps/api/src/orders/checkout-cod.ts`). */
export interface CodCheckoutFacts {
  /** False when a line would be backordered. */
  readonly allLinesOnHand: boolean;
  /** `null` when the order has no shipping method. */
  readonly shippingMethod: CodShippingMethodFacts | null;
}

/** The facts of a caller that is not a checkout (no shipping method): `cod` is never eligible with them. */
export const NOT_A_CHECKOUT: CodCheckoutFacts = Object.freeze({
  allLinesOnHand: false,
  shippingMethod: null,
});

/**
 * The reasons discovery reports for `cod`. `cod_disabled` is not one: a shop with COD switched off does not offer it at all,
 * like an online provider that is not configured, so its discovery answer stays exactly what it was before COD existed.
 */
export type CodDiscoveryReason = Exclude<CodIneligibleReason, "cod_disabled">;

export type CodCheckoutEligibility =
  { readonly eligible: true } | { readonly eligible: false; readonly reason: CodDiscoveryReason };

/** The order total the checkout computed, in minor units. */
export interface CheckoutTotal {
  readonly amount: number;
  readonly currency: string;
}

export const COD_METHOD_VIEW = Object.freeze({
  code: COD_PAYMENT_METHOD,
  kind: "cod" as const,
  labelKey: `payment.method.${COD_PAYMENT_METHOD}`,
});

/** The eligibility of `cod` for this checkout; `null` when the shop does not offer COD (`PAYMENT_COD_ENABLED=false`). */
export function codEligibility(
  config: PaymentsConfig,
  total: CheckoutTotal,
  facts: CodCheckoutFacts,
): CodCheckoutEligibility | null {
  const { enabled, maxAmount } = config.cashOnDelivery;
  if (!enabled) {
    return null;
  }
  const decision = decideCodEligibility({
    codEnabled: enabled,
    maxAmount,
    total: total.amount,
    currency: total.currency,
    allLinesOnHand: facts.allLinesOnHand,
    shippingMethod: facts.shippingMethod,
  });
  if (decision.eligible) {
    return decision;
  }
  const { reason } = decision;
  if (reason === "cod_disabled") {
    throw new Error("COD eligibility answered cod_disabled while PAYMENT_COD_ENABLED is true");
  }
  return { eligible: false, reason };
}

/**
 * Placement of an explicit `paymentMethod: "cod"`, after the authoritative totals and shipping, before any reservation:
 * the same predicate as discovery, so a stale UI choice (COD switched off, a method changed, the cap lowered) is refused.
 * Amount, stock and missing payout profiles keep their own rules; the rest are `payment_method_unavailable`.
 */
export function requireCodPlacement(
  config: PaymentsConfig,
  total: CheckoutTotal,
  facts: CodCheckoutFacts,
): void {
  const decision = codEligibility(config, total, facts);
  if (decision?.eligible === true) {
    return;
  }
  if (decision?.reason === "cod_amount_limit") {
    throw ruleViolation(
      "This order is above the amount that can be paid on delivery. Choose another payment method.",
      "cod_amount_limit",
    );
  }
  if (decision?.reason === "cod_profile_missing") {
    throw ruleViolation(
      "Cash on delivery is not available for this delivery method. Choose another delivery method.",
      "cod_profile_missing",
    );
  }
  if (decision?.reason === "backorder_lines") {
    throw codBackorderRefusal();
  }
  throw ruleViolation(
    "This payment method is not available for this order.",
    "payment_method_unavailable",
  );
}

/** A cash-on-delivery order with a line not on hand (also raised under the level lock, at the reservation). */
export function codBackorderRefusal() {
  return ruleViolation(
    "Some items are not in stock yet, so the order cannot be paid on delivery. Choose another payment method.",
    "backorder_lines",
  );
}
