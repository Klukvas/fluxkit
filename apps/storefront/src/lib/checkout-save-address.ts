import { checkoutPreferences } from "../config/checkout-preferences";
import type { DeliveryMode } from "./shipping-model";

/** A bounded checkout draft value, not a separate storage entry. */
export const SAVE_ADDRESS_FIELD = "saveAddress";

export function initialSaveAddressValue(): string {
  return String(checkoutPreferences.saveAddressDefaultChecked);
}

export interface SaveAddressContext {
  signedIn: boolean;
  requiresShipping: boolean;
  deliveryMode: DeliveryMode;
  addressBookFull?: boolean;
}

export function showSaveAddress({
  signedIn,
  requiresShipping,
  deliveryMode,
}: SaveAddressContext): boolean {
  return (
    signedIn &&
    requiresShipping &&
    (deliveryMode === "none" || deliveryMode === "address" || deliveryMode === "pickup_point")
  );
}

/** The shopper's eligible intent; the attempt manager applies capacity only to new requests. */
export function wantsToSaveAddress(
  context: SaveAddressContext,
  value: string | undefined,
): boolean {
  return showSaveAddress(context) && value === "true";
}
