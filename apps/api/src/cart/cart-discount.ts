import type { DiscountUsageLimits } from "@fluxkit/api-kit";
import {
  computeOrderTotals,
  createMoney,
  DISCOUNT_CODE_PATTERN,
  isShippingMethodOffered,
  isValidCode,
  subtractMoney,
  type DiscountCandidate,
  type DiscountDecision,
  type DiscountPricedLine,
  type DiscountShippingFacts,
  type FreeShippingMethod,
  type Money,
  type SupportedCurrency,
} from "@fluxkit/core";
import { z } from "zod";
import type { DiscountSelectionRef } from "../pricing/discount-evaluator.js";

/*
 * The cart side of a discount selection (discounts plan 6.3 and 9, "Cart"): the stored `cart.discount_selection`, the
 * state one pricing pass decided, and the additive response fields. Pure: no I/O, no money arithmetic beyond core's.
 */

/** `cart.discount_selection` as stored: `{v: 1, source, code}` (a CHECK of migration 0028 enforces the same). */
const storedSelectionSchema = z.strictObject({
  v: z.literal(1),
  source: z.string().refine(isValidCode),
  code: z.string().regex(DISCOUNT_CODE_PATTERN),
});

export type StoredDiscountSelection = z.output<typeof storedSelectionSchema>;

/** The selection of a cart row, or `null`. A stored value the CHECK would refuse is corrupt data: loud. */
export function readDiscountSelection(stored: unknown): DiscountSelectionRef | null {
  if (stored === null || stored === undefined) {
    return null;
  }
  const parsed = storedSelectionSchema.parse(stored);
  return { source: parsed.source, code: parsed.code };
}

export function toStoredSelection(selection: DiscountSelectionRef): StoredDiscountSelection {
  return { v: 1, source: selection.source, code: selection.code };
}

export function sameSelection(
  left: DiscountSelectionRef | null,
  right: DiscountSelectionRef | null,
): boolean {
  if (left === null || right === null) {
    return left === right;
  }
  return left.source === right.source && left.code === right.code;
}

/** What a pricing pass needs to price the selection of the cart it reads. */
export interface CartDiscountRequest {
  readonly selection: DiscountSelectionRef | null;
  /** The signed-in owner of the cart, `null` for a guest (owner answer 4A, per-customer limits). */
  readonly customerId: string | null;
}

export const NO_DISCOUNT_REQUEST: CartDiscountRequest = Object.freeze({
  selection: null,
  customerId: null,
});

/**
 * What one pricing pass decided about the selection:
 * - `none`: no selection, or one whose source has no adjuster (the feature is off): ignored, no metadata shown;
 * - `invalid`: the selection is shown with zero savings (unknown, expired, not eligible, limit reached, empty cart);
 * - `evaluated`: core's decision, with everything a shipping option needs to decide its own waiver.
 */
export type CartDiscountState =
  | { readonly kind: "none" }
  | { readonly kind: "invalid"; readonly selection: DiscountSelectionRef }
  | {
      readonly kind: "evaluated";
      readonly selection: DiscountSelectionRef;
      readonly customerId: string | null;
      readonly candidate: DiscountCandidate;
      readonly limits: DiscountUsageLimits;
      readonly currency: SupportedCurrency;
      readonly lines: readonly DiscountPricedLine[];
      readonly decision: DiscountDecision;
      /** The use limits were counted and passed (a positive cart-level benefit). */
      readonly usageChecked: boolean;
    };

export const NO_CART_DISCOUNT: CartDiscountState = Object.freeze({ kind: "none" });

export type CartDiscountStatus = "applied" | "pending_shipping" | "no_benefit" | "invalid";

function statusOf(state: Exclude<CartDiscountState, { kind: "none" }>): CartDiscountStatus {
  if (state.kind === "invalid") {
    return "invalid";
  }
  const status = state.decision.status;
  if (status === "identity") {
    throw new Error("A cart discount decision with a candidate cannot be the identity");
  }
  return status;
}

function zero(currency: string): Money {
  const money = createMoney(0, currency);
  if (!money.ok) {
    throw new RangeError(`Not a currency: ${currency}`);
  }
  return money.money;
}

/**
 * The cart's shipping facts for a discount (plan 5.2): a cart with no available physical line is digital only; a
 * physical cart needs a method when the shop offers one (the checkout's switch, `offeredMethods`), else it has none.
 * The cart has no selected method, so it is never `method`: a free-shipping code is `pending_shipping` there.
 */
export function cartShippingFacts(
  requiresShipping: boolean,
  methods: readonly FreeShippingMethod[],
  shopCurrency: SupportedCurrency,
): DiscountShippingFacts {
  if (!requiresShipping) {
    return { mode: "digital_only" };
  }
  const offered = methods.some((method) =>
    isShippingMethodOffered({
      method: { kind: method.kind, isActive: method.isActive, currency: method.currency },
      providerEnabled: method.providerEnabled,
      shopCurrency,
    }),
  );
  return offered ? { mode: "shipping_method_required" } : { mode: "no_method" };
}

/** The cart-level additive fields: `discount` and the signed `discountTotal` (zero or negative). */
export function cartDiscountFields(
  state: CartDiscountState,
  currency: string,
): {
  discount: { source: string; code: string; status: CartDiscountStatus } | null;
  discountTotal: Money;
} {
  if (state.kind === "none") {
    return { discount: null, discountTotal: zero(currency) };
  }
  const discount = {
    source: state.selection.source,
    code: state.selection.code,
    status: statusOf(state),
  };
  return {
    discount,
    discountTotal:
      state.kind === "evaluated" && state.decision.adjustment !== null
        ? state.decision.adjustment.amount
        : zero(currency),
  };
}

/**
 * The cart `total` with the selection: core `computeOrderTotals` over the available lines and the single negative
 * discount adjustment (merchandise only: the cart has no selected shipping, plan 9). Without a positive benefit the
 * total stays the subtotal, exactly as before discounts.
 */
export function cartTotal(
  state: CartDiscountState,
  subtotal: Money,
  lineTotals: readonly Money[],
): Money {
  if (state.kind !== "evaluated" || state.decision.adjustment === null) {
    return subtotal;
  }
  const totals = computeOrderTotals(
    lineTotals.map((lineTotal) => ({ lineTotal })),
    [state.decision.adjustment],
  );
  if (!totals.ok) {
    throw new RangeError(`A discounted cart total was refused: ${totals.reason}`);
  }
  return totals.totals.total;
}

/**
 * The per-line additive fields: the line's share of the merchandise discount and what the shopper pays for the line.
 * `null` on an unavailable (unpriceable) line. The line itself stays gross (`lineTotal`).
 */
export function lineDiscountFields(
  state: CartDiscountState,
  variantId: string,
  lineTotal: Money | null,
): { discountAmount: Money | null; paidLineTotal: Money | null } {
  if (lineTotal === null) {
    return { discountAmount: null, paidLineTotal: null };
  }
  const allocated =
    state.kind === "evaluated"
      ? (state.decision.allocations.find((entry) => entry.variantId === variantId)
          ?.discountAmount ?? 0)
      : 0;
  const discountAmount = createMoney(allocated, lineTotal.currency);
  if (!discountAmount.ok) {
    throw new RangeError(`A line allocation is not valid money: ${discountAmount.reason}`);
  }
  const paid = subtractMoney(lineTotal, discountAmount.money);
  if (!paid.ok || paid.money.amount < 0) {
    throw new RangeError("A line allocation exceeds its gross line total");
  }
  return { discountAmount: discountAmount.money, paidLineTotal: paid.money };
}
