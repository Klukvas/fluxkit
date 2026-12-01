import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { adminUser } from "./admin-auth.js";
import { salesOrder } from "./orders.js";
import { shipment } from "./shipping.js";

/**
 * Cash on delivery (ADR 0063 §4 and §10, migration 0029). Same naming conventions as `orders.ts` and `shipping.ts`.
 *
 * The triggers live in the hand-written part of `0029_cash_on_delivery.sql` (drizzle-kit does not model triggers; a
 * CHECK cannot read another table): a `cod_payout` row is admitted only for a COD order and only with that order's
 * total, currency and pinned shipment; a written row is never updated; and an order with a payout line keeps its
 * `payment_method` and `cod_shipment_id`.
 *
 * The shipment of a payout or an attention item belongs to the same order: the composite foreign keys point at
 * `shipment (order_id, id)`. RESTRICT everywhere: a COD order, its pinned shipment and their settlement record are
 * accounting history.
 */

const MAX_AMOUNT = 1_000_000_000_000;
const CODE_PATTERN = "^[a-z][a-z0-9_]{0,63}$";
const CURRENCY_PATTERN = "^[A-Z]{3}$";
const CARRIER_REFERENCE_PATTERN = "^[A-Za-z0-9_-]{1,64}$";
const PAYOUT_REFERENCE_MAX_LENGTH = 128;
const RESOLUTION_NOTE_MAX_LENGTH = 500;
const PAYOUT_ATTENTION_CODE_LIST = "'partial_payout', 'payout_after_closure'";
const SHIPMENT_ATTENTION_CODE_LIST =
  "'cod_amount_unconfirmed', 'waybill_cancelled_after_dispatch', 'stale_carrier_answer', 'waybill_returned_before_dispatch'";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
// Minor units. bigint as number is exact: the CHECKs keep every value below 2^53.
const money = (name: string) => bigint(name, { mode: "number" });

/**
 * A canonical payout reference (ADR 0063 §4, Refinements): 1 to 128 characters without surrounding spaces. The character
 * rule (visible characters, NFC) belongs to core and the API, which canonicalise it before the write.
 */
function payoutReferenceCheck(column: AnyPgColumn) {
  return sql`char_length(${column}) BETWEEN 1 AND ${sql.raw(`${PAYOUT_REFERENCE_MAX_LENGTH}`)} AND ${column} = btrim(${column})`;
}

/**
 * The settlement line of one COD order (ADR 0063 §4): written in the transaction that moves the order from
 * `fulfilled_unpaid` to `fulfilled`. `carrier` and `waybill` are copied from the order's pinned shipment. One waybill
 * settles one order; one payout reference (a carrier batch) may cover several waybills.
 */
export const codPayout = pgTable(
  "cod_payout",
  {
    id: id(),
    orderId: uuid("order_id").notNull(),
    shipmentId: uuid("shipment_id").notNull(),
    // shipment.provider_code and shipment.tracking_number of the pinned shipment.
    carrier: text("carrier").notNull(),
    waybill: text("waybill").notNull(),
    payoutReference: text("payout_reference").notNull(),
    // What the carrier collected (the order total) and, when known, what it paid out after its fee.
    grossAmount: money("gross_amount").notNull(),
    netAmount: money("net_amount"),
    currency: text("currency").notNull(),
    // SET NULL when the admin user is deleted.
    createdBy: uuid("created_by"),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: "cod_payout_order_id_fkey",
      columns: [t.orderId],
      foreignColumns: [salesOrder.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "cod_payout_order_id_shipment_id_fkey",
      columns: [t.orderId, t.shipmentId],
      foreignColumns: [shipment.orderId, shipment.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "cod_payout_created_by_fkey",
      columns: [t.createdBy],
      foreignColumns: [adminUser.id],
    }).onDelete("set null"),
    unique("cod_payout_order_id_key").on(t.orderId),
    unique("cod_payout_carrier_waybill_key").on(t.carrier, t.waybill),
    check("cod_payout_carrier_check", sql`${t.carrier} ~ ${sql.raw(`'${CODE_PATTERN}'`)}`),
    check(
      "cod_payout_waybill_check",
      sql`${t.waybill} ~ ${sql.raw(`'${CARRIER_REFERENCE_PATTERN}'`)}`,
    ),
    check("cod_payout_payout_reference_check", payoutReferenceCheck(t.payoutReference)),
    check(
      "cod_payout_gross_amount_check",
      sql`${t.grossAmount} > 0 AND ${t.grossAmount} <= ${sql.raw(`${MAX_AMOUNT}`)}`,
    ),
    check(
      "cod_payout_net_amount_check",
      sql`${t.netAmount} IS NULL OR (${t.netAmount} >= 0 AND ${t.netAmount} <= ${t.grossAmount})`,
    ),
    check("cod_payout_currency_check", sql`${t.currency} ~ ${sql.raw(`'${CURRENCY_PATTERN}'`)}`),
    index("cod_payout_created_by_idx").on(t.createdBy),
  ],
);

