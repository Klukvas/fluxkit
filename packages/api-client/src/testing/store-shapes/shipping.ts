// Store API shapes of shipping: options, lookups, the order's shipping snapshot and shipments. Test-only; `contract.spec.ts` compares them with `docs/api/openapi.json`.

import type {
  OrderShipment,
  ShippingChanged,
  ShippingCityPage,
  ShippingOption,
  ShippingOptions,
  ShippingPickupPointPage,
} from "../../types.js";
import type { Shape, ShapeNode } from "../shape.js";
import { money } from "./common.js";

const shippingKind = { enum: ["address", "pickup_point", "store_pickup"] } as const;
const shippingPayer = { enum: ["shop_charge", "recipient_on_delivery"] } as const;
const pickupPointKind = { enum: ["branch", "locker"] } as const;

export const orderShipping = {
  nullable: {
    object: {
      methodCode: "string",
      kind: shippingKind,
      providerCode: { nullable: "string" },
      amount: money,
      payer: shippingPayer,
      estimatedCarrierAmount: { nullable: money },
      destination: {
        nullable: {
          object: {
            providerRef: "string",
            number: "string",
            kind: pickupPointKind,
            cityRef: "string",
            cityName: "string",
            description: "string",
          },
        },
      },
      title: "string",
      discountAmount: { nullable: money },
      shippingPayableTotal: { nullable: money },
    },
  },
} as const;

const shippingOption: Shape<ShippingOption> = {
  object: {
    methodCode: "string",
    kind: shippingKind,
    title: "string",
    description: { nullable: "string" },
    providerCode: { nullable: "string" },
    countryCodes: { array: "string" },
    available: "boolean",
    reason: {
      optional: {
        enum: [
          "inactive",
          "currency_not_offered",
          "country_required",
          "country_not_served",
          "provider_not_enabled",
          "pricing_invalid",
          "total_out_of_range",
        ],
      },
    },
    price: { nullable: money },
    payer: { nullable: shippingPayer },
    total: { nullable: money },
    estimate: { nullable: money },
    discountAmount: { nullable: money },
    payablePrice: { nullable: money },
    discountTotal: { nullable: money },
    discountStatus: { nullable: { enum: ["applied", "no_benefit", "invalid"] } },
  },
};

export const shippingOptions: Shape<ShippingOptions> = {
  object: { subtotal: money, options: { array: shippingOption } },
};

export const shippingChanged: Shape<ShippingChanged> = {
  oneOf: [
    shippingOption,
    {
      object: {
        methodCode: "string",
        available: { literal: false },
        reason: { enum: ["inactive", "currency_not_offered"] },
      },
    },
  ],
};

const lookupPage = <T extends ShapeNode>(item: T) =>
  ({
    object: {
      items: { array: item },
      total: "integer",
      limit: "integer",
      offset: "integer",
      stale: "boolean",
    },
  }) as const;

export const shippingCityPage: Shape<ShippingCityPage> = lookupPage({
  object: { ref: "string", name: "string", region: { nullable: "string" } },
});

export const shippingPickupPointPage: Shape<ShippingPickupPointPage> = lookupPage({
  object: {
    ref: "string",
    number: "string",
    kind: pickupPointKind,
    cityRef: "string",
    cityName: "string",
    countryCode: "string",
    description: "string",
    maxWeightGrams: { nullable: "integer" },
  },
});

const shipmentStatus = {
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

export const orderShipment: Shape<OrderShipment> = {
  object: {
    providerCode: "string",
    trackingNumber: "string",
    status: shipmentStatus,
    createdAt: "string",
    updatedAt: "string",
    deliveredAt: { nullable: "string" },
    cancelledAt: { nullable: "string" },
  },
};
