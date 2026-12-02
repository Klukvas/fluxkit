import type { CodMode } from "@fluxkit/core";
import { expect } from "vitest";
import type { ProblemBody } from "../common/problem.filter.js";
import { withTransaction } from "../common/transaction.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { ReservationsService } from "../inventory/reservations/reservations.service.js";
import type { RunningApp } from "./app.js";
import type { PlaceLine, PlacedForAdmin } from "./admin-orders-world.js";
import { http, type HttpResult } from "./http.js";
import type { PlacedKind, ShipmentAnswer, ShipmentWorld } from "./shipment-world.js";

/** TEST ONLY. The COD side of the shipment specs (ADR 0063 §5, §6, §8), on top of `ShipmentWorld`. */

/** The COD dispatch deadline the specs place orders with (ADR 0063 §5: `ORDER_COD_DISPATCH_TTL_HOURS` default 72). */
export const COD_DEADLINE_HOURS = 72;
/** The reservation grace after the order deadline (core `reservationExpiresAt`). */
const RESERVATION_GRACE_MS = 10 * 60_000;
const HOUR = 3_600_000;

export interface CodShipmentRow {
  id: string;
  status: string;
  operation: string | null;
  operation_token: string | null;
  operation_claimed_at: Date | null;
  cod_amount: string | null;
  cod_currency: string | null;
  cod_confirmed_amount: string | null;
  cod_confirmed_currency: string | null;
  tracking_number: string | null;
}

export interface AttentionRow {
  code: string;
  shipment_id: string | null;
  resolved_at: Date | null;
}

/**
 * TEST ONLY. COD helpers for a `ShipmentWorld`. The shipment specs do not need the COD checkout (ADR 0063 step 4,
 * covered by the checkout specs and its own config), so `place` places a normal guest order and turns it into an
 * awaiting COD order the way placement does (the method, the dispatch deadline, the reservations' expiry). `dispatch` stands in for the COD dispatch of the orders side (commit every
 * reservation through `ReservationsService`, then `fulfilled_unpaid` pinned to the shipment); `cleanup` releases attention
 * rows and pinned shipments before `ShipmentWorld.stop` (the order fixtures do it too; settled orders are never cleaned).
 */
export class CodShipments {
  private readonly orderIds = new Set<string>();

  constructor(private readonly world: ShipmentWorld) {}

  /** An awaiting COD order of `kind`, deadline `COD_DEADLINE_HOURS` after now (the API clock). */
  async place(
    kind: PlacedKind = "pickup",
    lines?: PlaceLine[],
    codCollection: CodMode = "carrier",
  ): Promise<PlacedForAdmin> {
    const placed = await this.world.place(kind, lines);
    this.orderIds.add(placed.id);
    await this.setDeadline(
      placed.id,
      new Date(this.world.clock.now().getTime() + COD_DEADLINE_HOURS * HOUR),
    );
    await this.world.pool.query(
      "update sales_order set payment_method = 'cod', cod_collection = $2 where id = $1",
      [placed.id, codCollection],
    );
    return placed;
  }

  /** Moves the order's dispatch deadline (and its reservations' expiry, plus the grace) to `deadline`. */
  async setDeadline(orderId: string, deadline: Date): Promise<void> {
    await this.world.pool.query(
      "update sales_order set expires_at = greatest($2::timestamptz, placed_at + interval '1 second') where id = $1",
      [orderId, deadline],
    );
    await this.world.pool.query(
      `update reservation set expires_at = $2
         where id in (select r.reservation_id from order_item_reservation r
                        join order_item i on i.id = r.order_item_id where i.order_id = $1)`,
      [orderId, new Date(deadline.getTime() + RESERVATION_GRACE_MS)],
    );
  }

  /** Puts the order's dispatch deadline behind the API clock (one second after placement, then one minute later). */
  async passDeadline(orderId: string): Promise<void> {
    const placed = await this.world.pool.query<{ placed_at: Date }>(
      "select placed_at from sales_order where id = $1",
      [orderId],
    );
    const placedAt = placed.rows[0]?.placed_at;
    if (placedAt === undefined) throw new Error("no order row");
    await this.setDeadline(orderId, new Date(placedAt.getTime() + 1_000));
    this.world.clock.advanceMinutes(1);
  }

