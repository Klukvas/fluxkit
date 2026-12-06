import type { AddressInput, Cart, PaymentMethodsBody } from "@fluxkit/api-client";
import type { CheckoutConfig } from "../config/checkout";
import {
  COUNTRY_FIELD,
  addressPath,
  SHIPPING_METHOD_FIELD,
  SHIPPING_POINT_FIELD,
  type CheckoutValues,
} from "./checkout-form";
import type { PaymentContext, PaymentMethodsState } from "./payment-methods-store";
import { deliveryPlan, type ShippingState } from "./shipping-model";

/** Use the submitted discovery choice, not the shop-wide online payment hint. */
export function isOnlineCheckoutChoice(state: PaymentMethodsState): boolean {
  return (
    state.answer?.manualFallback === false &&
    state.answer.methods.some(
      (method) => method.code === state.selected && method.kind === "online",
    )
  );
}

/** Only delivery context is sent. A partially entered address waits rather than showing an API validation failure. */
export function checkoutPaymentContext(
  cart: Cart | null,
  shipping: ShippingState,
  values: CheckoutValues,
  config: CheckoutConfig,
): PaymentContext | null {
  if (cart === null || cart.lines.length === 0) return null;
  const plan = deliveryPlan(cart, shipping, values[SHIPPING_METHOD_FIELD] ?? "");
  if (plan.kind === "blocked") return null;
  if (
    plan.kind === "ship" &&
    plan.option.kind === "pickup_point" &&
    !(values[SHIPPING_POINT_FIELD] ?? "").trim()
  )
    return null;
  const body: PaymentMethodsBody = {};
  if (plan.kind === "ship") {
    body.shipping = {
      methodCode: plan.option.methodCode,
      ...(plan.option.kind === "pickup_point"
        ? { pickupPointRef: values[SHIPPING_POINT_FIELD] ?? "" }
        : {}),
    };
    if (plan.option.kind === "address") {
      const address: AddressInput = { countryCode: (values[COUNTRY_FIELD] ?? "").trim() };
      for (const field of config.addressFields) {
        const text = (values[addressPath(field.name)] ?? "").trim();
        if (text !== "") address[field.name] = text;
      }
      if (!(address.city ?? "").trim() || !(address.line1 ?? "").trim()) return null;
      body.shippingAddress = address;
    }
  }
  return { key: JSON.stringify([cart, plan.kind === "ship" ? plan.total : null, body]), body };
}
