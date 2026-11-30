import type { PriceAdjusterResult } from "@fluxkit/api-kit";
import type {
  DiscountBenefit,
  DiscountCandidate,
  DiscountCurrencyAmounts,
  DiscountScope,
  SupportedCurrency,
} from "@fluxkit/core";
import { couponTermsViolations, type CouponDefinition, type CouponScope } from "./definition.js";

/** The feature's `FEATURES_ENABLED` name, and so the `source` of its adjuster, candidates and cart selections. */
export const COUPONS_SOURCE = "coupons";

const CORE_SCOPE: Readonly<
  Record<Exclude<CouponScope, "order">, "categories" | "products" | "variants">
> = Object.freeze({ category: "categories", product: "products", variant: "variants" });

const UNAVAILABLE: PriceAdjusterResult = Object.freeze({ kind: "unavailable" });

/**
 * Whether the parent row alone allows a use at `now` (plan 3: active, not deleted, `[start, end)`). The adjuster decides
 * this before it reads any child row, so an inactive code costs the same statements as an unknown one. A window shorter
 * than a millisecond (both bounds read rounded up to the same millisecond) is simply empty here.
 */
export function isLiveAt(
  parent: Pick<CouponDefinition, "deleted" | "active" | "startsAt" | "endsAt">,
  at: Date,
): boolean {
  const now = at.getTime();
  if (parent.deleted || !parent.active) return false;
  if (parent.startsAt !== null && now < parent.startsAt.getTime()) return false;
  return parent.endsAt === null || now < parent.endsAt.getTime();
}

/** Whether the definition can be used at `now` in `currency` (live, and offered in that currency). */
function isUsable(
  definition: CouponDefinition,
  at: { readonly now: Date; readonly currency: SupportedCurrency },
): boolean {
  if (!isLiveAt(definition, at.now)) return false;
  // No rows: offered in every currency (percentage, free shipping); rows restrict the currencies.
  return (
    definition.currencies.length === 0 ||
    definition.currencies.some((row) => row.currency === at.currency)
  );
}

function amountsOf(
  definition: CouponDefinition,
  field: "fixedAmount" | "minimumSubtotal",
): DiscountCurrencyAmounts | undefined {
  const entries = definition.currencies.flatMap((row) => {
    const amount = row[field];
    return amount === null ? [] : [[row.currency, amount] as const];
  });
  return entries.length === 0 ? undefined : Object.freeze(Object.fromEntries(entries));
}

/** Only for a definition without rule violations, where each type has its own parameter. */
function benefitOf(definition: CouponDefinition): DiscountBenefit {
  switch (definition.type) {
    case "percentage": {
      if (definition.basisPoints === null)
        throw new Error("A validated percentage has basis points");
      return { type: "percentage", basisPoints: definition.basisPoints };
    }
    case "fixed": {
      const amounts = amountsOf(definition, "fixedAmount");
      if (amounts === undefined) throw new Error("A validated fixed coupon has amounts");
      return { type: "fixed", amounts };
    }
    case "free_shipping":
      return { type: "free_shipping" };
  }
}

function scopeOf(definition: CouponDefinition): DiscountScope {
  if (definition.scope === "order") return { type: "order" };
  // Stored UUIDs as the catalog writes them (lower case); a removed target stays and simply never matches a line.
  return {
    type: CORE_SCOPE[definition.scope],
    ids: definition.targets.map((target) => target.toLowerCase()),
  };
}

/**
 * The adjuster's answer for one stored definition (discounts plan 5 and 7): `unavailable` when it is deleted, inactive,
 * outside `[startsAt, endsAt)` at `now`, not offered in the cart's currency, or breaks a definition rule (rows written
 * around the admin service are never applied); otherwise core's candidate plus the use limits as facts. Targets,
 * minimums, sale exclusion, money and use counts are the host's and core's: nothing here computes an amount.
 */
export function couponEvaluation(
  definition: CouponDefinition,
  at: { readonly now: Date; readonly currency: SupportedCurrency },
): PriceAdjusterResult {
  if (couponTermsViolations(definition).length > 0 || !isUsable(definition, at)) {
    return UNAVAILABLE;
  }
  const minimums = amountsOf(definition, "minimumSubtotal");
  const candidate: DiscountCandidate = {
    source: COUPONS_SOURCE,
    definitionId: definition.id,
    revision: definition.revision,
    code: definition.code,
    benefit: benefitOf(definition),
    scope: scopeOf(definition),
    allowSaleItems: definition.allowSaleItems,
    ...(minimums === undefined ? {} : { minimums }),
  };
  return Object.freeze({
    kind: "candidate",
    candidate,
    limits: Object.freeze({
      totalUses: definition.totalLimit,
      usesPerCustomer: definition.perCustomerLimit,
    }),
  });
}
