import type { Availability, Money, OptionValueLabel } from "./common.js";

// -------------------------------------------------------------------- cart

export type CartLineNotice =
  | { code: "price_changed"; previousAmount: Money }
  | { code: "unavailable" }
  | { code: "line_total_out_of_range" }
  | { code: "out_of_stock" };

export interface CartLineImage {
  url: string;
  alt: string | null;
}

export interface CartLine {
  variantId: string;
  productSlug: string;
  sku: string;
  title: string;
  variantTitle: string | null;
  optionValues: OptionValueLabel[];
  image: CartLineImage | null;
  quantity: number;
  /** `null` on an unavailable line. */
  unitPrice: Money | null;
  compareAtAmount: number | null;
  /** `null` on an unavailable line. */
  lineTotal: Money | null;
  availability: Availability;
  /** The checkout, run now, would refuse this quantity (`insufficient_stock`); false for untracked, backorder and unavailable lines. A hint: nothing is reserved. */
  insufficientStock: boolean;
  /** The units that can be bought now, only when `insufficientStock` and at most `LOW_STOCK_THRESHOLD`; otherwise null (no count above it). */
  maxQuantity: number | null;
  notices: CartLineNotice[];
  /** This line's share of the merchandise discount (zero without one); `null` on an unavailable line. */
  discountAmount: Money | null;
  /** `lineTotal` minus `discountAmount`, informational (already inside the cart `total`); `null` on an unavailable line. */
  paidLineTotal: Money | null;
  /** The variant's own order limit (ADR 0072), `null` without one; the line is over it when `quantity` is greater (the checkout refuses it). */
  maxOrderQuantity: number | null;
}

export interface CartNotice {
  /** From the merge at sign-in; `discount_selection_changed`: the account's code was kept over the guest cart's. */
  code: "quantity_capped" | "lines_dropped" | "discount_selection_changed";
}

/** The status of the cart's discount code (`docs/api/cart.md`, "Discount selection"). */
export type CartDiscountStatus = "applied" | "pending_shipping" | "no_benefit" | "invalid";

export interface CartDiscount {
  /** The feature that owns the code. */
  source: string;
  /** Normalized (ASCII upper case). */
  code: string;
  status: CartDiscountStatus;
}

export interface Cart {
  lines: CartLine[];
  subtotal: Money;
  total: Money;
  itemCount: number;
  /** False while a line is unavailable or out of range; checkout is refused then. */
  purchasable: boolean;
  /** True when any line ships physical goods: the checkout then needs a shipping address. */
  requiresShipping: boolean;
  /** Server-computed progress to the lowest offered free-over threshold, or null when not applicable. */
  freeShipping: { threshold: Money; remaining: Money } | null;
  notices: CartNotice[];
  /** The one selected discount code; null without one and while its feature is off. */
  discount: CartDiscount | null;
  /** Sum of the cart's discounts, zero or negative (the merchandise discount); `total` = `subtotal` + this. */
  discountTotal: Money;
}

export interface AddCartItemBody {
  variantId: string;
  quantity: number;
}

export interface SetCartItemQuantityBody {
  quantity: number;
}
