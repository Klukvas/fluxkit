import type { PersonalDataColumnEntry, PersonalDataInventory } from "@fluxkit/core";

/**
 * Campaign and catalog configuration only (discounts plan 10): no customer, creator, contact or free-text label column.
 * Admin help forbids personal data in codes. README "Personal data" repeats it.
 */
const CAMPAIGN_CONFIGURATION: PersonalDataColumnEntry = Object.freeze({
  class: "none",
  ref: "FEATURE-COUPONS",
  export: "not_applicable",
  erasure: "not_applicable",
});

const COLUMNS = {
  coupon: [
    "id",
    "code",
    "type",
    "basis_points",
    "scope",
    "allow_sale_items",
    "active",
    "starts_at",
    "ends_at",
    "total_limit",
    "per_customer_limit",
    "revision",
    "deleted_at",
    "created_at",
    "updated_at",
  ],
  coupon_currency: ["coupon_id", "currency", "fixed_amount", "minimum_subtotal"],
  coupon_category: ["coupon_id", "category_id"],
  coupon_product: ["coupon_id", "product_id"],
  coupon_variant: ["coupon_id", "variant_id"],
} as const;

/**
 * Every column of the coupons tables, classified (ADR 0033, ADR 0049 E3). The API merges it with the core inventory at
 * startup; `inventory.spec.ts` checks it against the Drizzle schema.
 */
export const personalDataInventory: PersonalDataInventory = Object.freeze(
  Object.fromEntries(
    Object.entries(COLUMNS).map(([table, columns]) => [
      table,
      Object.freeze(Object.fromEntries(columns.map((column) => [column, CAMPAIGN_CONFIGURATION]))),
    ]),
  ),
);
