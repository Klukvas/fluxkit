import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import type { RunningApp, StartAppOptions } from "./app.js";
import {
  AdminOrdersWorld,
  type DetailResult,
  type PlaceLine,
  type PlacedForAdmin,
} from "./admin-orders-world.js";
import { http, type HttpResult } from "./http.js";
import { levelOf, movementsOf, defaultLocationId } from "./inventory-fixtures.js";
import { changesOf, eventsOf, orderRow, reservationsOfOrder } from "./order-http.js";

/** TEST ONLY. Shared by the cash-on-delivery order specs (ADR 0063, PR3a step 3). */

/** A carrier code no provider registers: the COD order specs never call a carrier. */
export const COD_TEST_CARRIER = "cod_test_carrier";

export interface CodShipmentOptions {
  status?: string;
  /** The requested COD amount; default the order total. `null` makes a shipment without COD. */
  codAmount?: number | null;
  /** The carrier-confirmed amount; default the requested one. `null` means the carrier echoed nothing. */
  confirmedAmount?: number | null;
  operation?: "create" | "cancel" | null;
  trackingNumber?: string | null;
}

export interface CodAttentionForTest {
  code: string;
  shipment_id: string | null;
  payout_reference: string | null;
  amount: number | null;
  currency: string | null;
  resolved_at: Date | null;
  resolution_note: string | null;
}

export interface CodPayoutForTest {
  shipment_id: string;
  carrier: string;
  waybill: string;
  payout_reference: string;
  gross_amount: number;
  net_amount: number | null;
  currency: string;
  created_by: string | null;
}

/**
 * TEST ONLY. The admin order world with helpers for COD orders. The order specs do not need the COD checkout (step 4,
 * covered by the checkout specs and its own config), so a spec places an ordinary order and turns it into a COD order
 * with SQL (`cod`); the COD waybill is a shipment row written straight into the table (`waybill`), the way the shipping
 * side leaves it.
 */
export class CodWorld {
  private constructor(readonly orders: AdminOrdersWorld) {}

  static async start(options: StartAppOptions = {}): Promise<CodWorld> {
    return new CodWorld(await AdminOrdersWorld.start(options));
  }

  get pool() {
    return this.orders.pool;
  }

  get owner(): RunningApp {
    return this.orders.owner;
  }

  /** A COD order awaiting dispatch (placed through the real checkout, then switched to `cod`). */
  async cod(lines?: PlaceLine[]): Promise<PlacedForAdmin> {
    const placed = await this.orders.place(lines);
    await this.pool.query(
      "update sales_order set payment_method = 'cod', cod_collection = 'carrier' where id = $1",
      [placed.id],
    );
    return placed;
  }

  /** A shipment row of the order; by default a created COD waybill the carrier confirmed. Returns its id. */
  async waybill(placed: PlacedForAdmin, options: CodShipmentOptions = {}): Promise<string> {
    const codAmount = options.codAmount === undefined ? placed.total : options.codAmount;
    const confirmed = options.confirmedAmount === undefined ? codAmount : options.confirmedAmount;
    const operation = options.operation ?? null;
    const tracking =
      options.trackingNumber === undefined
        ? `TN${randomUUID().replaceAll("-", "").slice(0, 16)}`
        : options.trackingNumber;
    const result = await this.pool.query<{ id: string }>(
      `insert into shipment (order_id, provider_code, status, tracking_number, client_reference, declared_value_amount,
                             currency, payer, weight_grams, length_mm, width_mm, height_mm, cod_amount, cod_currency,
                             cod_confirmed_amount, cod_confirmed_currency, operation, operation_token,
                             operation_claimed_at)
       values ($1, $2, $3, $4, $5, 0, 'UAH', 'sender', 1000, 100, 100, 100, $6, $7, $8, $9, $10::text,
               case when $10::text is null then null else gen_random_uuid() end,
               case when $10::text is null then null else now() end)
       returning id`,
      [
        placed.id,
        COD_TEST_CARRIER,
        options.status ?? "created",
        tracking,
        placed.number,
        codAmount,
        codAmount === null ? null : "UAH",
        confirmed,
        confirmed === null ? null : "UAH",
        operation,
      ],
    );
    const id = result.rows[0]?.id;
    if (id === undefined) throw new Error("Test setup bug: the shipment was not inserted");
    return id;
  }

