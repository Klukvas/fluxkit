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
      | "label_unavailable"
      // Cash on delivery (`code: "cod"`, ADR 0063 §7), in the order core checks them; only while the shop offers COD.
      | "no_shipping_method"
      | "shipping_not_cod"
      | "carrier_no_cod"
      | "store_pickup"
      | "backorder_lines"
      | "cod_amount_limit"
      | "cod_profile_missing";
  }[];
}
export interface PaymentMethodBody {
  paymentMethod: string;
  expectedPaymentMethod: string | null;
}
export interface GuestPaymentMethodBody extends PaymentMethodBody, OrderAccessBody {}
