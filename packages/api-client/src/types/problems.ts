import type { Cart } from "./cart.js";
import type { ShopperPaymentStatus } from "./payments.js";
import type { ShippingChanged } from "./shipping.js";

// ---------------------------------------------------------------- problems

export interface FieldError {
  /** Dotted path of the field, for example `email` or `lines.0`; empty for the whole body. */
  path: string;
  code: string;
  message?: string;
}

export type ProblemCode =
  | "validation_failed"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "in_use"
  | "invalid_transition"
  | "rule_violation"
  | "too_many_requests"
  | "internal_error"
  | "cart_empty"
  | "cart_changed"
  | "checkout_refused"
  | "idempotency_key_reused"
  | "too_many_open_orders"
  | "service_unavailable"
  /** The media file could not be written (disk full, quota, unwritable directory); try again later. */
  | "storage_unavailable"
  /** `MEDIA_STORAGE_DRIVER=none`: uploads are switched off; enter image URLs instead. */
  | "uploads_disabled"
  /** The cart ships goods and the shop has an active shipping method: the checkout must name one. */
  | "shipping_method_required"
  /** The checkout named a shipping method for a cart that ships nothing. */
  | "shipping_not_applicable"
  /** Only the shipping price or the method's availability changed: `shipping` carries the fresh option. */
  | "shipping_changed"
  /** The carrier cannot be reached and nothing usable is cached; only that method or lookup fails (`Retry-After`). */
  | "shipping_provider_unavailable"
  /** The payment provider refused or did not answer (`Retry-After`); the store create routes add `payment`. */
  | "payment_provider_unavailable"
  /** The search engine is down or the first index is still built (`Retry-After`): fall back to the catalog list. */
  | "search_unavailable"
  /** The discount code cannot be used for this cart (one generic answer; the code and the reason are never named). */
  | "discount_unavailable"
  | "saved_address_duplicate"
  | "saved_address_limit"
  | "shipping_provider_not_offered";

export type CodProfileRule = "cod_profile_missing" | "cod_profile_unavailable";

/** The `application/problem+json` body of every error answer. */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  code: ProblemCode;
  detail: string;
  errors?: FieldError[];
  field?: string;
  constraint?: string;
  /** The already saved entry on saved_address_duplicate. */
  existingId?: string;
  /** Includes CodProfileRule for COD placement or shipment profile refusals. */
  rule?: string;
  /** The cart's `rule_violation` `quantity_limit`: the variant's own order limit, else 999 (ADR 0072). */
  limit?: number;
  /** The fresh cart of a `cart_changed` answer, and of the checkout's `discount_unavailable`. */
  cart?: Cart;
  /** The chosen method's fresh option of a `shipping_changed` answer. */
  shipping?: ShippingChanged;
  /** A carrier failure of an admin shipment route: the provider's typed reason. */
  reason?: "unavailable" | "rejected" | "invalid_credentials" | "not_supported";
  /** A carrier failure of an admin shipment route: raw carrier codes, never message text. */
  providerCodes?: string[];
  /**
   * `payment_provider_unavailable` of the store create routes: the attempt and whether a new one is accepted. With
   * `canRetry` false the provider's answer was lost: wait (`Retry-After`) and read the status, never start another.
   */
  payment?: { paymentId: string; status: ShopperPaymentStatus; canRetry: boolean };
}
