import type { PickupPointKind } from "./shipping.js";

export interface SavedAddressPlace {
  countryCode: string;
  region?: string;
  city: string;
  postalCode?: string;
  line1: string;
  line2?: string;
}

export interface SavedPickupPoint {
  providerCode: string;
  providerRef: string;
  number: string;
  kind: PickupPointKind;
  cityRef: string;
  cityName: string;
  description: string;
  countryCode: string;
}

interface SavedAddressMetadata {
  id: string;
  isDefault: boolean;
  lastUsedAt: string;
  createdAt: string;
}

export type SavedAddress = SavedAddressMetadata &
  (
    | { kind: "address"; address: SavedAddressPlace; pickupPoint: null }
    | { kind: "pickup_point"; address: null; pickupPoint: SavedPickupPoint }
  );

export interface SavedAddressBook {
  items: SavedAddress[];
  limit: number;
  pickupProviders: { code: string; title: string }[];
  courierCountries: string[];
}

export type CreateSavedAddressBody =
  | { kind: "address"; address: SavedAddressPlace; isDefault?: true }
  | { kind: "pickup_point"; providerCode: string; pickupPointRef: string; isDefault?: true };

export type PatchSavedAddressBody =
  | { address: SavedAddressPlace; isDefault?: true }
  | { providerCode: string; pickupPointRef: string; isDefault?: true }
  | { isDefault: true };

export type ExportSavedAddress = Omit<SavedAddressMetadata, "id"> & { updatedAt: string } & (
    | { kind: "address"; address: SavedAddressPlace }
    | {
        kind: "pickup_point";
        pickupPoint: Pick<
          SavedPickupPoint,
          "providerCode" | "number" | "kind" | "cityName" | "description"
        >;
      }
  );
