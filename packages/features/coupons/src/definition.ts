import { BASIS_POINTS_PER_UNIT, isSupportedCurrency, MAX_AMOUNT } from "@fluxkit/core";
import { isCouponCode } from "./code.js";

/*
 * The coupon definition rules (discounts plan 3 and 7): pure, no I/O. The database's row CHECKs cover what one row can
 * see; these rules also cover what spans rows (currency coverage, targets), and the adjuster re-checks a stored definition
 * with them before it is ever applied. The admin writer (PR 3 C2) validates with the same function under the parent lock.
 */

export const COUPON_TYPES = ["percentage", "fixed", "free_shipping"] as const;
export type CouponType = (typeof COUPON_TYPES)[number];

/** One scope kind per definition; a target scope names catalog UUIDs (no catalog foreign key, plan 3 "Targets"). */
export const COUPON_SCOPES = ["order", "category", "product", "variant"] as const;
export type CouponScope = (typeof COUPON_SCOPES)[number];

export const MAX_COUPON_TARGETS = 100;

/** The use limits are `integer` columns: positive, at most 2^31 - 1. */
export const MAX_COUPON_LIMIT = 2_147_483_647;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One `coupon_currency` row: the fixed amount (fixed type only) and/or the minimum eligible subtotal, in minor units. */
export interface CouponCurrencyTerms {
  readonly currency: string;
  readonly fixedAmount: number | null;
  readonly minimumSubtotal: number | null;
}

/** Everything an admin decides about a definition. */
export interface CouponTerms {
  /** Normalized (`normalizeCouponCode`). */
  readonly code: string;
  readonly type: CouponType;
  /** Percentage only: 1 to 10 000 (0.01 % to 100 %). */
  readonly basisPoints: number | null;
  readonly scope: CouponScope;
  /** Category, product or variant UUIDs of a target scope; none for `order`. */
  readonly targets: readonly string[];
  readonly allowSaleItems: boolean;
  readonly active: boolean;
  /** Half-open `[startsAt, endsAt)`, UTC instants; `null` is open. */
  readonly startsAt: Date | null;
  readonly endsAt: Date | null;
  readonly totalLimit: number | null;
  readonly perCustomerLimit: number | null;
  /** Soft-deleted: the code stays reserved and the definition is never usable again. */
  readonly deleted: boolean;
  readonly currencies: readonly CouponCurrencyTerms[];
}

/** A stored definition: its terms plus identity and revision. */
export interface CouponDefinition extends CouponTerms {
  readonly id: string;
  readonly revision: number;
}

export type CouponRule =
  | "code_format"
  | "type_unknown"
  | "basis_points_range"
  | "basis_points_forbidden"
  | "scope_unknown"
  | "free_shipping_order_scope"
  | "targets_forbidden"
  | "targets_required"
  | "targets_too_many"
  | "target_format"
  | "target_duplicate"
  | "date_invalid"
  | "dates_order"
  | "limit_range"
  | "deleted_active"
  | "fixed_currency_required"
  | "currency_unknown"
  | "currency_duplicate"
  | "currency_terms_empty"
  | "fixed_amount_required"
  | "fixed_amount_forbidden"
  | "fixed_amount_range"
  | "minimum_range"
  | "minimum_coverage";

/** `path` names the field (`currencies.1.fixedAmount`, `targets.0`), so an admin form can point at it. */
export interface CouponRuleViolation {
  readonly path: string;
  readonly rule: CouponRule;
}

const violation = (path: string, rule: CouponRule): CouponRuleViolation =>
  Object.freeze({ path, rule });

const isAmountWithin = (value: number, minimum: number): boolean =>
  Number.isSafeInteger(value) && value >= minimum && value <= MAX_AMOUNT;

function typeViolations(terms: CouponTerms): CouponRuleViolation[] {
  if (!(COUPON_TYPES as readonly string[]).includes(terms.type)) {
    return [violation("type", "type_unknown")];
  }
  if (terms.type !== "percentage") {
    return terms.basisPoints === null ? [] : [violation("basisPoints", "basis_points_forbidden")];
  }
  const points = terms.basisPoints;
  return points !== null &&
    Number.isInteger(points) &&
    points >= 1 &&
    points <= BASIS_POINTS_PER_UNIT
    ? []
    : [violation("basisPoints", "basis_points_range")];
}

