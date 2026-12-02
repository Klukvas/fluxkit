import { Injectable } from "@nestjs/common";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { DbExecutor, Transaction } from "../../common/transaction.js";
import { codPayout, shipment } from "../../database/schema/index.js";
import type { ShipmentRow } from "../orders.repository.js";
import { CLOSED_SHIPMENT_SQL } from "./closed-shipment.js";

export type CodPayoutRow = typeof codPayout.$inferSelect;
export type NewCodPayout = typeof codPayout.$inferInsert;

/**
 * Queries of the cash-on-delivery side of the orders module (ADR 0063 §3, §4, §5). The orders module reads shipments
 * here instead of calling the shipping module, so the status writer (`OrdersService`) owns its own reads under its own
 * locks. Lock order (ADR 0063 §6): `sales_order` -> `shipment` -> inventory (level rows sorted, then reservations).
 * Every caller already holds the order row `FOR UPDATE`.
 */
@Injectable()
export class CodRepository {
  /** The shipments of a LOCKED order, oldest first, each locked `FOR UPDATE` (after the order: the COD lock order). */
  async lockShipmentsOfOrder(tx: Transaction, orderId: string): Promise<ShipmentRow[]> {
    return tx
      .select()
      .from(shipment)
      .where(eq(shipment.orderId, orderId))
      .orderBy(asc(shipment.createdAt), asc(shipment.id))
      .for("update");
  }

  /** One shipment of the order, locked; `undefined` when it is not one of the order's. */
  async lockShipmentOfOrder(
    tx: Transaction,
    orderId: string,
    shipmentId: string,
  ): Promise<ShipmentRow | undefined> {
    const [row] = await tx
      .select()
      .from(shipment)
      .where(and(eq(shipment.orderId, orderId), eq(shipment.id, shipmentId)))
      .for("update");
    return row;
  }

  /**
   * Whether the order has an open carrier operation claim or a live or uncertain waybill: a shipment that is not closed
   * (`isClosedShipment`: cancelled, failed, or a COD waybill that came back as `returned`; `returning` is still live,
   * also `pending` and `unknown`). Read under the order lock: every writer of a COD shipment's claim and status locks the
   * order first (ADR 0063 §6), so the answer holds until this transaction ends.
   */
  async hasLiveWaybillWork(db: DbExecutor, orderId: string): Promise<boolean> {
    const result = await db.execute<{ live: boolean }>(sql`
      select exists (
        select 1 from ${shipment}
        where ${shipment.orderId} = ${orderId}
          and (${shipment.operation} is not null or not ${CLOSED_SHIPMENT_SQL})
      ) as live`);
    return result.rows[0]?.live === true;
  }

  /** The caller holds the lock on the pinned shipment. Do not invent a carrier status. */
  async stopManualTracking(tx: Transaction, shipmentId: string): Promise<void> {
    await tx
      .update(shipment)
      .set({ nextTrackAt: null })
      .where(and(eq(shipment.id, shipmentId), eq(shipment.origin, "manual")));
  }

  async findPayout(db: DbExecutor, orderId: string): Promise<CodPayoutRow | undefined> {
    const [row] = await db.select().from(codPayout).where(eq(codPayout.orderId, orderId));
    return row;
  }

  async listPayouts(db: DbExecutor, orderIds: readonly string[]): Promise<CodPayoutRow[]> {
    if (orderIds.length === 0) {
      return [];
    }
    return db
      .select()
      .from(codPayout)
      .where(inArray(codPayout.orderId, [...orderIds]));
  }

  /** `createdBy` is stored only while that admin user exists (the foreign key's SET NULL leaves the same NULL later). */
  async insertPayout(
    tx: Transaction,
    values: Omit<NewCodPayout, "createdBy">,
    createdBy: string | null,
  ): Promise<CodPayoutRow> {
    const [row] = await tx
      .insert(codPayout)
      .values({
        ...values,
        createdBy: sql`(select id from admin_user where id = ${createdBy}::uuid)`,
      })
      .returning();
    if (row === undefined) {
      throw new Error("An inserted COD payout was not returned.");
    }
    return row;
  }
}