  /** A dispatched COD order (`fulfilled_unpaid`) on a confirmed waybill. */
  async dispatched(
    lines?: PlaceLine[],
    options?: CodShipmentOptions,
  ): Promise<PlacedForAdmin & { shipmentId: string }> {
    const placed = await this.cod(lines);
    const shipmentId = await this.waybill(placed, options);
    const result = await this.orders.fulfil(placed.id);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.body.status).toBe("fulfilled_unpaid");
    return { ...placed, shipmentId };
  }

  settle(id: string, body: unknown, running: RunningApp = this.owner) {
    return http<DetailResult>(running.baseUrl, "POST", `/admin/orders/${id}/cod-settlement`, {
      body,
    });
  }

  close(id: string, body: unknown, running: RunningApp = this.owner) {
    return http<DetailResult>(running.baseUrl, "POST", `/admin/orders/${id}/cod-closure`, { body });
  }

  resolve(
    id: string,
    attentionId: string,
    body: unknown,
    running: RunningApp = this.owner,
  ): Promise<HttpResult<DetailResult>> {
    return http<DetailResult>(
      running.baseUrl,
      "POST",
      `/admin/orders/${id}/cod-attention/${attentionId}/resolve`,
      { body },
    );
  }

  /** Puts the order's reservations on hold, as a COD waybill claim does (ADR 0063 §5). */
  async holdReservations(orderId: string): Promise<void> {
    await this.pool.query(
      `update reservation set expiry_held = true
        where id in (select l.reservation_id from order_item_reservation l
                       join order_item i on i.id = l.order_item_id where i.order_id = $1)`,
      [orderId],
    );
  }

  async attentionOf(orderId: string): Promise<CodAttentionForTest[]> {
    const result = await this.pool.query<CodAttentionForTest>(
      `select code, shipment_id, payout_reference, amount::int as amount, currency, resolved_at, resolution_note
         from cod_attention where order_id = $1 order by created_at, id`,
      [orderId],
    );
    return result.rows;
  }

  async payoutsOf(orderId: string): Promise<CodPayoutForTest[]> {
    const result = await this.pool.query<CodPayoutForTest>(
      `select shipment_id, carrier, waybill, payout_reference, gross_amount::int as gross_amount,
              net_amount::int as net_amount, currency, created_by
         from cod_payout where order_id = $1`,
      [orderId],
    );
    return result.rows;
  }

  /** Everything a COD action may change: order row, journal, events, reservations, stock, movements, payout, attention. */
  async snapshot(placed: PlacedForAdmin) {
    const mainId = await defaultLocationId(this.pool);
    const reservations = await this.pool.query<{ status: string; expiry_held: boolean }>(
      `select r.status, r.expiry_held from order_item_reservation l
         join order_item i on i.id = l.order_item_id join reservation r on r.id = l.reservation_id
        where i.order_id = $1 order by i.position, r.id`,
      [placed.id],
    );
    return {
      row: await orderRow(this.pool, placed.number),
      changes: await changesOf(this.pool, placed.id),
      events: (await eventsOf(this.pool, placed.id)).map((event) => event.type),
      reservations: reservations.rows,
      levels: await Promise.all(
        placed.lines.map((line) => levelOf(this.pool, line.variantId, mainId)),
      ),
      movements: await Promise.all(
        placed.lines.map(async (line) =>
          (await movementsOf(this.pool, line.variantId)).map((movement) => movement.kind),
        ),
      ),
      payouts: await this.payoutsOf(placed.id),
      attention: await this.attentionOf(placed.id),
    };
  }

  /** The order's reservations as stored (status only). */
  async reservationStatuses(orderId: string): Promise<string[]> {
    return (await reservationsOfOrder(this.pool, orderId)).map((entry) => entry.status);
  }

  async stop(): Promise<void> {
    await this.orders.stop();
  }
}
