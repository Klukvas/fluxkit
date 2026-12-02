import type { OrderStatus, PaymentMethods } from "@fluxkit/api-client";

/**
 * What the storefront derives for cash on delivery (ADR 0063, step 6). Pure: message keys only, no text.
 *
 * COD is paid to the carrier when the parcel is handed over, so a COD order never offers an online payment, and its
 * `expiresAt` is a dispatch deadline the shop works to, not a payment deadline the shopper must meet: it is never shown.
 */

export const COD_METHOD_CODE = "cod";

export function isCodOrder(order: { paymentMethod?: string | null | undefined }): boolean {
  return order.paymentMethod === COD_METHOD_CODE;
}

type CodReason = PaymentMethods["reasons"][number]["reason"];

/**
 * The short hint shown in checkout when the shop offers COD but not for this order. Only reasons the shopper can act on
 * (pick another delivery method, change the cart) get one; the others (`no_shipping_method`, `currency_not_supported`,
 * `zero_total`, a reason this code does not know yet) are shop configuration or are covered elsewhere, so they stay silent
 * rather than showing a code.
 */
const COD_HINT_KEYS: Partial<Record<CodReason, string>> = {
  shipping_not_cod: "payment.cod.unavailable.delivery",
  cod_profile_missing: "payment.cod.unavailable.delivery",
  carrier_no_cod: "payment.cod.unavailable.delivery",
  store_pickup: "payment.cod.unavailable.delivery",
  backorder_lines: "payment.cod.unavailable.backorder",
  cod_amount_limit: "payment.cod.unavailable.amountLimit",
};

export function codIneligibleHintKey(answer: PaymentMethods | null): string | null {
  const entry = answer?.reasons.find((reason) => reason.code === COD_METHOD_CODE);
  return entry === undefined ? null : (COD_HINT_KEYS[entry.reason] ?? null);
}

/**
 * The text of a `409 rule_violation` a COD placement can answer besides `payment_method_unavailable`, or `null` for any other
 * rule. It is the same text as the discovery hint of that reason, so the checkout shows it once (the hint steps aside).
 */
export function codPlacementMessageKey(rule: string): string | null {
  return rule === "cod_amount_limit" || rule === "backorder_lines" || rule === "cod_profile_missing"
    ? (COD_HINT_KEYS[rule] ?? null)
    : null;
}

/** Status labels of a COD order that differ from the online wording ("Awaiting payment" would suggest paying now). */
const COD_STATUS_KEYS: Partial<Record<OrderStatus, string>> = {
  awaiting_payment: "order.status.cod.awaiting_payment",
  fulfilled_unpaid: "order.status.cod.fulfilled_unpaid",
  fulfilled: "order.status.cod.fulfilled",
  expired: "order.status.cod.expired",
};

export function codOrderStatusKey(status: OrderStatus): string | null {
  return COD_STATUS_KEYS[status] ?? null;
}

export interface CodOrderNotice {
  /** Takes `{total}`. */
  messageKey: string;
  /** The carrier's money-transfer fee note, only while the payment is still due. */
  feeNote: boolean;
}

/** The delivery-payment block of a COD order page, by status; `null` for a status the storefront does not know. */
export function codOrderNotice(status: OrderStatus): CodOrderNotice | null {
  switch (status) {
    case "awaiting_payment":
      return { messageKey: "order.cod.awaiting", feeNote: true };
    case "fulfilled_unpaid":
      return { messageKey: "order.cod.shipped", feeNote: true };
    case "fulfilled":
      return { messageKey: "order.cod.paid", feeNote: false };
    case "cancelled":
    case "expired":
      return { messageKey: "order.cod.closed", feeNote: false };
    default:
      return null;
  }
}
