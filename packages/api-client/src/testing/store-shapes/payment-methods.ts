// Store API shapes of the checkout payment choice: discovery and the method setters. Test-only; `contract.spec.ts` compares them with `docs/api/openapi.json`.

import type {
  GuestPaymentMethodBody,
  PaymentMethodBody,
  PaymentMethods,
  PaymentMethodsBody,
} from "../../types.js";
import type { Shape } from "../shape.js";
import { checkoutBody, orderAccessBody } from "./orders.js";

export const paymentMethods: Shape<PaymentMethods> = {
  object: {
    methods: {
      array: { object: { code: "string", kind: { enum: ["online", "cod"] }, labelKey: "string" } },
    },
    manualFallback: "boolean",
    reasons: {
      array: {
        object: {
          code: { nullable: "string" },
          reason: {
            enum: [
              "zero_total",
              "no_methods_configured",
              "provider_unavailable",
              "currency_not_supported",
              "public_url_unavailable",
              "label_unavailable",
              "no_shipping_method",
              "shipping_not_cod",
              "carrier_no_cod",
              "store_pickup",
              "backorder_lines",
              "cod_amount_limit",
              "cod_profile_missing",
            ],
          },
        },
      },
    },
  },
};
export const paymentMethodsBody: Shape<PaymentMethodsBody> = {
  object: {
    shipping: checkoutBody.object.shipping,
    shippingAddress: checkoutBody.object.shippingAddress,
  },
};
export const paymentMethodBody: Shape<PaymentMethodBody> = {
  object: { paymentMethod: "string", expectedPaymentMethod: { nullable: "string" } },
};
export const guestPaymentMethodBody: Shape<GuestPaymentMethodBody> = {
  object: { ...orderAccessBody.object, ...paymentMethodBody.object },
};
