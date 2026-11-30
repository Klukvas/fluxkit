import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { orderAdjustment, salesOrder } from "./orders.js";

/**
 * The discount snapshot of an order (discounts plan 7, migration 0028): what one code saved, written once at placement
 * by the API's single snapshot writer (`apps/api/src/pricing/discount-snapshot.writer.ts`), which also reconciles it with
 * the order's item and shipping allocations, its one negative discount adjustment and the header `discount_total`.
 * Core history: no foreign key to a feature table or to the catalog, so it survives a disabled or deleted feature.
 *
 * The hand-written part of `0028_order_discounts.sql` makes the rows immutable (UPDATE, DELETE and TRUNCATE are refused);
 * the order is RESTRICT, so an order with a snapshot is never deleted.
 *
 * The limits mirror packages/core: MAX_AMOUNT and BASIS_POINTS_PER_UNIT (pricing/limits), DISCOUNT_CODE_PATTERN
 * (pricing/discount-code) and CODE_PATTERN (catalog/limits, the source). The specs compare them.
 */

const MAX_AMOUNT = 1_000_000_000_000;
const BASIS_POINTS_PER_UNIT = 10_000;
const SOURCE_PATTERN = "^[a-z][a-z0-9_]{0,63}$";
const DISCOUNT_CODE_PATTERN = "^[A-Z0-9][A-Z0-9_-]{0,63}$";
const CURRENCY_PATTERN = "^[A-Z]{3}$";
const DISCOUNT_TYPE_LIST = "'percentage', 'fixed', 'free_shipping'";

const money = (name: string) => bigint(name, { mode: "number" });

export const orderDiscount = pgTable(
  "order_discount",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id").notNull(),
    // The order's one negative `discount` adjustment carrying this snapshot's savings.
    adjustmentId: uuid("adjustment_id").notNull(),
    // The feature that owned the definition (`PriceAdjuster` source) and the definition's id there. No foreign key.
    source: text("source").notNull(),
    sourceId: uuid("source_id").notNull(),
    revision: integer("revision").notNull(),
    // The normalized code the shopper used.
    code: text("code").notNull(),
    type: text("type").notNull(),
    currency: text("currency").notNull(),
    // The percentage in basis points; only for `percentage`.
    basisPoints: integer("basis_points"),
    // The configured fixed amount in the order currency; only for `fixed` (the savings may be capped below it).
    configuredAmount: money("configured_amount"),
    merchandiseAmount: money("merchandise_amount").notNull(),
    shippingAmount: money("shipping_amount").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "order_discount_order_id_fkey",
      columns: [t.orderId],
      foreignColumns: [salesOrder.id],
    }).onDelete("restrict"),
    // Same order on both sides: a snapshot can never name another order's adjustment.
    foreignKey({
      name: "order_discount_order_id_adjustment_id_fkey",
      columns: [t.orderId, t.adjustmentId],
      foreignColumns: [orderAdjustment.orderId, orderAdjustment.id],
    }).onDelete("restrict"),
    unique("order_discount_order_id_key").on(t.orderId),
    unique("order_discount_adjustment_id_key").on(t.adjustmentId),
    check("order_discount_source_check", sql`${t.source} ~ ${sql.raw(`'${SOURCE_PATTERN}'`)}`),
    check("order_discount_revision_check", sql`${t.revision} > 0`),
    check("order_discount_code_check", sql`${t.code} ~ ${sql.raw(`'${DISCOUNT_CODE_PATTERN}'`)}`),
    check("order_discount_type_check", sql`${t.type} IN (${sql.raw(DISCOUNT_TYPE_LIST)})`),
    check(
      "order_discount_currency_check",
      sql`${t.currency} ~ ${sql.raw(`'${CURRENCY_PATTERN}'`)}`,
    ),
    check(
      "order_discount_merchandise_amount_check",
      sql`${t.merchandiseAmount} >= 0 AND ${t.merchandiseAmount} <= ${sql.raw(`${MAX_AMOUNT}`)}`,
    ),
    check(
      "order_discount_shipping_amount_check",
      sql`${t.shippingAmount} >= 0 AND ${t.shippingAmount} <= ${sql.raw(`${MAX_AMOUNT}`)}`,
    ),
    // A snapshot exists only for a positive benefit (zero benefit writes none).
    check(
      "order_discount_total_check",
      sql`${t.merchandiseAmount} + ${t.shippingAmount} BETWEEN 1 AND ${sql.raw(`${MAX_AMOUNT}`)}`,
    ),
    // Each type carries exactly its own parameter, and saves on exactly its own kind: merchandise or shipping. The IS NOT
    // NULL matter: a comparison with NULL is NULL, and a CHECK that evaluates to NULL passes.
    check(
      "order_discount_type_parameters_check",
      sql`(${t.type} = 'percentage' AND ${t.basisPoints} IS NOT NULL AND ${t.basisPoints} BETWEEN 1 AND ${sql.raw(`${BASIS_POINTS_PER_UNIT}`)} AND ${t.configuredAmount} IS NULL AND ${t.merchandiseAmount} > 0 AND ${t.shippingAmount} = 0)
        OR (${t.type} = 'fixed' AND ${t.basisPoints} IS NULL AND ${t.configuredAmount} IS NOT NULL AND ${t.configuredAmount} BETWEEN 1 AND ${sql.raw(`${MAX_AMOUNT}`)} AND ${t.merchandiseAmount} BETWEEN 1 AND ${t.configuredAmount} AND ${t.shippingAmount} = 0)
        OR (${t.type} = 'free_shipping' AND ${t.basisPoints} IS NULL AND ${t.configuredAmount} IS NULL AND ${t.merchandiseAmount} = 0 AND ${t.shippingAmount} > 0)`,
    ),
    // Use counts per definition (plan 6.1 step 5) and reports by period.
    index("order_discount_source_source_id_order_id_idx").on(t.source, t.sourceId, t.orderId),
    index("order_discount_source_created_at_id_idx").on(t.source, t.createdAt, t.id),
  ],
);
