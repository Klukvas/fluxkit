import {
  savedAddressPlace,
  shippingAddressRequired,
  type SavedAddressPayload,
} from "@fluxkit/core";
import type { PickupDestination } from "../shipping/store/pickup-point-resolver.js";
import type { CheckoutInput } from "./checkout-input.js";
import type { OrderPricing } from "./checkout-pricing.js";

/** Only validated physical delivery facts can become an entry. Order recipient data stays in the order. */
export function savedPlaceOf(
  input: CheckoutInput,
  lines: readonly { readonly requiresShipping: boolean }[],
  priced: OrderPricing,
  destination: PickupDestination | null,
): SavedAddressPayload | undefined {
  if (input.saveAddress !== true || !shippingAddressRequired(lines)) return undefined;

  const shipping = priced.shipping;
  if (shipping?.method.kind === "pickup_point") {
    const { point, method } = shipping;
    if (point === null || method.providerCode === null || destination === null) {
      throw new Error("Missing pickup point facts for a saved delivery");
    }
    return {
      kind: "pickup_point",
      providerCode: method.providerCode,
      pickupPoint: { ...destination, countryCode: point.countryCode },
    };
  }
  if (
    (shipping === undefined || shipping.method.kind === "address") &&
    priced.shippingAddress !== null
  ) {
    return { kind: "address", address: savedAddressPlace(priced.shippingAddress) };
  }
  return undefined;
}
