// Shared store API shapes: money, option values, images, availability and order status. Test-only; `contract.spec.ts` compares them with `docs/api/openapi.json`.

import type { Money } from "../../types.js";
import type { Shape } from "../shape.js";

export const money: Shape<Money> = { object: { amount: "integer", currency: "string" } };
export const optionValues = { array: { object: { option: "string", value: "string" } } } as const;

export const image = {
  nullable: { object: { url: "string", alt: { nullable: "string" } } },
} as const;
export const availability = { enum: ["in_stock", "low_stock", "out_of_stock"] } as const;
export const orderStatus = {
  enum: ["awaiting_payment", "paid", "fulfilled", "cancelled", "expired", "fulfilled_unpaid"],
} as const;
