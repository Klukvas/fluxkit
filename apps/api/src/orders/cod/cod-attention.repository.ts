import { Injectable } from "@nestjs/common";
import { and, asc, count, eq, gt, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import type { DbExecutor, Transaction } from "../../common/transaction.js";
import { codAttention, salesOrder, shipment } from "../../database/schema/index.js";
import { CLOSED_SHIPMENT_SQL } from "./closed-shipment.js";

export type CodAttentionRow = typeof codAttention.$inferSelect;

/** The attention codes (CHECK `cod_attention_code_check`, ADR 0063 §10). */
export const COD_ATTENTION_CODES = Object.freeze([
  "partial_payout",
  "payout_after_closure",
  "cod_amount_unconfirmed",
  "waybill_cancelled_after_dispatch",
  "stale_carrier_answer",
  "waybill_returned_before_dispatch",
] as const);

export type CodAttentionCode = (typeof COD_ATTENTION_CODES)[number];

/** A new item: a payout code names the payout (reference and amount), a carrier code names the shipment. */
export interface NewCodAttention {
  readonly orderId: string;
  readonly code: CodAttentionCode;
  readonly shipmentId: string | null;
  readonly payoutReference: string | null;
  readonly amount: number | null;
  readonly currency: string | null;
}

/** An open item with the number of its order, for the attention list. */
export interface OpenCodAttentionRow extends CodAttentionRow {
  readonly orderNumber: string;
}

/** A COD order listed by its dispatch deadline (derived, ADRs 0063 and 0066). */
export interface DispatchDeadlineRow {
  readonly orderId: string;
  readonly orderNumber: string;
  readonly expiresAt: Date;
}

const LIVE_WAYBILL_OF_ORDER = sql`exists (select 1 from ${shipment}
  where ${shipment.orderId} = ${salesOrder.id}
    and (${shipment.operation} is not null or not ${CLOSED_SHIPMENT_SQL}))`;

/** A COD shipment whose carrier operation claim has been open too long (derived, ADR 0063 §6): someone has to act. */
export interface OverdueClaimRow {
  readonly orderId: string;
  readonly orderNumber: string;
  readonly shipmentId: string;
  readonly operation: string;
  readonly claimedAt: Date;
}

/**
 * The `cod_attention` table (ADR 0063 §10). At most one OPEN item per (order, code, payout reference, shipment): the
 * partial unique index `cod_attention_open_key` makes a retry or replay find the open item instead of adding one, so
 * `insertOpen` is idempotent (`ON CONFLICT DO NOTHING` without a target, so it keeps working when that key gains a
 * column, such as the amount of a payout item; the only other unique key is the random primary key). Resolved items
 * are kept for history. A payout item always names the order's pinned shipment (`cod_shipment_id`).
 */
@Injectable()
export class CodAttentionRepository {
  /** `true` when a new item was written, `false` when the same item is already open. */
  async insertOpen(db: DbExecutor, item: NewCodAttention): Promise<boolean> {
    const result = await db.execute(sql`
      insert into ${codAttention} (order_id, shipment_id, code, payout_reference, amount, currency)
      values (${item.orderId}, ${item.shipmentId}, ${item.code}, ${item.payoutReference}, ${item.amount},
              ${item.currency})
      on conflict do nothing`);
    return (result.rowCount ?? 0) === 1;
  }

  async listOfOrders(db: DbExecutor, orderIds: readonly string[]): Promise<CodAttentionRow[]> {
    if (orderIds.length === 0) {
      return [];
    }
    return db
      .select()
      .from(codAttention)
      .where(inArray(codAttention.orderId, [...orderIds]))
      .orderBy(asc(codAttention.orderId), asc(codAttention.createdAt), asc(codAttention.id));
  }

  /** The item of the order, locked (the order row is locked first by the caller). */
  async lockOfOrder(
    tx: Transaction,
    orderId: string,
    attentionId: string,
  ): Promise<CodAttentionRow | undefined> {
    const [row] = await tx
      .select()
      .from(codAttention)
      .where(and(eq(codAttention.orderId, orderId), eq(codAttention.id, attentionId)))
      .for("update");
    return row;
  }

  async resolve(
    tx: Transaction,
    attentionId: string,
    resolution: { readonly by: string | null; readonly note: string },
  ): Promise<CodAttentionRow> {
    const [row] = await tx
      .update(codAttention)
      .set({
        // The admin user is stored only while it exists (the foreign key's SET NULL leaves the same NULL later).
        resolvedBy: sql`(select id from admin_user where id = ${resolution.by}::uuid)`,
        resolutionNote: resolution.note,
        // The database clock that wrote created_at, so the CHECK resolved_at >= created_at holds whatever the API's clock.
        resolvedAt: sql`greatest(now(), ${codAttention.createdAt})`,
      })
      .where(eq(codAttention.id, attentionId))
      .returning();
    if (row === undefined) {
      throw new Error("A resolved COD attention item was not returned.");
    }
    return row;
  }

  /** Open items, oldest first (`cod_attention_open_created_at_idx`), with their order numbers. */
  async listOpen(db: DbExecutor, limit: number, offset: number): Promise<OpenCodAttentionRow[]> {
    const rows = await db
      .select({ item: codAttention, orderNumber: salesOrder.number })
      .from(codAttention)
      .innerJoin(salesOrder, eq(salesOrder.id, codAttention.orderId))
      .where(isNull(codAttention.resolvedAt))
      .orderBy(asc(codAttention.createdAt), asc(codAttention.id))
      .limit(limit)
      .offset(offset);
    return rows.map((row) => ({ ...row.item, orderNumber: row.orderNumber }));
  }

  async countOpen(db: DbExecutor): Promise<number> {
    const [row] = await db
      .select({ total: count() })
      .from(codAttention)
      .where(isNull(codAttention.resolvedAt));
    return row?.total ?? 0;
  }

  /**
   * COD orders still awaiting dispatch past their deadline whose waybill is live or uncertain (open claim, or a shipment
   * that is neither cancelled nor failed): job 1 skips them (ADR 0063 §5), so a person has to act. Oldest deadline first.
   */
  async listPastDispatchDeadline(
    db: DbExecutor,
    now: Date,
    limit: number,
  ): Promise<DispatchDeadlineRow[]> {
    return db
      .select({
        orderId: salesOrder.id,
        orderNumber: salesOrder.number,
        expiresAt: salesOrder.expiresAt,
      })
      .from(salesOrder)
      .where(
        and(
          eq(salesOrder.status, "awaiting_payment"),
          eq(salesOrder.paymentMethod, "cod"),
          sql`${salesOrder.expiresAt} <= ${now}`,
          LIVE_WAYBILL_OF_ORDER,
        ),
      )
      .orderBy(asc(salesOrder.expiresAt), asc(salesOrder.id))
      .limit(limit);
  }

  /** Manual COD orders that can still record a cabinet waybill, oldest deadline first. */
  async listManualWaybillsNeeded(
    db: DbExecutor,
    now: Date,
    limit: number,
  ): Promise<DispatchDeadlineRow[]> {
    return db
      .select({
        orderId: salesOrder.id,
        orderNumber: salesOrder.number,
        expiresAt: salesOrder.expiresAt,
      })
      .from(salesOrder)
      .where(
        and(
          eq(salesOrder.status, "awaiting_payment"),
          eq(salesOrder.paymentMethod, "cod"),
          eq(salesOrder.codCollection, "manual"),
          gt(salesOrder.expiresAt, now),
          sql`not ${LIVE_WAYBILL_OF_ORDER}`,
        ),
      )
      .orderBy(asc(salesOrder.expiresAt), asc(salesOrder.id))
      .limit(limit);
  }

  /**
   * COD shipments whose open operation claim (create or cancel) was taken at or before `claimedBefore`, oldest claim
   * first. Reads `shipment_operation_claimed_at_idx` (partial, `operation IS NOT NULL`); only COD shipments carry a claim
   * (CHECK `shipment_operation_cod_check`). Elapsed time is not evidence: the list only tells a person to look.
   */
  async listOverdueClaims(
    db: DbExecutor,
    claimedBefore: Date,
    limit: number,
  ): Promise<OverdueClaimRow[]> {
    const rows = await db
      .select({
        orderId: shipment.orderId,
        orderNumber: salesOrder.number,
        shipmentId: shipment.id,
        operation: shipment.operation,
        claimedAt: shipment.operationClaimedAt,
      })
      .from(shipment)
      .innerJoin(salesOrder, eq(salesOrder.id, shipment.orderId))
      .where(and(isNotNull(shipment.operation), lte(shipment.operationClaimedAt, claimedBefore)))
      .orderBy(asc(shipment.operationClaimedAt), asc(shipment.id))
      .limit(limit);
    return rows.map((row) => {
      if (row.operation === null || row.claimedAt === null) {
        // CHECK shipment_operation_claim_check: an operation always has its claim time.
        throw new Error(`Shipment ${row.shipmentId} has an operation without a claim time.`);
      }
      return { ...row, operation: row.operation, claimedAt: row.claimedAt };
    });
  }
}
