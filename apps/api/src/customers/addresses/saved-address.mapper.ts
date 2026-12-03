import { savedAddressPlace, type SavedAddressPayload } from "@fluxkit/core";
import type { customerAddress } from "../../database/schema/index.js";
import type { SavedAddress } from "./saved-address.schemas.js";

export type SavedAddressRow = typeof customerAddress.$inferSelect;

export function toSavedAddress(row: SavedAddressRow): SavedAddress {
  const base = {
    id: row.id,
    isDefault: row.isDefault,
    lastUsedAt: row.lastUsedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
  if (row.kind === "address" && row.address !== null) {
    return { ...base, kind: "address", address: savedAddressPlace(row.address), pickupPoint: null };
  }
  if (row.kind === "pickup_point" && row.pickupPoint !== null && row.providerCode !== null) {
    const { providerRef, number, kind, cityRef, cityName, description, countryCode } =
      row.pickupPoint;
    return {
      ...base,
      kind: "pickup_point",
      address: null,
      pickupPoint: {
        providerCode: row.providerCode,
        providerRef,
        number,
        kind,
        cityRef,
        cityName,
        description,
        countryCode,
      },
    };
  }
  throw new Error("Invalid saved address row");
}

export function savedAddressColumns(payload: SavedAddressPayload) {
  return payload.kind === "address"
    ? { kind: payload.kind, address: payload.address, pickupPoint: null, providerCode: null }
    : {
        kind: payload.kind,
        address: null,
        pickupPoint: payload.pickupPoint,
        providerCode: payload.providerCode,
      };
}
