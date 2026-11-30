import { Injectable } from "@nestjs/common";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { DbExecutor, Transaction } from "../../common/transaction.js";
import { codPayout, inventoryLevel, reservation, shipment } from "../../database/schema/index.js";
import type { OrderReservationRow, ShipmentRow } from "../orders.repository.js";

export type CodPayoutRow = typeof codPayout.$inferSelect;
export type NewCodPayout = typeof codPayout.$inferInsert;

/**
 * The shipment statuses that no longer hold a waybill the carrier may act on (ADR 0029, owner answer 9). Every other
 * status (also `pending` and `unknown`) is a live or uncertain waybill of the order (ADR 0063 §5).
 */
export const CLOSED_SHIPMENT_STATUSES = Object.freeze(["cancelled", "failed"] as const);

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
   * Whether the order has an open carrier operation claim or a live or uncertain waybill (any shipment that is neither
   * cancelled nor failed). Read under the order lock: every writer of a COD shipment's claim and status locks the order
   * first (ADR 0063 §6), so the answer holds until this transaction ends.
   */
  async hasLiveWaybillWork(db: DbExecutor, orderId: string): Promise<boolean> {
    const result = await db.execute<{ live: boolean }>(sql`
      select exists (
        select 1 from ${shipment}
        where ${shipment.orderId} = ${orderId}
          and (${shipment.operation} is not null
               or ${shipment.status} not in (${sql.join(
                 CLOSED_SHIPMENT_STATUSES.map((status) => sql`${status}`),
                 sql`, `,
               )}))
      ) as live`);
    return result.rows[0]?.live === true;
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

  /**
   * Clears the expiry holds of an order's reservations before a dispatch commits them (CHECK `expiry_held => active`, ADR
   * 0063 §5). Takes the level rows `FOR UPDATE` sorted by (variant, location), then updates the reservation rows: the
   * same order as every reservation batch, so it cannot deadlock with the sweep (level -> reservation). The dispatch's
   * commit takes the same level locks again (a no-op). Runs in the transition's savepoint: a refused dispatch puts
   * every hold back. TODO(fluxkit): ADR 0063: move into `ReservationsService` once it owns clearing the holds.
   */
  async clearExpiryHolds(
    tx: Transaction,
    reservations: readonly OrderReservationRow[],
  ): Promise<void> {
    if (reservations.length === 0) {
      return;
    }
    const pairs = [
      ...new Map(
        reservations.map((entry) => [`${entry.variantId}:${entry.locationId}`, entry]),
      ).values(),
    ];
    await tx
      .select({ variantId: inventoryLevel.variantId })
      .from(inventoryLevel)
      .where(
        sql`(${inventoryLevel.variantId}, ${inventoryLevel.locationId}) in (${sql.join(
          pairs.map((entry) => sql`(${entry.variantId}::uuid, ${entry.locationId}::uuid)`),
          sql`, `,
        )})`,
      )
      .orderBy(asc(inventoryLevel.variantId), asc(inventoryLevel.locationId))
      .for("update");
    await tx
      .update(reservation)
      .set({ expiryHeld: false })
      .where(
        and(
          inArray(
            reservation.id,
            reservations.map((entry) => entry.reservationId),
          ),
          eq(reservation.expiryHeld, true),
        ),
      );
  }
}
