import type { OrderStatus } from "./common.js";

// ---------------------------------------------------------------- payments

/**
 * A payment attempt as the shopper sees it: `waiting` (the provider's page is open), `processing` (the order updates by
 * itself), `paid`, `failed` (see the category), `expired` (the invoice ended or a newer attempt replaced it). Never a
 * provider status or text.
 */
export type ShopperPaymentStatus = "waiting" | "processing" | "paid" | "failed" | "expired";

/** Only for `failed` and `expired`; `not_accepted`: the money was taken but the order could not take it (refunded). */
export type ShopperPaymentFailureCategory = "declined" | "expired" | "technical" | "not_accepted";

export interface OrderPayment {
  /** New payment admissions are unavailable; persisted details remain readable. */
  unavailableReason?: "payment_not_available";
  /** Whether `createOrderPayment` / `createAccountOrderPayment` would start a new attempt now. */
  canPay: boolean;
  /** Enabled providers that take the order currency; empty when online payment is off. */
  providers: string[];
  latest: {
    paymentId: string;
    status: ShopperPaymentStatus;
    failureCategory: ShopperPaymentFailureCategory | null;
    expiresAt: string;
    /** The provider's page while `waiting` ("continue payment"); null otherwise. */
    redirectUrl: string | null;
  } | null;
}

/** `createOrderPayment` (guest): the order as for the lookup; never an amount (the server uses the order total). */
export interface CreateOrderPaymentBody {
  number: string;
  accessToken: string;
  /** Optional while one provider is enabled. */
  provider?: string;
  /** The locale of the return page; the order's when missing. */
  locale?: string;
}

/** `createAccountOrderPayment` (customer): the order comes from the path and the session. */
export interface CreateAccountOrderPaymentBody {
  provider?: string;
  locale?: string;
}

/** `getOrderPaymentStatus` (guest): which attempt to show, under the lookup's ownership check. */
export interface OrderPaymentStatusBody {
  number: string;
  accessToken: string;
  paymentId: string;
}

/** `getOrderPaymentHandoff` (guest): same ownership as status (ADR 0059). */
export type OrderPaymentHandoffBody = OrderPaymentStatusBody;

export interface CreatedPayment {
  paymentId: string;
  status: ShopperPaymentStatus;
  /** Navigate here (`window.location.assign`); null when the attempt is not waiting for the shopper. */
  redirectUrl: string | null;
  expiresAt: string;
}

export interface PaymentState {
  /** New payment admissions are unavailable; persisted status remains readable. */
  unavailableReason?: "payment_not_available";
  paymentId: string;
  status: ShopperPaymentStatus;
  failureCategory: ShopperPaymentFailureCategory | null;
  expiresAt: string;
  orderStatus: OrderStatus;
  /** Whether a new attempt would be accepted now. */
  canRetry: boolean;
}

/** Form-handoff fields for an auto-POST to the provider (ADR 0059). */
export interface PaymentHandoff {
  actionUrl: string;
  fields: Record<string, string>;
}
