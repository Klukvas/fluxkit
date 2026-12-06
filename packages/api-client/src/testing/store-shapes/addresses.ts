import type {
  CreateSavedAddressBody,
  ExportSavedAddress,
  PatchSavedAddressBody,
  SavedAddress,
  SavedAddressBook,
  SavedAddressPlace,
} from "../../types.js";
import type { Shape } from "../shape.js";

const address: Shape<SavedAddressPlace> = {
  object: {
    countryCode: "string",
    city: "string",
    line1: "string",
    region: { optional: "string" },
    postalCode: { optional: "string" },
    line2: { optional: "string" },
  },
};
const asAddress = { enum: ["address"] } as const;
const asPickupPoint = { enum: ["pickup_point"] } as const;
const isDefault = { optional: { literal: true } } as const;
const pickupInput = { providerCode: "string", pickupPointRef: "string" } as const;

export const createSavedAddressBody: Shape<CreateSavedAddressBody> = {
  oneOf: [
    { object: { kind: asAddress, address, isDefault } },
    { object: { kind: asPickupPoint, ...pickupInput, isDefault } },
  ],
};
export const patchSavedAddressBody: Shape<PatchSavedAddressBody> = {
  oneOf: [
    { object: { address, isDefault } },
    { object: { ...pickupInput, isDefault } },
    { object: { isDefault: { literal: true } } },
  ],
};
const metadata = { isDefault: "boolean", lastUsedAt: "string", createdAt: "string" } as const;
const publicPoint = {
  providerCode: "string",
  number: "string",
  kind: { enum: ["branch", "locker"] },
  cityName: "string",
  description: "string",
} as const;
export const savedAddress: Shape<SavedAddress> = {
  oneOf: [
    { object: { ...metadata, id: "string", kind: asAddress, address, pickupPoint: "null" } },
    {
      object: {
        ...metadata,
        id: "string",
        kind: asPickupPoint,
        address: "null",
        pickupPoint: {
          object: {
            ...publicPoint,
            providerRef: "string",
            cityRef: "string",
            countryCode: "string",
          },
        },
      },
    },
  ],
};
export const savedAddressBook: Shape<SavedAddressBook> = {
  object: {
    items: { array: savedAddress },
    limit: "integer",
    pickupProviders: { array: { object: { code: "string", title: "string" } } },
    courierCountries: { array: "string" },
  },
};
export const exportSavedAddress: Shape<ExportSavedAddress> = {
  oneOf: [
    { object: { ...metadata, updatedAt: "string", kind: asAddress, address } },
    {
      object: {
        ...metadata,
        updatedAt: "string",
        kind: asPickupPoint,
        pickupPoint: { object: publicPoint },
      },
    },
  ],
};
