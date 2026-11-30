import type { TotalsAdjustment } from "../orders/totals.js";
import { SHIPPING_PAYERS } from "../shipping/limits.js";
import { validateDiscountCandidate } from "./adjusters.js";
import type { DiscountCandidate, DiscountPricedLine, DiscountShippingFacts } from "./adjusters.js";
import { allocateDiscount } from "./allocation.js";
import type { DiscountAllocation, DiscountAllocationBase } from "./allocation.js";
import { isSupportedCurrency } from "./currency.js";
import type { SupportedCurrency } from "./currency.js";
import { MAX_QUANTITY } from "./limits.js";
import { addMoney, createMoney, multiplyByQuantity, negateMoney, percentageOf } from "./money.js";
import type { Money } from "./money.js";

export interface DiscountEvaluationInput {
  readonly lines: readonly DiscountPricedLine[];
  readonly currency: SupportedCurrency;
  /** At most one candidate: stacking is deliberately outside this contract. */
  readonly candidate?: DiscountCandidate | undefined;
  readonly shipping: DiscountShippingFacts;
}

export type DiscountRefusal =
  | "invalid_candidate"
  | "currency_not_offered"
  | "currency_mismatch"
  | "line_total_out_of_range"
  | "subtotal_out_of_range"
  | "below_minimum"
  | "no_eligible_lines"
  | "zero_benefit";

export interface DiscountDecision {
  readonly ok: true;
  readonly status: "identity" | "applied" | "pending_shipping" | "no_benefit";
  readonly merchandiseDiscount: Money;
  readonly shippingDiscount: Money;
  /** Positive savings; order discountTotal keeps its existing negative sign. */
  readonly discountAmount: Money;
  readonly allocations: readonly DiscountAllocation[];
  /** Exactly one negative adjustment on positive benefit; gross lines and gross shipping must remain unchanged. */
  readonly adjustment: TotalsAdjustment | null;
  readonly needsUsageCheck: boolean;
}

export type DiscountEvaluationResult =
  | DiscountDecision
  | { readonly ok: false; readonly reason: DiscountRefusal; readonly needsUsageCheck: false };

function refuse(reason: DiscountRefusal): DiscountEvaluationResult {
  return Object.freeze({ ok: false, reason, needsUsageCheck: false });
}

function moneyIn(amount: number, currency: SupportedCurrency): Money {
  const result = createMoney(amount, currency);
  if (!result.ok) throw new RangeError(`Invalid discount money: ${result.reason}`);
  return result.money;
}

function checkLine(line: DiscountPricedLine): Money {
  if (
    typeof line.productId !== "string" ||
    line.productId.length === 0 ||
    !Array.isArray(line.categoryIds) ||
    line.categoryIds.some((id) => typeof id !== "string" || id.length === 0)
  ) {
    throw new RangeError("Discount lines need product and category ids from the catalog");
  }
  if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > MAX_QUANTITY) {
    throw new RangeError(
      "Discount line quantities must be positive integers within the money quantity limit",
    );
  }
  const unit = moneyIn(line.unitAmount, line.currency);
  if (unit.amount < 0) throw new RangeError("A discount line price must not be negative");
  if (
    line.compareAtAmount !== undefined &&
    line.compareAtAmount !== null &&
    moneyIn(line.compareAtAmount, line.currency).amount < 0
  ) {
    throw new RangeError("A compare-at amount must not be negative");
  }
  return unit;
}

function shippingCharge(shipping: DiscountShippingFacts): Money | null {
  switch (shipping.mode) {
    case "digital_only":
    case "no_method":
    case "shipping_method_required":
      return null;
    case "method": {
      if (!SHIPPING_PAYERS.includes(shipping.payer)) throw new RangeError("Unknown shipping payer");
      const price = moneyIn(shipping.price.amount, shipping.price.currency);
      if (price.amount < 0 || (shipping.payer === "recipient_on_delivery" && price.amount !== 0)) {
        throw new RangeError(
          "Shipping facts must contain the gross shop charge, never a carrier estimate",
        );
      }
      return price;
    }
    default:
      throw new RangeError("Unknown discount shipping facts");
  }
}

function matches(line: DiscountPricedLine, candidate: DiscountCandidate): boolean {
  if (
    !candidate.allowSaleItems &&
    line.compareAtAmount != null &&
    line.compareAtAmount > line.unitAmount
  )
    return false;
  const { scope } = candidate;
  switch (scope.type) {
    case "order":
      return true;
    case "categories":
      return line.categoryIds.some((id) => scope.ids.includes(id));
    case "products":
      return scope.ids.includes(line.productId);
    case "variants":
      return scope.ids.includes(line.variantId);
  }
}

