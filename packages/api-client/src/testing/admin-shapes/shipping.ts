// Admin API shapes of shipping settings. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type {
  AdminShippingMethod,
  AdminShippingMethodList,
  AdminShippingPricing,
  AdminShippingProviderCheck,
  AdminShippingProviderSettings,
} from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { json, localized, paginated } from "./common.js";

export const shippingKind = { enum: ["address", "pickup_point", "store_pickup"] } as const;
export const codMode = { enum: ["carrier", "manual"] } as const;
export const shippingPricing: Shape<AdminShippingPricing> = {
  oneOf: [
    { object: { type: { enum: ["flat"] }, amount: "integer" } },
    { object: { type: { enum: ["free_over"] }, amount: "integer", freeFrom: "integer" } },
    {
      object: {
        type: { enum: ["tiers"] },
        tiers: { array: { object: { fromSubtotal: "integer", amount: "integer" } } },
      },
    },
    { object: { type: { enum: ["carrier_on_delivery"] } } },
  ],
};
export const shippingMethod: Shape<AdminShippingMethod> = {
  object: {
    id: "string",
    code: "string",
    title: localized,
    description: { nullable: localized },
    kind: shippingKind,
    providerCode: { nullable: "string" },
    providerService: { nullable: "string" },
    pricing: shippingPricing,
    currency: "string",
    countryCodes: { array: "string" },
    isActive: "boolean",
    position: "integer",
    codEnabled: "boolean",
    codMode,
    createdAt: "string",
    updatedAt: "string",
  },
};
export const shippingMethodList: Shape<AdminShippingMethodList> = paginated(shippingMethod);
export const shippingProviderSettings: Shape<AdminShippingProviderSettings> = {
  object: {
    providerCode: "string",
    settings: json,
    updatedAt: { nullable: "string" },
    updatedBy: { nullable: "string" },
    codBankProfile: {
      optional: {
        oneOf: [
          { object: { status: { enum: ["ready"] }, versionId: "string" } },
          { object: { status: { enum: ["missing"] }, versionId: "null" } },
        ],
      },
    },
  },
};
export const shippingProviderCheck: Shape<AdminShippingProviderCheck> = {
  oneOf: [
    { object: { ok: { literal: true } } },
    {
      object: {
        ok: { literal: false },
        reason: { enum: ["unavailable", "rejected", "invalid_credentials", "not_supported"] },
        providerCodes: { array: "string" },
      },
    },
  ],
};
