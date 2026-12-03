import { validateAddress, type Address, type AddressResult } from "../orders/contact.js";
import type { ShippingMethodKind } from "../shipping/limits.js";
import type { PickupPointKind } from "../shipping/provider-port.js";

export const MAX_SAVED_ADDRESSES = 20;

export type SavedAddressPlace = Pick<
  Address,
  "countryCode" | "region" | "city" | "postalCode" | "line1" | "line2"
>;

export interface SavedPickupPoint {
  readonly providerRef: string;
  readonly number: string;
  readonly kind: PickupPointKind;
  readonly cityRef: string;
  readonly cityName: string;
  readonly description: string;
  readonly countryCode: string;
}

export type SavedAddressPayload =
  | { readonly kind: "address"; readonly address: SavedAddressPlace }
  | {
      readonly kind: "pickup_point";
      readonly providerCode: string;
      readonly pickupPoint: SavedPickupPoint;
    };

/** An order may carry a recipient; the address book only remembers the place. */
export function savedAddressPlace({
  countryCode,
  region,
  city,
  postalCode,
  line1,
  line2,
}: Address): SavedAddressPlace {
  return {
    countryCode,
    city,
    line1,
    ...(region === undefined ? {} : { region }),
    ...(postalCode === undefined ? {} : { postalCode }),
    ...(line2 === undefined ? {} : { line2 }),
  };
}

export function parseSavedAddressPayload(
  input: unknown,
):
  | { readonly ok: true; readonly address: SavedAddressPlace }
  | Extract<AddressResult, { ok: false }> {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    return validateAddress(input);
  const prototype: unknown = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) return validateAddress(input);
  const fields: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(input));
  const recipients = Object.keys(fields).filter((key) => key.startsWith("recipient"));
  const result = validateAddress(
    Object.fromEntries(Object.entries(fields).filter(([key]) => !key.startsWith("recipient"))),
  );
  if (recipients.length === 0) return result;
  return {
    ok: false,
    errors: [
      ...(result.ok ? [] : result.errors),
      ...recipients.map((field) => ({ field, reason: "unknown_field" as const })),
    ],
  };
}

/**
 * Unicode 17 default full case fold (UCD C/F mappings), using the runtime's default case mappings per
 * code point to avoid contextual final sigma. The exceptions to upper-then-lower are dotless i,
 * capital sharp S and Cherokee, whose canonical fold stays uppercase. No Turkic tailoring.
 * Canonically decompose before folding and compose again so equivalent places share the same bytes.
 */
function foldPlaceText(value: string): string {
  let folded = "";
  for (const char of value.normalize("NFD")) {
    if (char === "ı") folded += char;
    else if (char === "ẞ") folded += "ss";
    else if (/[\u13a0-\u13f5\u13f8-\u13fd\uab70-\uabbf]/u.test(char)) folded += char.toUpperCase();
    else folded += char.toUpperCase().toLowerCase();
  }
  return folded.normalize("NFC");
}

/** UTF-8 input to the API's hash; display text is not rewritten. */
export function savedAddressIdentity(entry: SavedAddressPayload): string {
  if (entry.kind === "pickup_point")
    return JSON.stringify([entry.kind, entry.providerCode, entry.pickupPoint.providerRef]);
  const { countryCode, region, city, postalCode, line1, line2 } = entry.address;
  const fields = [countryCode, region, city, postalCode, line1, line2].map((value) =>
    foldPlaceText((value ?? "").trim().replace(/\s+/gu, " ")),
  );
  return JSON.stringify([entry.kind, ...fields]);
}

export function entryFitsMethod(
  entry: SavedAddressPayload,
  method: {
    readonly kind: ShippingMethodKind;
    readonly countryCodes: readonly string[];
    readonly providerCode?: string | null;
  },
): boolean {
  return entry.kind === "address"
    ? method.kind === "address" && method.countryCodes.includes(entry.address.countryCode)
    : method.kind === "pickup_point" &&
        method.providerCode === entry.providerCode &&
        method.countryCodes.includes(entry.pickupPoint.countryCode);
}

interface BookEntry {
  readonly id: string;
  readonly isDefault: boolean;
  readonly lastUsedAt: Date;
  readonly createdAt: Date;
}

export function orderBook<T extends BookEntry>(entries: readonly T[]): T[] {
  return [...entries].sort(
    (a, b) =>
      Number(b.isDefault) - Number(a.isDefault) ||
      b.lastUsedAt.getTime() - a.lastUsedAt.getTime() ||
      b.createdAt.getTime() - a.createdAt.getTime() ||
      (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
}

export function nextDefaultAfterDelete<T extends BookEntry>(
  remaining: readonly T[],
): T | undefined {
  return orderBook(remaining)[0];
}