  async shipment(shipmentId: string): Promise<CodShipmentRow> {
    const result = await this.world.pool.query<CodShipmentRow>(
      `select id, status, operation, operation_token, operation_claimed_at, cod_amount, cod_currency,
              cod_confirmed_amount, cod_confirmed_currency, tracking_number
         from shipment where id = $1`,
      [shipmentId],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error("no shipment row");
    return row;
  }

  async onlyShipment(orderId: string): Promise<CodShipmentRow> {
    const rows = await this.world.shipmentRows(orderId);
    expect(rows).toHaveLength(1);
    return this.shipment(String(rows[0]?.["id"]));
  }

  /** `{status, held}` of every reservation of the order, in a stable order. */
  async reservations(orderId: string): Promise<{ status: string; held: boolean }[]> {
    const result = await this.world.pool.query<{ status: string; held: boolean }>(
      `select res.status, res.expiry_held as held
         from order_item_reservation r
         join order_item i on i.id = r.order_item_id
         join reservation res on res.id = r.reservation_id
        where i.order_id = $1 order by res.id`,
      [orderId],
    );
    return result.rows;
  }

  async orderStatus(orderId: string): Promise<string> {
    const result = await this.world.pool.query<{ status: string }>(
      "select status from sales_order where id = $1",
      [orderId],
    );
    return result.rows[0]?.status ?? "missing";
  }

  async attention(orderId: string): Promise<AttentionRow[]> {
    const result = await this.world.pool.query<AttentionRow>(
      "select code, shipment_id, resolved_at from cod_attention where order_id = $1 order by created_at, id",
      [orderId],
    );
    return result.rows;
  }

  async journalReasons(shipmentId: string): Promise<(string | null)[]> {
    const result = await this.world.pool.query<{ reason: string | null }>(
      "select reason from shipment_status_change where shipment_id = $1 order by created_at, id",
      [shipmentId],
    );
    return result.rows.map((row) => row.reason);
  }

  confirmAbsent(
    orderId: string,
    shipmentId: string,
    body: unknown = { reason: "The carrier has no such waybill (checked by phone)." },
    running: RunningApp = this.world.orders.owner,
  ): Promise<HttpResult<ShipmentAnswer & ProblemBody>> {
    return http(
      running.baseUrl,
      "POST",
      `/admin/orders/${orderId}/shipments/${shipmentId}/confirm-absent`,
      { body },
    );
  }

  /** Stand-in for the COD dispatch (orders side, ADR 0063 §3): commit every reservation, then pin the shipment. */
  async dispatch(orderId: string, shipmentId: string): Promise<void> {
    const app = this.world.orders.owner.app;
    const reservations = app.get(ReservationsService, { strict: false });
    const database = app.get<Database>(DRIZZLE, { strict: false });
    const ids = await this.world.pool.query<{ id: string }>(
      `select r.reservation_id as id from order_item_reservation r
         join order_item i on i.id = r.order_item_id where i.order_id = $1`,
      [orderId],
    );
    await withTransaction(database, async (tx) => {
      const results = await reservations.commitManyIn(
        tx,
        ids.rows.map((row) => row.id),
      );
      expect(results.every((entry) => entry.result.ok)).toBe(true);
    });
    await this.world.pool.query(
      `update sales_order set status = 'fulfilled_unpaid', fulfilled_at = now(), cod_shipment_id = $2
        where id = $1`,
      [orderId, shipmentId],
    );
  }

  /** Before `ShipmentWorld.stop`: attention rows and pinned shipments RESTRICT the order fixtures' deletes. */
  async cleanup(): Promise<void> {
    const ids = [...this.orderIds];
    await this.world.pool.query("delete from cod_attention where order_id = any($1::uuid[])", [
      ids,
    ]);
    await this.world.pool.query(
      `update sales_order set status = 'cancelled', cod_shipment_id = null
        where id = any($1::uuid[]) and cod_shipment_id is not null`,
      [ids],
    );
  }
}
