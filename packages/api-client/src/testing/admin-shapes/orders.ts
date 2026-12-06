// Admin API shapes of orders. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type {
  AdminCodAttention,
  AdminCodAttentionList,
  AdminCodPayout,
  AdminOrder,
  AdminOrderDiscount,
  AdminOrderList,
} from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { address, contact, localized, money, orderStatus, paginated } from "./common.js";
import { payment } from "./payments.js";
import { codMode } from "./shipping.js";
import { shipment } from "./shipments.js";

const codClosureDisposition = { enum: ["returned", "lost"] } as const;

const codPayout: Shape<AdminCodPayout> = {
  object: {
    payoutReference: "string",
    gross: money,
    net: { nullable: money },
    createdAt: "string",
  },
};

const codAttentionFields = {
  id: "string",
  code: {
    enum: [
      "partial_payout",
      "payout_after_closure",
      "cod_amount_unconfirmed",
      "waybill_cancelled_after_dispatch",
      "stale_carrier_answer",
      "waybill_returned_before_dispatch",
    ],
  },
  shipmentId: { nullable: "string" },
  payoutReference: { nullable: "string" },
  amount: { nullable: money },
  createdAt: "string",
  resolvedAt: { nullable: "string" },
  resolvedBy: { nullable: "string" },
  resolutionNote: { nullable: "string" },
} as const;

const codAttention: Shape<AdminCodAttention> = { object: codAttentionFields };

export const adminOrderDiscount: Shape<AdminOrderDiscount> = {
  object: {
    source: "string",
    sourceId: "string",
    revision: "integer",
    code: "string",
    type: { enum: ["percentage", "fixed", "free_shipping"] },
    merchandiseAmount: money,
    shippingAmount: money,
    totalAmount: money,
  },
};

export const orderList: Shape<
  Omit<AdminOrderList, "items"> & {
    items: (AdminOrderList["items"][number] & { paymentMethod: string | null })[];
  }
> = paginated({
  object: {
    id: "string",
    number: "string",
    paymentMethod: { nullable: "string" },
    codCollection: { nullable: codMode },
    status: orderStatus,
    placedAt: "string",
    expiresAt: "string",
    total: money,
    currency: "string",
    customerId: { nullable: "string" },
    email: { nullable: "string" },
    itemCount: "integer",
    discountTotal: money,
    discounts: { array: adminOrderDiscount },
    merchandiseDiscountTotal: { nullable: money },
    shippingDiscountTotal: { nullable: money },
  },
} as const);
export const order: Shape<AdminOrder & { paymentMethod: string | null }> = {
  object: {
    paymentMethod: { nullable: "string" },
    id: "string",
    number: "string",
    status: orderStatus,
    locale: "string",
    currency: "string",
    customerId: { nullable: "string" },
    isGuest: "boolean",
    customerAttachedAt: { optional: { nullable: "string" } },
    contact,
    contactErasedAt: { nullable: "string" },
    shippingAddress: { nullable: address },
    billingAddress: { nullable: address },
    items: {
      array: {
        object: {
          position: "integer",
          productId: { nullable: "string" },
          variantId: { nullable: "string" },
          sku: "string",
          productTitle: localized,
          variantTitle: { nullable: localized },
          optionValues: { array: { object: { option: localized, value: localized } } },
          imageUrl: { nullable: "string" },
          unitPrice: money,
          compareAtAmount: { nullable: "integer" },
          quantity: "integer",
          lineTotal: money,
          discountAmount: { nullable: money },
          paidLineTotal: { nullable: money },
          requiresShipping: "boolean",
          reservations: { array: { object: { status: "string", quantity: "integer" } } },
        },
      },
    },
    subtotal: money,
    shippingTotal: money,
    discountTotal: money,
    taxTotal: money,
    total: money,
    adjustments: {
      array: {
        object: {
          kind: "string",
          code: "string",
          label: localized,
          amount: money,
          includedInPrice: "boolean",
          source: { nullable: "string" },
        },
      },
    },
    discounts: { array: adminOrderDiscount },
    merchandiseDiscountTotal: { nullable: money },
    shippingDiscountTotal: { nullable: money },
    shipping: {
      nullable: {
        object: {
          methodId: { nullable: "string" },
          methodCode: "string",
          kind: { enum: ["address", "pickup_point", "store_pickup"] },
          providerCode: { nullable: "string" },
          amount: money,
          payer: { enum: ["shop_charge", "recipient_on_delivery"] },
          estimatedCarrierAmount: { nullable: money },
          destination: {
            nullable: {
              object: {
                providerRef: "string",
                number: "string",
                kind: { enum: ["branch", "locker"] },
                cityRef: "string",
                cityName: "string",
                description: "string",
              },
            },
          },
          providerService: { nullable: "string" },
          title: localized,
          discountAmount: { nullable: money },
          shippingPayableTotal: { nullable: money },
        },
      },
    },
    shipments: { array: shipment },
    payments: { array: payment },
    history: {
      array: {
        object: {
          fromStatus: { nullable: orderStatus },
          toStatus: orderStatus,
          actorType: { enum: ["customer", "guest", "admin", "system"] },
          actorAdminId: { nullable: "string" },
          reason: { nullable: "string" },
          at: "string",
        },
      },
    },
    placedAt: "string",
    expiresAt: "string",
    paidAt: { nullable: "string" },
    fulfilledAt: { nullable: "string" },
    cancelledAt: { nullable: "string" },
    expiredAt: { nullable: "string" },
    cancellationReason: { nullable: "string" },
    paymentReference: { nullable: "string" },
    codCollection: { nullable: codMode },
    codShipmentId: { nullable: "string" },
    codClosureDisposition: { nullable: codClosureDisposition },
    codClosureEvidence: { nullable: "string" },
    codPayout: { nullable: codPayout },
    codAttention: { array: codAttention },
  },
};

export const codAttentionList: Shape<AdminCodAttentionList> = {
  object: {
    items: {
      array: {
        object: { ...codAttentionFields, orderId: "string", orderNumber: "string" },
      },
    },
    total: "integer",
    limit: "integer",
    offset: "integer",
    pastDispatchDeadline: {
      array: { object: { orderId: "string", orderNumber: "string", expiresAt: "string" } },
    },
    manualWaybillsNeeded: {
      array: { object: { orderId: "string", orderNumber: "string", expiresAt: "string" } },
    },

    blockedProfiles: {
      optional: {
        array: {
          object: {
            orderId: "string",
            orderNumber: "string",
            reason: { enum: ["cod_profile_unavailable"] },
          },
        },
      },
    },
    overdueClaims: {
      array: {
        object: {
          orderId: "string",
          orderNumber: "string",
          shipmentId: "string",
          operation: { enum: ["create", "cancel"] },
          claimedAt: "string",
        },
      },
    },
  },
};