function decision(
  currency: SupportedCurrency,
  status: DiscountDecision["status"],
  merchandise: Money,
  shipping: Money,
  allocations: readonly DiscountAllocation[] = Object.freeze([]),
): DiscountDecision {
  const savings = addMoney(merchandise, shipping);
  if (!savings.ok) throw new RangeError(`Unexpected discount sum: ${savings.reason}`);
  const negative = negateMoney(savings.money);
  if (!negative.ok) throw new RangeError(`Unexpected discount sign: ${negative.reason}`);
  return Object.freeze({
    ok: true,
    status,
    merchandiseDiscount: merchandise,
    shippingDiscount: shipping,
    discountAmount: savings.money,
    allocations,
    adjustment:
      savings.money.amount === 0
        ? null
        : Object.freeze({
            kind: "discount",
            amount: moneyIn(negative.money.amount, currency),
            includedInPrice: false,
          }),
    needsUsageCheck: savings.money.amount > 0,
  });
}

/**
 * Validates every gross component before capping, so a large discount cannot hide overflow or corrupt excluded lines.
 * Percentage rounding happens once on the eligible base. Free shipping uses all merchandise for its minimum and ignores
 * merchandise targeting/sale flags; the feature's writer enforces whole-order shipping definitions. No usage I/O happens
 * here: only a positive benefit asks the host to check and consume a use. Final payable range belongs to computeOrderTotals.
 */
export function evaluateDiscount(input: DiscountEvaluationInput): DiscountEvaluationResult {
  const { currency, lines, shipping } = input;
  if (!isSupportedCurrency(currency)) throw new RangeError("Unsupported discount currency");
  const zero = moneyIn(0, currency);
  const units = lines.map(checkLine);
  const charge = shippingCharge(shipping);
  if (
    units.some((unit) => unit.currency !== currency) ||
    (charge !== null && charge.currency !== currency)
  ) {
    return refuse("currency_mismatch");
  }
  const bases: DiscountAllocationBase[] = [];
  let subtotal = zero;
  for (const [index, unit] of units.entries()) {
    const line = lines[index];
    if (line === undefined) throw new RangeError("Missing discount line");
    const total = multiplyByQuantity(unit, line.quantity);
    if (!total.ok) return refuse("line_total_out_of_range");
    bases.push({ variantId: line.variantId, grossAmount: total.money.amount });
    const next = addMoney(subtotal, total.money);
    if (!next.ok) return refuse("subtotal_out_of_range");
    subtotal = next.money;
  }
  // Validate IDs/duplicates even when a candidate excludes the affected line or is absent.
  allocateDiscount(bases, 0);
  if (input.candidate === undefined) return decision(currency, "identity", zero, zero);
  const validated = validateDiscountCandidate(input.candidate);
  if (!validated.ok) return refuse(validated.reason);
  const candidate = validated.candidate;
  const freeShipping = candidate.benefit.type === "free_shipping";
  const eligible = bases.filter((_, index) => {
    const line = lines[index];
    return line !== undefined && (freeShipping || matches(line, candidate));
  });
  // This subset of the already range-checked subtotal cannot overflow.
  const base = moneyIn(
    eligible.reduce((sum, line) => sum + line.grossAmount, 0),
    currency,
  );
  const minimum = candidate.minimums;
  if (
    (minimum !== undefined && !Object.hasOwn(minimum, currency)) ||
    (candidate.benefit.type === "fixed" && !Object.hasOwn(candidate.benefit.amounts, currency))
  ) {
    return refuse("currency_not_offered");
  }
  if (base.amount < (minimum?.[currency] ?? 0)) return refuse("below_minimum");
  if (freeShipping) {
    if (shipping.mode === "shipping_method_required")
      return decision(currency, "pending_shipping", zero, zero);
    return shipping.mode === "method" &&
      shipping.payer === "shop_charge" &&
      charge !== null &&
      charge.amount > 0
      ? decision(currency, "applied", zero, charge)
      : decision(currency, "no_benefit", zero, zero);
  }
  if (base.amount === 0) return refuse("no_eligible_lines");
  let amount: number;
  switch (candidate.benefit.type) {
    case "percentage": {
      const benefit = percentageOf(base, candidate.benefit.basisPoints);
      if (!benefit.ok) throw new RangeError(`Unexpected percentage failure: ${benefit.reason}`);
      amount = benefit.money.amount;
      break;
    }
    case "fixed": {
      const configured = candidate.benefit.amounts[currency];
      if (configured === undefined) return refuse("currency_not_offered");
      amount = configured;
      break;
    }
    default:
      throw new RangeError("Shipping benefit must be decided before merchandise");
  }
  const discount = moneyIn(Math.min(amount, base.amount), currency);
  if (discount.amount === 0) return refuse("zero_benefit");
  return decision(currency, "applied", discount, zero, allocateDiscount(eligible, discount.amount));
}