function scopeViolations(terms: CouponTerms): CouponRuleViolation[] {
  if (!(COUPON_SCOPES as readonly string[]).includes(terms.scope)) {
    return [violation("scope", "scope_unknown")];
  }
  if (terms.type === "free_shipping" && terms.scope !== "order") {
    return [violation("scope", "free_shipping_order_scope")];
  }
  if (terms.scope === "order") {
    return terms.targets.length === 0 ? [] : [violation("targets", "targets_forbidden")];
  }
  if (terms.targets.length === 0) return [violation("targets", "targets_required")];
  if (terms.targets.length > MAX_COUPON_TARGETS) return [violation("targets", "targets_too_many")];
  const seen = new Set<string>();
  return terms.targets.flatMap((target, index) => {
    if (!UUID.test(target)) return [violation(`targets.${String(index)}`, "target_format")];
    const key = target.toLowerCase();
    if (seen.has(key)) return [violation(`targets.${String(index)}`, "target_duplicate")];
    seen.add(key);
    return [];
  });
}

function dateViolations(terms: CouponTerms): CouponRuleViolation[] {
  const invalid = (["startsAt", "endsAt"] as const).filter((field) => {
    const value = terms[field];
    return value !== null && Number.isNaN(value.getTime());
  });
  if (invalid.length > 0) return invalid.map((field) => violation(field, "date_invalid"));
  const { startsAt, endsAt } = terms;
  return startsAt !== null && endsAt !== null && startsAt.getTime() >= endsAt.getTime()
    ? [violation("endsAt", "dates_order")]
    : [];
}

function limitViolations(terms: CouponTerms): CouponRuleViolation[] {
  return (["totalLimit", "perCustomerLimit"] as const).flatMap((field) => {
    const value = terms[field];
    return value === null ||
      (Number.isSafeInteger(value) && value >= 1 && value <= MAX_COUPON_LIMIT)
      ? []
      : [violation(field, "limit_range")];
  });
}

function currencyRowViolations(terms: CouponTerms): CouponRuleViolation[] {
  const seen = new Set<string>();
  const fixed = terms.type === "fixed";
  const anyMinimum = terms.currencies.some((row) => row.minimumSubtotal !== null);
  return terms.currencies.flatMap((row, index) => {
    const at = `currencies.${String(index)}`;
    if (!isSupportedCurrency(row.currency))
      return [violation(`${at}.currency`, "currency_unknown")];
    if (seen.has(row.currency)) return [violation(`${at}.currency`, "currency_duplicate")];
    seen.add(row.currency);
    if (row.fixedAmount === null && row.minimumSubtotal === null) {
      return [violation(at, "currency_terms_empty")];
    }
    const found: CouponRuleViolation[] = [];
    if (row.fixedAmount === null) {
      if (fixed) found.push(violation(`${at}.fixedAmount`, "fixed_amount_required"));
    } else if (!fixed) {
      found.push(violation(`${at}.fixedAmount`, "fixed_amount_forbidden"));
    } else if (!isAmountWithin(row.fixedAmount, 1)) {
      found.push(violation(`${at}.fixedAmount`, "fixed_amount_range"));
    }
    if (row.minimumSubtotal === null) {
      // A minimum restricts the currencies a code is offered in, so a fixed code with one needs it in every currency.
      if (fixed && anyMinimum) found.push(violation(`${at}.minimumSubtotal`, "minimum_coverage"));
    } else if (!isAmountWithin(row.minimumSubtotal, 0)) {
      found.push(violation(`${at}.minimumSubtotal`, "minimum_range"));
    }
    return found;
  });
}

function currencyViolations(terms: CouponTerms): CouponRuleViolation[] {
  if (terms.type === "fixed" && terms.currencies.length === 0) {
    return [violation("currencies", "fixed_currency_required")];
  }
  return currencyRowViolations(terms);
}

/**
 * Every rule the terms break, in field order; empty when they are a valid definition. Never throws on bad values: a
 * stored row that breaks a rule is data to refuse, not a crash.
 */
export function couponTermsViolations(terms: CouponTerms): readonly CouponRuleViolation[] {
  return Object.freeze([
    ...(isCouponCode(terms.code) ? [] : [violation("code", "code_format")]),
    ...typeViolations(terms),
    ...scopeViolations(terms),
    ...dateViolations(terms),
    ...limitViolations(terms),
    ...(terms.deleted && terms.active ? [violation("active", "deleted_active")] : []),
    ...currencyViolations(terms),
  ]);
}
