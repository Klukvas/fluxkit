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

export interface Order {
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

export interface OrderSummary {
  paymentMethod?: string | null;
  number: string;
  status: OrderStatus;
  placedAt: string;
  expiresAt: string;
  total: Money;
  itemCount: number;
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