/**
 * COD work for an admin (ADR 0063 §3, §6, §8, §10): a payout that cannot settle the order (`partial_payout`,
 * `payout_after_closure`, with the reference and amount) or a carrier fact about the shipment that needs a person
 * (`cod_amount_unconfirmed`, `waybill_cancelled_after_dispatch`, `stale_carrier_answer`, `waybill_returned_before_dispatch`).
 * Resolved with a note, kept for history. At most one open item per order, code, payout reference and shipment: a retry
 * or replay finds the open item instead of adding one.
 */
export const codAttention = pgTable(
  "cod_attention",
  {
    id: id(),
    orderId: uuid("order_id").notNull(),
    shipmentId: uuid("shipment_id"),
    code: text("code").notNull(),
    payoutReference: text("payout_reference"),
    amount: money("amount"),
    currency: text("currency"),
    createdAt: createdAt(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    // SET NULL when the admin user is deleted; the resolution keeps its time and note.
    resolvedBy: uuid("resolved_by"),
    resolutionNote: text("resolution_note"),
  },
  (t) => [
    foreignKey({
      name: "cod_attention_order_id_fkey",
      columns: [t.orderId],
      foreignColumns: [salesOrder.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "cod_attention_order_id_shipment_id_fkey",
      columns: [t.orderId, t.shipmentId],
      foreignColumns: [shipment.orderId, shipment.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "cod_attention_resolved_by_fkey",
      columns: [t.resolvedBy],
      foreignColumns: [adminUser.id],
    }).onDelete("set null"),
    check(
      "cod_attention_code_check",
      sql`${t.code} IN (${sql.raw(PAYOUT_ATTENTION_CODE_LIST)}, ${sql.raw(SHIPMENT_ATTENTION_CODE_LIST)})`,
    ),
    // A payout item names the payout; a carrier item names the shipment.
    check(
      "cod_attention_subject_check",
      sql`(${t.code} NOT IN (${sql.raw(PAYOUT_ATTENTION_CODE_LIST)}) OR (${t.payoutReference} IS NOT NULL AND ${t.amount} IS NOT NULL)) AND (${t.code} NOT IN (${sql.raw(SHIPMENT_ATTENTION_CODE_LIST)}) OR ${t.shipmentId} IS NOT NULL)`,
    ),
    check(
      "cod_attention_payout_reference_check",
      sql`${t.payoutReference} IS NULL OR (${payoutReferenceCheck(t.payoutReference)})`,
    ),
    check(
      "cod_attention_amount_check",
      sql`(${t.amount} IS NULL) = (${t.currency} IS NULL) AND (${t.amount} IS NULL OR (${t.amount} > 0 AND ${t.amount} <= ${sql.raw(`${MAX_AMOUNT}`)})) AND (${t.currency} IS NULL OR ${t.currency} ~ ${sql.raw(`'${CURRENCY_PATTERN}'`)})`,
    ),
    check(
      "cod_attention_resolution_note_check",
      sql`${t.resolutionNote} IS NULL OR char_length(${t.resolutionNote}) BETWEEN 1 AND ${sql.raw(`${RESOLUTION_NOTE_MAX_LENGTH}`)}`,
    ),
    // Open: no resolution at all. Resolved: a time and a note (the admin may be deleted later, SET NULL).
    check(
      "cod_attention_resolution_check",
      sql`(${t.resolvedAt} IS NULL AND ${t.resolvedBy} IS NULL AND ${t.resolutionNote} IS NULL) OR (${t.resolvedAt} IS NOT NULL AND ${t.resolutionNote} IS NOT NULL AND ${t.resolvedAt} >= ${t.createdAt})`,
    ),
    // coalesce(): a NULL would make every open item distinct, so retries would duplicate it. The amount is part of the
    // key: a second payout of a different amount under the same reference is a new fact, not a replay (amounts are
    // positive, so -1 never collides).
    uniqueIndex("cod_attention_open_key")
      .on(
        t.orderId,
        t.code,
        sql`coalesce(${t.payoutReference}, '')`,
        sql`coalesce(${t.shipmentId}::text, '')`,
        sql`coalesce(${t.amount}, -1)`,
      )
      .where(sql`${t.resolvedAt} IS NULL`),
    index("cod_attention_order_id_created_at_idx").on(t.orderId, t.createdAt),
    // The attention list: open items, oldest first.
    index("cod_attention_open_created_at_idx")
      .on(t.createdAt)
      .where(sql`${t.resolvedAt} IS NULL`),
    index("cod_attention_resolved_by_idx").on(t.resolvedBy),
  ],
);
