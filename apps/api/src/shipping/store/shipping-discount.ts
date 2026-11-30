import {
  computeOrderTotals,
  createMoney,
  evaluateDiscount,
  quoteShippingCharge,
  quoteShippingMethod,
  type DiscountDecision,
  type DiscountShippingFacts,
  type Money,
  type OrderTotals,
  type ShippingQuote,
  type ShippingQuoteInput,
  type TotalsAdjustment,
} from "@fluxkit/core";
import type { CartDiscountState } from "../../cart/cart-discount.js";
import type { DbExecutor } from "../../common/transaction.js";
import type { DiscountEvaluator } from "../../pricing/discount-evaluator.js";

/*
 * The cart's discount on shipping (discounts plan 5.2), shared by every reader that prices a method for a cart with a
 * code: the options endpoint, the checkout's `shipping_changed` option and the payment method discovery. One place, so
 * the three never disagree with each other or with the placement.
 */

/**
 * What the cart's code does with one method: `applied` (savings in `total`), `no_benefit` (valid, nothing to save with
 * this method) or `invalid` (not usable with it: the use limit is spent for this positive benefit, or the code is invalid
 * for the cart; the option then shows the gross payable total and a zero `discountTotal`).
 */
export type ShippingOptionDiscountStatus = "applied" | "no_benefit" | "invalid";

/** What the cart's discount does with one method: the waived part of its price and every discount of the order, signed. */
export interface ShippingOptionDiscount {
  readonly shippingDiscount: Money;
  readonly discountTotal: Money;
  readonly status: ShippingOptionDiscountStatus;
}

export type EvaluatedDiscount = Extract<CartDiscountState, { kind: "evaluated" }>;

/** Whether the definition still has a use for a waiver; asked at most once per request (`waiverCheck`). */
export type WaiverAllowed = () => Promise<boolean>;

export function zeroOf(currency: string): Money {
  const money = createMoney(0, currency);
  if (!money.ok) {
    throw new RangeError(`Not a currency: ${currency}`);
  }
  return money.money;
}

/** A code that is invalid for the whole cart: no savings on any method, the status says why the total is gross. */
function invalidDiscountOf(quote: ShippingQuote): ShippingOptionDiscount | null {
  if (!quote.available) {
    return null;
  }
  const zero = zeroOf(quote.price.currency);
  return { shippingDiscount: zero, discountTotal: zero, status: "invalid" };
}

/**
 * The cart's evaluated discount decided with one shipping's facts (core `evaluateDiscount`: a method's payer and price,
 * `no_method` or `digital_only`). A waiver needing a use the definition no longer has (`waiverAllowed` false) gives no
 * discount at all (`adjustment` null, `waiverDenied`): the placement refuses such a code with `discount_unavailable`.
 */
export async function discountForShipping(
  discount: EvaluatedDiscount,
  shipping: DiscountShippingFacts,
  waiverAllowed: WaiverAllowed,
): Promise<{
  readonly decision: DiscountDecision;
  readonly adjustment: TotalsAdjustment | null;
  readonly waiverDenied: boolean;
}> {
  const decided = evaluateDiscount({
    lines: discount.lines,
    currency: discount.currency,
    candidate: discount.candidate,
    shipping,
  });
  if (!decided.ok) {
    // The same lines and candidate passed for the cart; only the shipping facts differ, which no refusal depends on.
    throw new Error(
      `A discount valid for the cart was refused for a shipping method: ${decided.reason}`,
    );
  }
  const waiverDenied =
    decided.shippingDiscount.amount > 0 && !discount.usageChecked && !(await waiverAllowed());
  return { decision: decided, adjustment: waiverDenied ? null : decided.adjustment, waiverDenied };
}

/**
 * One method quoted with the cart's evaluated discount (discounts plan 5.2): the gross charge from core
 * `quoteShippingCharge` (thresholds and tiers on the gross subtotal), the benefit from `discountForShipping` with this
 * method's payer and price, and the payable total from core `computeOrderTotals` over the gross subtotal, the gross
 * shipping and the ONE negative discount adjustment, so nothing is subtracted twice and the range is checked once, after
 * the discount. A denied waiver makes the option `invalid` with the gross payable total.
 */
export async function quoteWithDiscount(
  input: ShippingQuoteInput,
  discount: EvaluatedDiscount,
  waiverAllowed: WaiverAllowed,
): Promise<{ readonly quote: ShippingQuote; readonly discount: ShippingOptionDiscount | null }> {
  const charge = quoteShippingCharge(input);
  if (!charge.available) {
    return { quote: charge, discount: null };
  }
  const { decision, adjustment, waiverDenied } = await discountForShipping(
    discount,
    { mode: "method", payer: charge.payer, price: charge.price },
    waiverAllowed,
  );
  const totals = payableTotals(input.subtotal, charge.price, adjustment);
  if (totals === undefined) {
    return { quote: { available: false, reason: "total_out_of_range" }, discount: null };
  }
  return {
    quote: { available: true, price: charge.price, payer: charge.payer, total: totals.total },
    discount: {
      shippingDiscount:
        adjustment === null ? zeroOf(charge.price.currency) : decision.shippingDiscount,
      discountTotal: totals.discountTotal,
      status: waiverDenied ? "invalid" : decision.status === "applied" ? "applied" : "no_benefit",
    },
  };
}

/**
 * A method quoted for the cart as the options endpoint lists it: without a selection the code-free quote, exactly as
 * before discounts; an invalid selection marks it `invalid`; an evaluated one is `quoteWithDiscount`.
 */
export async function quoteForCart(
  input: ShippingQuoteInput,
  discount: CartDiscountState,
  waiverAllowed: WaiverAllowed,
): Promise<{ readonly quote: ShippingQuote; readonly discount: ShippingOptionDiscount | null }> {
  if (discount.kind === "evaluated") {
    return quoteWithDiscount(input, discount, waiverAllowed);
  }
  const quote = quoteShippingMethod(input);
  return { quote, discount: discount.kind === "invalid" ? invalidDiscountOf(quote) : null };
}

/**
 * Whether the definition still has a use for a waiver (plan 5.2: the cap is checked only for a positive benefit, so a
 * free-shipping code that is `pending_shipping` in the cart is counted here, once per request, when a method would
 * waive a positive charge). Plain counts, no lock (a preview); the checkout decides under its locks.
 */
export function waiverCheck(
  evaluator: DiscountEvaluator,
  db: DbExecutor,
  discount: CartDiscountState,
): WaiverAllowed {
  let answer: Promise<boolean> | undefined;
  return () => {
    if (discount.kind !== "evaluated") {
      return Promise.resolve(false);
    }
    answer ??= evaluator.usageAllows(db, {
      candidate: discount.candidate,
      limits: discount.limits,
      customerId: discount.customerId,
    });
    return answer;
  };
}

/**
 * Core `computeOrderTotals` over the gross subtotal, the gross shipping charge and the ONE negative discount adjustment
 * (or none): the range is checked once, after the discount. `undefined`: the payable total is out of range.
 */
function payableTotals(
  subtotal: Money,
  shipping: Money,
  adjustment: TotalsAdjustment | null,
): OrderTotals | undefined {
  const totals = computeOrderTotals(
    [{ lineTotal: subtotal }],
    [
      { kind: "shipping", amount: shipping, includedInPrice: false },
      ...(adjustment === null ? [] : [adjustment]),
    ],
  );
  if (totals.ok) {
    return totals.totals;
  }
  if (totals.reason === "total_out_of_range") {
    return undefined;
  }
  throw new RangeError(`Unexpected order totals refusal for a shipping option: ${totals.reason}`);
}
