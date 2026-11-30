import type { Money } from "./common.js";

// ---------------------------------------------------------------- shipping

export type ShippingMethodKind = "address" | "pickup_point" | "store_pickup";
export type ShippingPayer = "shop_charge" | "recipient_on_delivery";

/** The normalized status of a carrier waybill (ADR 0029 decision 7); the carrier's own code is kept beside it. */
export type ShipmentStatus =
  | "pending"
  | "unknown"
  | "created"
  | "in_transit"
  | "arrived"
  | "delivered"
  | "returning"
  | "returned"
  | "cancelled"
  | "failed";

/** A carrier waybill of the shopper's order: only one that has a number, with its normalized status. */
export interface OrderShipment {
  providerCode: string;
  trackingNumber: string;
  status: ShipmentStatus;
  createdAt: string;
  updatedAt: string;
  deliveredAt: string | null;
  cancelledAt: string | null;
}
export type PickupPointKind = "branch" | "locker";
export type ShippingUnavailableReason =
  | "inactive"
  | "currency_not_offered"
  | "country_required"
  | "country_not_served"
  | "provider_not_enabled"
  | "pricing_invalid"
  | "total_out_of_range";

/** One method for the current cart, priced by the server (`GET /store/shipping/options`). */
export interface ShippingOption {
  methodCode: string;
  kind: ShippingMethodKind;
  title: string;
  /** For `store_pickup` the pickup instructions. */
  description: string | null;
  providerCode: string | null;
  countryCodes: string[];
  available: boolean;
  /** Only when `available` is false. */
  reason?: ShippingUnavailableReason;
  price: Money | null;
  payer: ShippingPayer | null;
  /** The final payable total with this method (subtotal + price + discountTotal): send it as the checkout's `expectedTotal`. */
  total: Money | null;
  /** The carrier's own price: informational, never charged. */
  estimate: Money | null;
  /** The part of `price` the cart's code waives (free shipping on a positive shop charge); zero otherwise. */
  discountAmount: Money | null;
  /** `price` minus `discountAmount`: informational, already inside `total`. */
  payablePrice: Money | null;
  /** Every discount of the order with this method, signed (zero or negative). */
  discountTotal: Money | null;
  /**
   * What the cart's code does with this method; `null` without a code and when not available. `invalid`: not usable
   * with this method (`total` is the gross payable total; the checkout refuses the code until it is removed).
   */
  discountStatus: ShippingOptionDiscountStatus | null;
}

export type ShippingOptionDiscountStatus = "applied" | "no_benefit" | "invalid";

export interface ShippingOptions {
  subtotal: Money;
  options: ShippingOption[];
}

/** The `shipping` member of `shipping_changed`: the fresh option, or the method is not offered at all any more. */
export type ShippingChanged =
  | ShippingOption
  | { methodCode: string; available: false; reason: "inactive" | "currency_not_offered" };

export interface ShippingCity {
  ref: string;
  name: string;
  region: string | null;
}

export interface ShippingPickupPoint {
  /** Send it as the checkout's `shipping.pickupPointRef`. */
  ref: string;
  number: string;
  kind: PickupPointKind;
  cityRef: string;
  cityName: string;
  countryCode: string;
  description: string;
  maxWeightGrams: number | null;
}

export interface ShippingLookupPage<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  /** The carrier could not be reached; the data is cached up to 72 hours past its expiry. */
  stale: boolean;
}

export type ShippingCityPage = ShippingLookupPage<ShippingCity>;
export type ShippingPickupPointPage = ShippingLookupPage<ShippingPickupPoint>;

/** The pickup point of a `pickup_point` order: public carrier data. */
export interface OrderPickupPoint {
  providerRef: string;
  number: string;
  kind: PickupPointKind;
  cityRef: string;
  cityName: string;
  description: string;
}

/** The shipping snapshot of an order, the title in the read's locale. */
export interface OrderShipping {
  methodCode: string;
  kind: ShippingMethodKind;
  providerCode: string | null;
  amount: Money;
  payer: ShippingPayer;
  /** The carrier's informational estimate known at checkout; never charged. */
  estimatedCarrierAmount: Money | null;
  destination: OrderPickupPoint | null;
  title: string;
  /** The discount on the shop's charge (a free-shipping waiver; positive, zero without one); `amount` stays gross. `null` when the allocation is unavailable (an order placed before discount snapshots with a nonzero `discountTotal`). */
  discountAmount: Money | null;
  /** `amount` minus `discountAmount`: informational, never added up again; `null` as `discountAmount`. */
  shippingPayableTotal: Money | null;
}
