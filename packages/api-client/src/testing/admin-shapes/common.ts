// Shared admin API shapes: localized text, JSON, money, the shared enums, `paginated`, address and contact. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type { JsonObject, LocalizedText } from "../../admin-types.js";
import type { Address, Money, OrderContact } from "../../types.js";
import type { Shape } from "../shape.js";

export const localized: Shape<LocalizedText> = { record: "string" };
export const json: Shape<JsonObject> = { record: "any" };
export const money: Shape<Money> = { object: { amount: "integer", currency: "string" } };
/** Request bodies send `amount` as `number` in the document (the API checks the integer range itself). */
export const moneyInput: Shape<Money> = { object: { amount: "number", currency: "string" } };
export const orderStatus = {
  enum: ["awaiting_payment", "paid", "fulfilled", "cancelled", "expired", "fulfilled_unpaid"],
} as const;
export const inputType = {
  enum: ["text", "number", "boolean", "select", "multiselect", "date"],
} as const;
export const productStatus = { enum: ["draft", "active", "archived"] } as const;
export const role = { enum: ["owner", "manager", "viewer"] } as const;

export function paginated<S>(items: S) {
  return {
    object: { items: { array: items }, total: "integer", limit: "integer", offset: "integer" },
  } as const;
}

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
export const contact: Shape<OrderContact> = {
  object: {
    email: { nullable: "string" },
    phone: { nullable: "string" },
    firstName: { nullable: "string" },
    lastName: { nullable: "string" },
  },
};
export const uuid = "string";
