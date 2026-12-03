import {
  CARRIER_REFERENCE_PATTERN,
  COUNTRY_CODE_PATTERN,
  MAX_SAVED_ADDRESSES,
  PICKUP_POINT_KINDS,
  SHIPPING_PROVIDER_CODE_PATTERN,
} from "@fluxkit/core";
import { z } from "zod";

export const savedAddressPlaceSchema = z.strictObject({
  countryCode: z.string(),
  region: z.string().optional(),
  city: z.string(),
  postalCode: z.string().optional(),
  line1: z.string(),
  line2: z.string().optional(),
});

const optionalPlaceText = z
  .string()
  .optional()
  .transform((value) => (value?.trim() === "" ? undefined : value));
const placeInput = savedAddressPlaceSchema.extend({
  region: optionalPlaceText,
  postalCode: optionalPlaceText,
  line2: optionalPlaceText,
});
const pickupInput = {
  providerCode: z.string().regex(SHIPPING_PROVIDER_CODE_PATTERN),
  pickupPointRef: z.string().regex(CARRIER_REFERENCE_PATTERN),
};
const isDefault = z.literal(true);

export const createSavedAddressSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("address"),
    address: placeInput,
    isDefault: isDefault.optional(),
  }),
  z.strictObject({
    kind: z.literal("pickup_point"),
    ...pickupInput,
    isDefault: isDefault.optional(),
  }),
]);
export type CreateSavedAddress = z.output<typeof createSavedAddressSchema>;

export const patchSavedAddressSchema = z.union([
  z.strictObject({ address: placeInput, isDefault: isDefault.optional() }),
  z.strictObject({ ...pickupInput, isDefault: isDefault.optional() }),
  z.strictObject({ isDefault }),
]);
export type PatchSavedAddress = z.output<typeof patchSavedAddressSchema>;

export const savedPickupPointSchema = z.strictObject({
  providerCode: z.string(),
  providerRef: z.string(),
  number: z.string(),
  kind: z.enum(PICKUP_POINT_KINDS),
  cityRef: z.string(),
  cityName: z.string(),
  description: z.string(),
  countryCode: z.string(),
});
const entry = {
  id: z.guid(),
  isDefault: z.boolean(),
  lastUsedAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
};
export const savedAddressSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...entry,
    kind: z.literal("address"),
    address: savedAddressPlaceSchema,
    pickupPoint: z.null(),
  }),
  z.strictObject({
    ...entry,
    kind: z.literal("pickup_point"),
    address: z.null(),
    pickupPoint: savedPickupPointSchema,
  }),
]);
export type SavedAddress = z.output<typeof savedAddressSchema>;

export const savedAddressBookSchema = z.strictObject({
  items: z.array(savedAddressSchema),
  limit: z.number().int().positive().meta({ example: MAX_SAVED_ADDRESSES }),
  pickupProviders: z.array(z.strictObject({ code: z.string(), title: z.string() })),
  courierCountries: z.array(z.string().regex(COUNTRY_CODE_PATTERN)).meta({
    description: "Sorted unique country codes of active courier methods, independent of the cart.",
  }),
});
export type SavedAddressBook = z.output<typeof savedAddressBookSchema>;
