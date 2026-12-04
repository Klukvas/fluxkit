import type { Money, OptionValueLabel, OrderStatus } from "./common.js";
import type { OrderPayment } from "./payments.js";
import type { OrderShipment, OrderShipping } from "./shipping.js";

// ------------------------------------------------------------------ orders

export interface Address {
  countryCode: string;
  region?: string;
  city: string;
  postalCode?: string;
  line1: string;
  line2?: string;
  recipientFirstName?: string;
  recipientLastName?: string;
  recipientPhone?: string;
}

/** An address as the shopper types it: validated by the API, so every member is optional here. */
export interface AddressInput {
  countryCode?: string;
  region?: string;
  city?: string;
  postalCode?: string;
  line1?: string;
  line2?: string;
  recipientFirstName?: string;
  recipientLastName?: string;
  recipientPhone?: string;
}

export interface OrderItem {
  sku: string;
  productTitle: string;
  variantTitle: string | null;
  optionValues: OptionValueLabel[];
  imageUrl: string | null;
  unitPrice: Money;
  compareAtAmount: number | null;
  quantity: number;
  lineTotal: Money;
  /** This line's share of the merchandise discount (positive; zero without one); `lineTotal` stays gross. `null` when the allocation is unavailable (an order placed before discount snapshots with a nonzero `discountTotal`). */
  discountAmount: Money | null;
  /** `lineTotal` minus `discountAmount`: informational, never added up again; `null` as `discountAmount`. */
  paidLineTotal: Money | null;
}

/** The kinds of discount an order snapshot records. */
export type OrderDiscountType = "percentage" | "fixed" | "free_shipping";

/**
 * The discount snapshot of an order (discounts plan 9): written at placement, readable after its feature is off or
 * deleted. Amounts are positive savings; `totalAmount` is minus the order's `discountTotal`.
 */
export interface OrderDiscount {
  /** The feature that owned the code. */
  source: string;
  /** The normalized code the shopper used. */
  code: string;
  type: OrderDiscountType;
  merchandiseAmount: Money;
  shippingAmount: Money;
  totalAmount: Money;
}

/**
 * The merchandise and shipping savings of an order (positive; zero without a discount). Both `null` for an order placed
 * before discount snapshots with a nonzero `discountTotal`: the split is unavailable, `discountTotal` still holds the sum.
 */
export interface OrderDiscountTotals {
  merchandiseDiscountTotal: Money | null;
  shippingDiscountTotal: Money | null;
}

export interface OrderAdjustment {
  kind: string;
  code: string;
  label: string;
  amount: Money;
  includedInPrice: boolean;
}

/** All four are null once the contact data was erased (privacy erasure or retention, ADR 0033); otherwise all four are set. */
export interface OrderContact {
  email: string | null;
  phone: string | null;
  firstName: string | null;
  lastName: string | null;
}

export interface OrderHistoryEntry {
  status: OrderStatus;
  at: string;
}

/**
 * One display rule (discounts plan 11): gross lines + gross shipping + `discountTotal` (signed) = `total`. `discounts`,
 * the totals of `OrderDiscountTotals` and the per-line and shipping discount members are informational detail.
 */
export interface Order extends OrderDiscountTotals {
  /** Stored intent; absent on servers before checkout payment choice, null for legacy/manual orders. */
  paymentMethod?: string | null;
  number: string;
  status: OrderStatus;
  placedAt: string;
  expiresAt: string;
  currency: string;
  items: OrderItem[];
  subtotal: Money;
  shippingTotal: Money;
  discountTotal: Money;
  taxTotal: Money;
  total: Money;
  adjustments: OrderAdjustment[];
  /** Zero or one entry: empty without a discount and for an order placed before discount snapshots. */
  discounts: OrderDiscount[];
  contact: OrderContact;
  /** `null` when the order has nothing to ship (or ships to a store pickup). A pickup point order holds the point's address. */
  shippingAddress: Address | null;
  billingAddress: Address | null;
  /** The shipping method chosen at checkout (immutable snapshot); `null` for an order placed without one. */
  shipping: OrderShipping | null;
  /** The carrier waybills of the order that have a number, oldest first; empty until the shop created one. */
  shipments: OrderShipment[];
  history: OrderHistoryEntry[];
  /** Online payment of the order (ADR 0032): whether a new attempt is possible and the newest attempt. */
  payment: OrderPayment;
}

export interface OrderSummary extends OrderDiscountTotals {
  paymentMethod?: string | null;
  number: string;
  status: OrderStatus;
  placedAt: string;
  expiresAt: string;
  total: Money;
  itemCount: number;
  /** Signed (zero or negative), as the order's. */
  discountTotal: Money;
  /** Zero or one entry, as the order's. */
  discounts: OrderDiscount[];
}

export interface OrderList {
  items: OrderSummary[];
  total: number;
  limit: number;
  offset: number;
}

export interface CheckoutBody {
  paymentMethod?: string;
  /** Required for a guest; a signed-in customer's account email by default. */
  email?: string;
  phone: string;
  firstName: string;
  lastName: string;
  /** Required when the cart `requiresShipping`. */
  shippingAddress?: AddressInput | null;
  /** Opt in to remembering the delivery place for a signed-in customer. */
  saveAddress?: boolean;
  billingAddress?: AddressInput | null;
  locale?: string;
  /**
   * The shipping method (docs/api/shipping.md): required when the cart ships goods and the shop has an active method,
   * refused (`shipping_not_applicable`) for a cart that ships nothing. `null` or missing means not sent.
   */
  shipping?: CheckoutShipping | null;
  /**
   * The total the shopper saw: the cart subtotal, or with a shipping method the option's `total`. The server answers
   * `cart_changed` or `shipping_changed` when it differs.
   */
  expectedTotal: Money;
  /**
   * The cart's `discount.code` the shopper saw: send it exactly when the cart shows a `discount` (with
   * `expectedDiscountTotal`); a missing or other code answers `cart_changed`, an unusable one `discount_unavailable`.
   */
  discountCode?: string;
  /**
   * With `discountCode` only: the signed (zero or negative) discount total the shopper saw, the chosen option's
   * `discountTotal`, or the cart's `discountTotal` when there are no options.
   */
  expectedDiscountTotal?: Money;
}

export interface CheckoutShipping {
  /** The `methodCode` of a shipping option. */
  methodCode: string;
  /** Required for a `pickup_point` method, refused for the others: a `ref` of the pickup point lookup. */
  pickupPointRef?: string;
}

export interface CheckoutResult {
  order: Order;
  /** Guest orders only: shown once on the first answer and returned unchanged on a replay. */
  accessToken?: string;
}

/** Lookup and cancel of a guest order. The token goes in the POST body only, never in a URL (ADR 0026). */
export interface OrderAccessBody {
  number: string;
  accessToken: string;
}
