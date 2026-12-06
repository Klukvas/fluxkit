// Store API shapes of orders and checkout. Test-only; `contract.spec.ts` compares them with `docs/api/openapi.json`.

import type {
  Address,
  AddressInput,
  CheckoutBody,
  CheckoutResult,
  Order,
  OrderAccessBody,
  OrderDiscount,
  OrderList,
} from "../../types.js";
import type { Shape } from "../shape.js";
import { money, optionValues, orderStatus } from "./common.js";
import { orderPayment } from "./payments.js";
import { orderShipment, orderShipping } from "./shipping.js";

export const address: Shape<Address> = {
  object: {
    countryCode: "string",
    region: { optional: "string" },
    city: "string",
    postalCode: { optional: "string" },
    line1: "string",
    line2: { optional: "string" },
    recipientFirstName: { optional: "string" },
    recipientLastName: { optional: "string" },
    recipientPhone: { optional: "string" },
  },
};

export const addressInput: Shape<AddressInput> = {
  object: {
    countryCode: { optional: "string" },
    region: { optional: "string" },
    city: { optional: "string" },
    postalCode: { optional: "string" },
    line1: { optional: "string" },
    line2: { optional: "string" },
    recipientFirstName: { optional: "string" },
    recipientLastName: { optional: "string" },
    recipientPhone: { optional: "string" },
  },
};

export const orderDiscount: Shape<OrderDiscount> = {
  object: {
    source: "string",
    code: "string",
    type: { enum: ["percentage", "fixed", "free_shipping"] },
    merchandiseAmount: money,
    shippingAmount: money,
    totalAmount: money,
  },
};

export const order: Shape<Order & { paymentMethod: string | null }> = {
  object: {
    paymentMethod: { nullable: "string" },
    number: "string",
    status: orderStatus,
    placedAt: "string",
    expiresAt: "string",
    currency: "string",
    items: {
      array: {
        object: {
          sku: "string",
          productTitle: "string",
          variantTitle: { nullable: "string" },
          optionValues,
          imageUrl: { nullable: "string" },
          unitPrice: money,
          compareAtAmount: { nullable: "integer" },
          quantity: "integer",
          lineTotal: money,
          discountAmount: { nullable: money },
          paidLineTotal: { nullable: money },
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
          label: "string",
          amount: money,
          includedInPrice: "boolean",
        },
      },
    },
    discounts: { array: orderDiscount },
    merchandiseDiscountTotal: { nullable: money },
    shippingDiscountTotal: { nullable: money },
    contact: {
      object: {
        email: { nullable: "string" },
        phone: { nullable: "string" },
        firstName: { nullable: "string" },
        lastName: { nullable: "string" },
      },
    },
    shippingAddress: { nullable: address },
    billingAddress: { nullable: address },
    shipping: orderShipping,
    shipments: { array: orderShipment },
    history: { array: { object: { status: orderStatus, at: "string" } } },
    payment: orderPayment,
  },
};

export const checkoutResult: Shape<
  Omit<CheckoutResult, "order"> & { order: Order & { paymentMethod: string | null } }
> = {
  object: { order, accessToken: { optional: "string" } },
};

export const orderList: Shape<
  Omit<OrderList, "items"> & {
    items: (OrderList["items"][number] & { paymentMethod: string | null })[];
  }
> = {
  object: {
    items: {
      array: {
        object: {
          paymentMethod: { nullable: "string" },
          number: "string",
          status: orderStatus,
          placedAt: "string",
          expiresAt: "string",
          total: money,
          itemCount: "integer",
          discountTotal: money,
          discounts: { array: orderDiscount },
          merchandiseDiscountTotal: { nullable: money },
          shippingDiscountTotal: { nullable: money },
        },
      },
    },
    total: "integer",
    limit: "integer",
    offset: "integer",
  },
};

export const checkoutBody: Shape<CheckoutBody> = {
  object: {
    saveAddress: { optional: "boolean" },
    paymentMethod: { optional: "string" },
    email: { optional: "string" },
    phone: "string",
    firstName: "string",
    lastName: "string",
    shippingAddress: { optional: { nullable: addressInput } },
    billingAddress: { optional: { nullable: addressInput } },
    locale: { optional: "string" },
    shipping: {
      optional: {
        nullable: { object: { methodCode: "string", pickupPointRef: { optional: "string" } } },
      },
    },
    expectedTotal: { object: { amount: "number", currency: "string" } },
    discountCode: { optional: "string" },
    expectedDiscountTotal: { optional: { object: { amount: "number", currency: "string" } } },
  },
};
export const orderAccessBody: Shape<OrderAccessBody> = {
  object: { number: "string", accessToken: "string" },
};
