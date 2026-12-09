// Store API shapes of the cart. Test-only; `contract.spec.ts` compares them with `docs/api/openapi.json`.

import type {
  AddCartItemBody,
  Cart,
  CartLine,
  CartLineNotice,
  SetCartItemQuantityBody,
} from "../../types.js";
import type { Shape } from "../shape.js";
import { availability, image, money, optionValues } from "./common.js";

export const cartNotices = {
  array: {
    object: {
      code: { enum: ["quantity_capped", "lines_dropped", "discount_selection_changed"] },
    },
  },
} as const;

const lineNotice: Shape<CartLineNotice> = {
  oneOf: [
    { object: { code: { enum: ["price_changed"] }, previousAmount: money } },
    { object: { code: { enum: ["unavailable"] } } },
    { object: { code: { enum: ["line_total_out_of_range"] } } },
    { object: { code: { enum: ["out_of_stock"] } } },
  ],
};

const cartLine: Shape<CartLine> = {
  object: {
    variantId: "string",
    productSlug: "string",
    sku: "string",
    title: "string",
    variantTitle: { nullable: "string" },
    optionValues,
    image,
    quantity: "integer",
    unitPrice: { nullable: money },
    compareAtAmount: { nullable: "integer" },
    lineTotal: { nullable: money },
    availability,
    insufficientStock: "boolean",
    maxQuantity: { nullable: "integer" },
    notices: { array: lineNotice },
    discountAmount: { nullable: money },
    paidLineTotal: { nullable: money },
    maxOrderQuantity: { nullable: "integer" },
  },
};

export const cart: Shape<Cart> = {
  object: {
    lines: { array: cartLine },
    subtotal: money,
    total: money,
    itemCount: "integer",
    purchasable: "boolean",
    requiresShipping: "boolean",
    freeShipping: { nullable: { object: { threshold: money, remaining: money } } },
    notices: cartNotices,
    discount: {
      nullable: {
        object: {
          source: "string",
          code: "string",
          status: { enum: ["applied", "pending_shipping", "no_benefit", "invalid"] },
        },
      },
    },
    discountTotal: money,
  },
};

export const addCartItemBody: Shape<AddCartItemBody> = {
  object: { variantId: "string", quantity: "integer" },
};
export const setQuantityBody: Shape<SetCartItemQuantityBody> = { object: { quantity: "integer" } };
