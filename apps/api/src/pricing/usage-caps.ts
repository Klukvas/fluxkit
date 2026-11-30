import type { DiscountUsageLimits } from "@fluxkit/api-kit";
import type { Transaction } from "../common/transaction.js";
import { serializeDiscountUses, type DiscountUsagePort } from "./discount-usage.port.js";

export { discountUseLockKey } from "./discount-usage.port.js";

export type DiscountUsageCapResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "total_limit_reached" | "customer_limit_reached" };

/**
 * `placement`: inside the checkout `transaction` (the same one the usage port is bound to), after the adjuster's parent
 * lock; takes the definition's use lock and requires READ COMMITTED first (`serializeDiscountUses`), so the count sees
 * every use committed before it. `preview`: the cart and option reads and the cart apply; plain counts without any lock,
 * so a preview never waits for a placement. A preview answer is advice for the shopper; the placement check decides.
 */
export type DiscountUsageCapMode =
  { readonly mode: "preview" } | { readonly mode: "placement"; readonly transaction: Transaction };

export type DiscountUsageCapInput = DiscountUsageCapMode & {
  readonly source: string;
  readonly definitionId: string;
  /** The order's customer; `null` for a guest. */
  readonly customerId: string | null;
  readonly limits: DiscountUsageLimits;
};

function checkLimit(value: unknown): void {
  if (value !== null && !(Number.isSafeInteger(value) && (value as number) >= 1)) {
    throw new RangeError("Discount usage limits must be positive safe integers or null");
  }
}

/** Validates the shape of an adjuster's `limits` (a feature bug throws, it is never read as "unlimited"). */
export function checkDiscountUsageLimits(limits: DiscountUsageLimits): void {
  checkLimit(limits.totalUses);
  checkLimit(limits.usesPerCustomer);
}

/**
 * Owner answer 4A as definition validity: a definition with a per-customer limit needs a signed-in customer. The host
 * applies it on EVERY evaluation (preview, apply and placement), whatever the benefit, so a guest never sees such a code
 * as applied, pending or without benefit. Pure; no count.
 */
export function customerEligible(limits: DiscountUsageLimits, customerId: string | null): boolean {
  return limits.usesPerCustomer === null || customerId !== null;
}

/**
 * The cap check of plan 6.1 step 5. Call it ONLY for a positive benefit (core `needsUsageCheck`) and only after
 * `customerEligible` passed. At placement it first serializes on the definition's use lock (after the adjuster's parent
 * lock), then counts with one statement per count, so it sees every use committed before the lock. The total limit is
 * checked first, then the customer's own uses. A refusal is shown to the shopper only as the generic
 * `discount_unavailable`.
 */
export async function checkDiscountUsageCaps(
  usage: DiscountUsagePort,
  input: DiscountUsageCapInput,
): Promise<DiscountUsageCapResult> {
  const { totalUses, usesPerCustomer } = input.limits;
  checkDiscountUsageLimits(input.limits);
  if (!customerEligible(input.limits, input.customerId)) {
    throw new Error(
      "A per-customer limit without a customer reached the cap check: run customerEligible first",
    );
  }
  if (totalUses === null && usesPerCustomer === null) {
    return { ok: true };
  }
  if (input.mode === "placement") {
    await serializeDiscountUses(input.transaction, input.source, input.definitionId);
  }
  const definition = { source: input.source, definitionId: input.definitionId };
  if (totalUses !== null && (await usage.count(definition)) >= totalUses) {
    return { ok: false, reason: "total_limit_reached" };
  }
  if (usesPerCustomer !== null && input.customerId !== null) {
    if ((await usage.count({ ...definition, customerId: input.customerId })) >= usesPerCustomer) {
      return { ok: false, reason: "customer_limit_reached" };
    }
  }
  return { ok: true };
}
