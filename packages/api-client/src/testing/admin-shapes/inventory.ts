// Admin API shapes of inventory and locations. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type {
  AdjustInventoryResult,
  AdminInventoryLevel,
  AdminLocationList,
  AdminProductInventory,
  AdminReservationList,
  AdminStockMovement,
  AdminStockMovementList,
  AdminVariantInventory,
} from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { paginated } from "./common.js";

export const inventoryLevel: Shape<AdminInventoryLevel> = {
  object: {
    locationId: "string",
    locationCode: "string",
    onHand: "integer",
    reserved: "integer",
    available: "integer",
  },
};
export const variantInventory: Shape<AdminVariantInventory> = {
  object: {
    variantId: "string",
    trackInventory: "boolean",
    allowBackorder: "boolean",
    levels: { array: inventoryLevel },
    totalAvailable: "integer",
  },
};
export const productInventory: Shape<AdminProductInventory> = {
  object: { items: { array: variantInventory } },
};
export const stockMovement: Shape<AdminStockMovement> = {
  object: {
    id: "string",
    variantId: "string",
    locationId: "string",
    locationCode: "string",
    kind: { enum: ["receipt", "adjustment", "sale", "return"] },
    delta: "integer",
    onHandAfter: "integer",
    reason: { nullable: "string" },
    reference: { nullable: "string" },
    actorId: { nullable: "string" },
    createdAt: "string",
  },
};
export const stockMovementList: Shape<AdminStockMovementList> = paginated(stockMovement);
export const adjustInventoryResult: Shape<AdjustInventoryResult> = {
  object: { level: inventoryLevel, movement: stockMovement },
};
export const reservationList: Shape<AdminReservationList> = paginated({
  object: {
    status: { enum: ["active", "committed", "released", "expired"] },
    quantity: "integer",
    expiresAt: "string",
    reference: { nullable: "string" },
    orderId: { nullable: "string" },
    locationCode: "string",
    createdAt: "string",
  },
} as const);
export const locationList: Shape<AdminLocationList> = {
  object: {
    items: {
      array: { object: { id: "string", code: "string", name: "string", isDefault: "boolean" } },
    },
  },
};
