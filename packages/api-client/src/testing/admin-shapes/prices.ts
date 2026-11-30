// Admin API shapes of prices. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type { AdminPrice, AdminPriceList } from "../../admin-types.js";
import type { Shape } from "../shape.js";

export const price: Shape<AdminPrice> = {
  object: {
    id: "string",
    variantId: "string",
    currency: "string",
    amount: "integer",
    compareAtAmount: { nullable: "integer" },
    createdAt: "string",
    updatedAt: "string",
  },
};
export const priceList: Shape<AdminPriceList> = { object: { items: { array: price } } };
