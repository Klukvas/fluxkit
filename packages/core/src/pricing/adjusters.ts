import { CODE_PATTERN } from "../catalog/limits.js";
import type { ShippingPayer } from "../shipping/limits.js";
import { isSupportedCurrency } from "./currency.js";
import type { SupportedCurrency } from "./currency.js";
import { BASIS_POINTS_PER_UNIT } from "./limits.js";
import { createMoney } from "./money.js";
import type { Money } from "./money.js";

/** Locked catalog facts, supplied by the host; no feature or catalog lookup belongs in pure arithmetic. */
export interface DiscountPricedLine {
  readonly variantId: string;
  readonly productId: string;
  /** Assigned categories AND their ancestors; the caller resolves descendants, never the search index. */
  readonly categoryIds: readonly string[];
  readonly quantity: number;
  readonly unitAmount: number;
  readonly compareAtAmount?: number | null | undefined;
  readonly currency: SupportedCurrency;
}

export type DiscountCurrencyAmounts = Readonly<Partial<Record<SupportedCurrency, number>>>;

export type DiscountBenefit =
  | { readonly type: "percentage"; readonly basisPoints: number }
  | { readonly type: "fixed"; readonly amounts: DiscountCurrencyAmounts }
  | { readonly type: "free_shipping" };

/** Arrays represent immutable ID sets; repeated IDs never multiply eligibility. Empty targets never mean all. */
export type DiscountScope =
  | { readonly type: "order" }
  | { readonly type: "categories" | "products" | "variants"; readonly ids: readonly string[] };

export interface DiscountCandidate {
  readonly source: string;
  readonly definitionId: string;
  readonly revision: number;
  readonly code: string;
  readonly benefit: DiscountBenefit;
  readonly scope: DiscountScope;
  readonly allowSaleItems: boolean;
  /** Absent means no minimum; a configured map restricts currencies, including when its amount is zero. */
  readonly minimums?: DiscountCurrencyAmounts;
}

/** Selection/requirement facts, not carrier estimates. Only a selected shop charge can be waived. */
export type DiscountShippingFacts =
  | { readonly mode: "digital_only" }
  | { readonly mode: "no_method" }
  | { readonly mode: "shipping_method_required" }
  | { readonly mode: "method"; readonly payer: ShippingPayer; readonly price: Money };

export type DiscountCandidateResult =
  | { readonly ok: true; readonly candidate: DiscountCandidate }
  | { readonly ok: false; readonly reason: "invalid_candidate" };

function record(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function currencyAmounts(value: unknown, positive: boolean): DiscountCurrencyAmounts | null {
  if (!record(value) || Object.keys(value).length === 0) return null;
  const amounts: Partial<Record<SupportedCurrency, number>> = {};
  for (const [currency, amount] of Object.entries(value)) {
    if (!isSupportedCurrency(currency)) return null;
    const checked = createMoney(amount, currency);
    if (!checked.ok || checked.money.amount < (positive ? 1 : 0)) return null;
    amounts[currency] = checked.money.amount;
  }
  return Object.freeze(amounts);
}

function benefitOf(value: unknown): DiscountBenefit | null {
  if (!record(value)) return null;
  switch (value.type) {
    case "percentage":
      return typeof value.basisPoints === "number" &&
        Number.isInteger(value.basisPoints) &&
        value.basisPoints >= 1 &&
        value.basisPoints <= BASIS_POINTS_PER_UNIT
        ? Object.freeze({ type: "percentage", basisPoints: value.basisPoints })
        : null;
    case "fixed": {
      const amounts = currencyAmounts(value.amounts, true);
      return amounts === null ? null : Object.freeze({ type: "fixed", amounts });
    }
    case "free_shipping":
      return Object.freeze({ type: "free_shipping" });
    default:
      return null;
  }
}

function scopeOf(value: unknown): DiscountScope | null {
  if (!record(value)) return null;
  if (value.type === "order") return Object.freeze({ type: "order" });
  if (value.type !== "categories" && value.type !== "products" && value.type !== "variants")
    return null;
  if (!Array.isArray(value.ids)) return null;
  // Indexed reads visit holes, which array predicates skip before set construction exposes undefined.
  for (let index = 0; index < value.ids.length; index += 1) {
    const id: unknown = value.ids[index];
    if (typeof id !== "string" || id.length === 0) return null;
  }
  return Object.freeze({
    type: value.type,
    ids: Object.freeze([...new Set(value.ids as string[])]),
  });
}

/**
 * Feature definitions are data, so invalid benefits are typed refusals, not caller-bug exceptions. Copies prevent later
 * feature mutations from changing a validated candidate. Currency coverage is checked for the evaluated order, never converted.
 * Definition lifecycle, code normalization and target existence remain the feature/host's responsibility.
 */
export function validateDiscountCandidate(input: unknown): DiscountCandidateResult {
  const invalid = (): DiscountCandidateResult =>
    Object.freeze({ ok: false, reason: "invalid_candidate" });
  if (
    !record(input) ||
    typeof input.source !== "string" ||
    !CODE_PATTERN.test(input.source) ||
    typeof input.definitionId !== "string" ||
    input.definitionId.length === 0 ||
    typeof input.code !== "string" ||
    input.code.length === 0 ||
    typeof input.revision !== "number" ||
    !Number.isSafeInteger(input.revision) ||
    input.revision < 1 ||
    typeof input.allowSaleItems !== "boolean"
  )
    return invalid();
  const benefit = benefitOf(input.benefit);
  const scope = scopeOf(input.scope);
  const minimums =
    input.minimums === undefined ? undefined : currencyAmounts(input.minimums, false);
  if (benefit === null || scope === null || minimums === null) return invalid();
  return Object.freeze({
    ok: true,
    candidate: Object.freeze({
      source: input.source,
      definitionId: input.definitionId,
      revision: input.revision,
      code: input.code,
      benefit,
      scope,
      allowSaleItems: input.allowSaleItems,
      ...(minimums === undefined ? {} : { minimums }),
    }),
  });
}
