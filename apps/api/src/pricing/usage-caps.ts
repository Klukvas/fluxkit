import type { DiscountUsageLimits, DiscountUsagePort } from "@fluxkit/api-kit";

export type DiscountUsageCapResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: "total_limit_reached" | "customer_required" | "customer_limit_reached";
    };

export interface DiscountUsageCapInput {
  readonly source: string;
  readonly definitionId: string;
  /** The order's customer; `null` for a guest. */
  readonly customerId: string | null;
  readonly limits: DiscountUsageLimits;
}

function checkLimit(value: number | null): void {
  if (value !== null && !(Number.isSafeInteger(value) && value >= 1)) {
    throw new RangeError("Discount usage limits must be positive safe integers or null");
  }
}

/**
 * The cap check of plan 6.1 step 5. Call it ONLY for a positive benefit (core `needsUsageCheck`), at placement after
 * the adjuster took its parent lock: each count is its own statement, so it sees every use committed before the lock.
 * The total limit is checked first; a per-customer limit needs a signed-in customer (owner answer 4A) and counts the
 * orders of `customerId`. A refusal is shown to the shopper only as the generic `discount_unavailable`.
 */
export async function checkDiscountUsageCaps(
  usage: DiscountUsagePort,
  input: DiscountUsageCapInput,
): Promise<DiscountUsageCapResult> {
  const { totalUses, usesPerCustomer } = input.limits;
  checkLimit(totalUses);
  checkLimit(usesPerCustomer);
  const definition = { source: input.source, definitionId: input.definitionId };
  if (totalUses !== null && (await usage.count(definition)) >= totalUses) {
    return { ok: false, reason: "total_limit_reached" };
  }
  if (usesPerCustomer !== null) {
    if (input.customerId === null) {
      return { ok: false, reason: "customer_required" };
    }
    if ((await usage.count({ ...definition, customerId: input.customerId })) >= usesPerCustomer) {
      return { ok: false, reason: "customer_limit_reached" };
    }
  }
  return { ok: true };
}
