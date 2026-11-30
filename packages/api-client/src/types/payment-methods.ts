import type { AddressInput, CheckoutShipping, OrderAccessBody } from "./orders.js";

// ---------------------------------------------------------------- payment methods

/** Proposed delivery context only; discovery never accepts totals or currency. */
export interface PaymentMethodsBody {
  shipping?: CheckoutShipping | null;
  shippingAddress?: AddressInput | null;
}
export interface PaymentMethods {
  methods: { code: string; kind: "online" | "cod"; labelKey: string }[];
  manualFallback: boolean;
  reasons: {
    code: string | null;
    reason:
      | "zero_total"
      | "no_methods_configured"
      | "provider_unavailable"
      | "currency_not_supported"
      | "public_url_unavailable"
      | "label_unavailable";
  }[];
}
export interface PaymentMethodBody {
  paymentMethod: string;
  expectedPaymentMethod: string | null;
}
export interface GuestPaymentMethodBody extends PaymentMethodBody, OrderAccessBody {}
