import type { CreateSavedAddressBody, SavedAddressPlace } from "@fluxkit/api-client";
import {
  ADDRESS_PATH,
  COUNTRY_FIELD,
  SHIPPING_POINT_FIELD,
  addressPath,
  type CheckoutValues,
} from "./checkout-form";
import type { Failure } from "./failure";

/** The account API and the reused checkout fields name the same place differently. */
export function addressBookFormFailure(failure: Failure): Failure {
  return {
    ...failure,
    fieldErrors: failure.fieldErrors.map((error) => ({
      ...error,
      path:
        error.path === "pickupPointRef"
          ? SHIPPING_POINT_FIELD
          : error.path === "address" || error.path.startsWith("address.")
            ? ADDRESS_PATH + error.path.slice("address".length)
            : error.path,
    })),
  };
}

export function addressBookBody(
  values: CheckoutValues,
  providerCode: string | null,
  previous?: SavedAddressPlace,
): CreateSavedAddressBody {
  if (providerCode !== null) {
    return {
      kind: "pickup_point",
      providerCode,
      pickupPointRef: values[SHIPPING_POINT_FIELD] ?? "",
    };
  }
  const field = (path: string) => (values[path] ?? "").trim();
  const address: SavedAddressPlace = {
    countryCode: field(COUNTRY_FIELD),
    city: field(addressPath("city")),
    line1: field(addressPath("line1")),
  };
  for (const name of ["region", "postalCode", "line2"] as const) {
    const path = addressPath(name);
    // An edit through a shop form that does not show a field should not erase it.
    const value = values[path] === undefined ? previous?.[name] : field(path);
    if (value) address[name] = value;
  }
  return { kind: "address", address };
}
