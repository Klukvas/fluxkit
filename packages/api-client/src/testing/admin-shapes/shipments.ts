// Admin API shapes of shipments. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type {
  AdminShipment,
  AdminShipmentCreateResult,
  AdminShipmentList,
} from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { money } from "./common.js";

export const shipmentStatus = {
  enum: [
    "pending",
    "unknown",
    "created",
    "in_transit",
    "arrived",
    "delivered",
    "returning",
    "returned",
    "cancelled",
    "failed",
  ],
} as const;
export const providerFailureReason = {
  enum: ["unavailable", "rejected", "invalid_credentials", "not_supported"],
} as const;
export const shipment: Shape<AdminShipment> = {
  object: {
    id: "string",
    origin: { enum: ["api", "manual"] },
    status: shipmentStatus,
    providerCode: "string",
    providerService: { nullable: "string" },
    trackingNumber: { nullable: "string" },
    carrierStatusCode: { nullable: "string" },
    carrierStatusAt: { nullable: "string" },
    clientReference: "string",
    declaredValue: { nullable: money },
    carrierCost: { nullable: money },
    cod: { nullable: money },
    codConfirmed: { nullable: money },
    operation: {
      nullable: { object: { kind: { enum: ["create", "cancel"] }, claimedAt: "string" } },
    },
    payer: { enum: ["sender", "recipient"] },
    weightGrams: { nullable: "integer" },
    lengthMm: { nullable: "integer" },
    widthMm: { nullable: "integer" },
    heightMm: { nullable: "integer" },
    seats: "integer",
    createdBy: { nullable: "string" },
    createdAt: "string",
    updatedAt: "string",
    cancelledAt: { nullable: "string" },
    deliveredAt: { nullable: "string" },
    nextTrackAt: { nullable: "string" },
    history: {
      array: {
        object: {
          fromStatus: { nullable: shipmentStatus },
          toStatus: shipmentStatus,
          carrierStatusCode: { nullable: "string" },
          actorType: { enum: ["admin", "system"] },
          actorAdminId: { nullable: "string" },
          at: "string",
        },
      },
    },
  },
};
export const shipmentList: Shape<AdminShipmentList> = { object: { items: { array: shipment } } };
export const shipmentCreateResult: Shape<AdminShipmentCreateResult> = {
  object: {
    shipment,
    failure: {
      nullable: { object: { reason: providerFailureReason, providerCodes: { array: "string" } } },
    },
  },
};
