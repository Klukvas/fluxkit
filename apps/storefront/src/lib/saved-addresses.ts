import type { SavedAddress, SavedAddressBook, ShippingMethodKind } from "@fluxkit/api-client";
import type { Translator } from "@fluxkit/ui";
import type { CheckoutConfig } from "../config/checkout";
import {
  ADDRESS_PATH,
  COUNTRY_FIELD,
  SHIPPING_CITY_FIELD,
  SHIPPING_CITY_NAME_FIELD,
  SHIPPING_POINT_FIELD,
  SHIPPING_POINT_TEXT_FIELD,
  addressPath,
  type CheckoutValues,
} from "./checkout-form";
import { pickupKindKey } from "./shipping-text";

export const PICKUP_FIELDS = [
  SHIPPING_CITY_FIELD,
  SHIPPING_CITY_NAME_FIELD,
  SHIPPING_POINT_FIELD,
  SHIPPING_POINT_TEXT_FIELD,
] as const;

export interface SavedAddressMethod {
  kind: ShippingMethodKind;
  providerCode?: string | null;
  countryCodes: readonly string[];
}

/** Mirrors core entryFitsMethod (customers/saved-address.ts). Core is not a storefront dependency. */
export function entryFitsMethod(entry: SavedAddress, method: SavedAddressMethod): boolean {
  return entry.kind === "address"
    ? method.kind === "address" && method.countryCodes.includes(entry.address.countryCode)
    : method.kind === "pickup_point" &&
        method.providerCode === entry.pickupPoint.providerCode &&
        method.countryCodes.includes(entry.pickupPoint.countryCode);
}

export function isAddressBookFull(book: Pick<SavedAddressBook, "items" | "limit">): boolean {
  return book.items.length >= book.limit;
}

export function preferredAddress(entries: readonly SavedAddress[]): SavedAddress | undefined {
  return entries.find((entry) => entry.isDefault) ?? entries[0];
}

export function isDeliveryField(path: string): boolean {
  return path.startsWith(`${ADDRESS_PATH}.`) || PICKUP_FIELDS.some((field) => field === path);
}

export function deliveryUntouched(
  values: Readonly<CheckoutValues>,
  draftValues: Readonly<CheckoutValues> | null,
  initialCountry: string,
  presetCountry = initialCountry,
): boolean {
  if (draftValues !== null && Object.keys(draftValues).some(isDeliveryField)) return false;
  return Object.entries(values).every(([path, text]) => {
    if (!isDeliveryField(path)) return true;
    return path === COUNTRY_FIELD ? text === initialCountry || text === presetCountry : text === "";
  });
}

export interface AddressReadStamp {
  accountId: string | null;
  revision: number;
}

export function isCurrentAddressRead(start: AddressReadStamp, now: AddressReadStamp): boolean {
  return (
    start.accountId !== null && start.accountId === now.accountId && start.revision === now.revision
  );
}

export function savedAddressFields(
  entry: SavedAddress,
  config: CheckoutConfig,
  t: Translator,
): CheckoutValues {
  if (entry.kind === "address") {
    return {
      [COUNTRY_FIELD]: entry.address.countryCode,
      // Set blanks too, so selecting another entry cannot keep the previous street's apartment, region or postal code.
      ...Object.fromEntries(
        config.addressFields.map(({ name }) => [addressPath(name), entry.address[name] ?? ""]),
      ),
    };
  }
  const point = entry.pickupPoint;
  return {
    [SHIPPING_CITY_FIELD]: point.cityRef,
    [SHIPPING_CITY_NAME_FIELD]: point.cityName,
    [SHIPPING_POINT_FIELD]: point.providerRef,
    [SHIPPING_POINT_TEXT_FIELD]: t("checkout.shipping.point.option", {
      kind: t(pickupKindKey(point.kind)),
      number: point.number,
      description: point.description,
    }),
  };
}

export function applySavedAddress(
  values: Readonly<CheckoutValues>,
  entry: SavedAddress,
  config: CheckoutConfig,
  t: Translator,
): CheckoutValues {
  return { ...values, ...savedAddressFields(entry, config, t) };
}

export function savedAddressLabel(entry: SavedAddress, t: Translator, locale: string): string {
  if (entry.kind === "pickup_point") {
    const point = entry.pickupPoint;
    return t("savedAddresses.pickupLabel", {
      city: point.cityName,
      point: t("checkout.shipping.point.option", {
        kind: t(pickupKindKey(point.kind)),
        number: point.number,
        description: point.description,
      }),
    });
  }
  const { line1, line2, city, region, postalCode, countryCode } = entry.address;
  const country =
    new Intl.DisplayNames([locale], { type: "region" }).of(countryCode) ?? countryCode;
  return [line1, line2, city, region, postalCode, country].filter(Boolean).join(", ");
}
