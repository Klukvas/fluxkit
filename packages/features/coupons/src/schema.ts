import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

/*
 * The coupons feature's tables (discounts plan 7, "Feature table"): campaign configuration only, no customer, cart,
 * order or use data (core order history counts the uses). Row-local CHECKs only, no deferred triggers: what spans rows
 * (a fixed amount in every currency, minimum coverage, one scope's target set, at most 100 targets) is the definition
 * rules' job (`definition.ts`), checked by the admin writer under the parent lock and again by the adjuster.
 *
 * Target tables have NO foreign key to the catalog (plan 3 "Targets", review F1): a deleted category, product or
 * variant leaves its UUID behind as a target that never matches, and the catalog can always delete it.
 *
 * The limits mirror packages/core (MAX_AMOUNT, BASIS_POINTS_PER_UNIT) and `code.ts`; `migration.spec.ts` compares them.
 */

export const COUPON_CODE_SQL_PATTERN = "^[A-Z0-9][A-Z0-9_-]{2,31}$";
const CURRENCY_PATTERN = "^[A-Z]{3}$";
export const SQL_MAX_AMOUNT = 1_000_000_000_000;
export const SQL_BASIS_POINTS_PER_UNIT = 10_000;

const money = (name: string) => bigint(name, { mode: "number" });

export const coupon = pgTable(
  "coupon",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Normalized (ASCII upper case); unique for ever, a soft-deleted code stays reserved.
    code: text("code").notNull(),
    type: text("type").notNull(),
    basisPoints: integer("basis_points"),
    scope: text("scope").notNull(),
    allowSaleItems: boolean("allow_sale_items").notNull().default(false),
    active: boolean("active").notNull().default(false),
    // Half-open [starts_at, ends_at), UTC.
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    totalLimit: integer("total_limit"),
    perCustomerLimit: integer("per_customer_limit"),
    revision: integer("revision").notNull().default(1),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("coupon_code_key").on(t.code),
    check("coupon_code_check", sql`${t.code} ~ ${sql.raw(`'${COUPON_CODE_SQL_PATTERN}'`)}`),
    check("coupon_type_check", sql`${t.type} IN ('percentage', 'fixed', 'free_shipping')`),
    check("coupon_scope_check", sql`${t.scope} IN ('order', 'category', 'product', 'variant')`),
    // Basis points iff percentage. IS NOT NULL matters: a CHECK that evaluates to NULL passes.
    check(
      "coupon_basis_points_check",
      sql`(${t.type} = 'percentage' AND ${t.basisPoints} IS NOT NULL AND ${t.basisPoints} BETWEEN 1 AND ${sql.raw(`${SQL_BASIS_POINTS_PER_UNIT}`)})
        OR (${t.type} <> 'percentage' AND ${t.basisPoints} IS NULL)`,
    ),
    check(
      "coupon_free_shipping_scope_check",
      sql`${t.type} <> 'free_shipping' OR ${t.scope} = 'order'`,
    ),
    check(
      "coupon_dates_check",
      sql`${t.startsAt} IS NULL OR ${t.endsAt} IS NULL OR ${t.startsAt} < ${t.endsAt}`,
    ),
    check("coupon_total_limit_check", sql`${t.totalLimit} IS NULL OR ${t.totalLimit} > 0`),
    check(
      "coupon_per_customer_limit_check",
      sql`${t.perCustomerLimit} IS NULL OR ${t.perCustomerLimit} > 0`,
    ),
    check("coupon_revision_check", sql`${t.revision} > 0`),
    check("coupon_deleted_inactive_check", sql`${t.deletedAt} IS NULL OR NOT ${t.active}`),
    // The admin list, most recently changed first (plan 9).
    index("coupon_updated_at_id_idx").on(t.updatedAt.desc(), t.id.desc()),
  ],
);

export const couponCurrency = pgTable(
  "coupon_currency",
  {
    couponId: uuid("coupon_id").notNull(),
    currency: text("currency").notNull(),
    // Fixed type only: the amount off in this currency's minor units.
    fixedAmount: money("fixed_amount"),
    // The minimum eligible pre-discount merchandise subtotal; a row restricts the currencies a code is offered in.
    minimumSubtotal: money("minimum_subtotal"),
  },
  (t) => [
    primaryKey({ name: "coupon_currency_pkey", columns: [t.couponId, t.currency] }),
    foreignKey({
      name: "coupon_currency_coupon_id_fkey",
      columns: [t.couponId],
      foreignColumns: [coupon.id],
    }).onDelete("cascade"),
    check(
      "coupon_currency_currency_check",
      sql`${t.currency} ~ ${sql.raw(`'${CURRENCY_PATTERN}'`)}`,
    ),
    check(
      "coupon_currency_terms_check",
      sql`${t.fixedAmount} IS NOT NULL OR ${t.minimumSubtotal} IS NOT NULL`,
    ),
    check(
      "coupon_currency_fixed_amount_check",
      sql`${t.fixedAmount} IS NULL OR ${t.fixedAmount} BETWEEN 1 AND ${sql.raw(`${SQL_MAX_AMOUNT}`)}`,
    ),
    check(
      "coupon_currency_minimum_subtotal_check",
      sql`${t.minimumSubtotal} IS NULL OR ${t.minimumSubtotal} BETWEEN 0 AND ${sql.raw(`${SQL_MAX_AMOUNT}`)}`,
    ),
  ],
);

/** A target table: the parent's cascade only, no catalog foreign key; the reverse index finds the codes of a target. */
function targetTable(
  name: "coupon_category" | "coupon_product" | "coupon_variant",
  column: string,
) {
  return pgTable(
    name,
    {
      couponId: uuid("coupon_id").notNull(),
      targetId: uuid(column).notNull(),
    },
    (t) => [
      primaryKey({ name: `${name}_pkey`, columns: [t.couponId, t.targetId] }),
      foreignKey({
        name: `${name}_coupon_id_fkey`,
        columns: [t.couponId],
        foreignColumns: [coupon.id],
      }).onDelete("cascade"),
      index(`${name}_${column}_idx`).on(t.targetId),
    ],
  );
}

export const couponCategory = targetTable("coupon_category", "category_id");
export const couponProduct = targetTable("coupon_product", "product_id");
export const couponVariant = targetTable("coupon_variant", "variant_id");

export const COUPON_TABLES = [
  coupon,
  couponCurrency,
  couponCategory,
  couponProduct,
  couponVariant,
] as const;

export type CouponRow = typeof coupon.$inferSelect;
export type CouponCurrencyRow = typeof couponCurrency.$inferSelect;
