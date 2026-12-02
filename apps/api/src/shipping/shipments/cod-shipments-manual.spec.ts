import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PlacedForAdmin } from "../../test/admin-orders-world.js";
import { CodShipments } from "../../test/cod-shipment-world.js";
import { http } from "../../test/http.js";
import { ShipmentWorld, type ShipmentAnswer } from "../../test/shipment-world.js";
import { ShipmentTrackingService } from "./shipment-tracking.service.js";

const HOUR_MS = 3_600_000;

describe("Manual COD shipments (real Postgres)", () => {
  let world: ShipmentWorld;
  let cod: CodShipments;

  beforeAll(async () => {
    world = await ShipmentWorld.start();
    cod = new CodShipments(world);
  });

  beforeEach(() => {
    world.resetProviders();
    world.clock.advanceMinutes(1);
  });

  afterAll(async () => {
    await world.stop();
  });

  const place = () => cod.place("pickup", undefined, "manual");

  const bodyFor = (order: PlacedForAdmin, trackingNumber: string = randomUUID()) => ({
    trackingNumber,
    codAmount: { amount: order.total, currency: "UAH" },
  });

  const record = (
    order: PlacedForAdmin,
    body: unknown = bodyFor(order),
    running = world.orders.owner,
  ) =>
    http<ShipmentAnswer>(running.baseUrl, "POST", `/admin/orders/${order.id}/shipments/manual`, {
      body,
    });

  async function recorded(order: PlacedForAdmin, number = randomUUID()) {
    const result = await record(order, bodyFor(order, number));
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    return result.body;
  }

  async function expectRefused(order: PlacedForAdmin, rule: string, body?: unknown) {
    const result = await record(order, body);
    expect(result.status, JSON.stringify(result.body)).toBe(409);
    expect(result.body).toMatchObject({ code: "rule_violation", rule });
  }

  const totalCarrierCalls = () => Object.values(world.provider().calls).reduce((a, b) => a + b, 0);

  it("allows sender profile edits with an open cabinet waybill but not with an open API waybill", async () => {
    const manual = await recorded(await place());
    const save = (senderName: string) =>
      http(
        world.orders.owner.baseUrl,
        "PUT",
        `/admin/shipping/providers/${manual.providerCode}/settings`,
        {
          body: { settings: { senderName } },
        },
      );
    try {
      const saved = await save("Sender One");
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect(saved.body).toMatchObject({ settings: { senderName: "Sender One" } });
      const api = await world.created((await world.paid("pickup")).id);
      expect(api).toMatchObject({
        providerCode: manual.providerCode,
        origin: "api",
        status: "created",
      });
      const refused = await save("Sender Two");
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ rule: "shipping_profile_work_open" });
    } finally {
      await world.pool.query("delete from shipping_provider_setting where provider_code = $1", [
        manual.providerCode,
      ]);
    }
  });

  it("blocks API creation before any carrier call, then records the manual number with holds, its first journal entry, event and audit", async () => {
    const order = await place();
    const before = totalCarrierCalls();
    const api = await world.create(order.id);
    expect(api.status).toBe(409);
    expect(api.body).toMatchObject({ code: "rule_violation", rule: "cod_manual_waybill" });
    expect(await world.shipmentRows(order.id)).toEqual([]);
    expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: false }]);

    const entered = bodyFor(order);
    const result = await record(order, {
      ...entered,
      trackingNumber: `  ${entered.trackingNumber}  `,
    });
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    expect(result.body).toMatchObject({
      status: "created",
      origin: "manual",
      trackingNumber: entered.trackingNumber,
      cod: entered.codAmount,
      codConfirmed: entered.codAmount,
      operation: null,
      payer: "sender",
      declaredValue: null,
      weightGrams: null,
      lengthMm: null,
      widthMm: null,
      heightMm: null,
      seats: 1,
      nextTrackAt: new Date(world.clock.now().getTime() + 2 * HOUR_MS).toISOString(),
    });
    const id = result.body.id;
    expect(await world.shipmentRows(order.id)).toMatchObject([
      { id, provider_ref: null, operation_token: null },
    ]);
    expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: true }]);
    expect(await world.journal(id)).toEqual([
      {
        from_status: null,
        to_status: "created",
        carrier_status_code: null,
        actor_type: "admin",
        actor_admin_id: world.orders.ownerId,
      },
    ]);
    expect(await world.events(id)).toEqual([
      {
        type: "shipment.created",
        payload: {
          shipmentId: id,
          orderId: order.id,
          orderNumber: order.number,
          status: "created",
        },
      },
    ]);
    const audit = await world.pool.query(
      "select action, target_kind, detail from admin_audit_event where target_id = $1",
      [order.id],
    );
    expect(audit.rows).toContainEqual({
      action: "shipment.manual_recorded",
      target_kind: "order",
      detail: { shipmentId: id },
    });
    expect(totalCarrierCalls()).toBe(before);
  });

  it("requires a manual COD order awaiting dispatch before its deadline", async () => {
    await expectRefused(await world.place(), "not_cod_manual");
    await expectRefused(await cod.place(), "not_cod_manual");
    const cancelled = await place();
    expect((await world.orders.cancel(cancelled.id)).status).toBe(200);
    await expectRefused(cancelled, "cod_order_not_open");
    const late = await place();
    await cod.passDeadline(late.id);
    await expectRefused(late, "cod_dispatch_deadline_passed");
    expect(await world.shipmentRows(late.id)).toEqual([]);
  });

  it("requires the order-write permission and CSRF header, and returns 404 for an unknown order", async () => {
    const order = await place();
    const path = `/admin/orders/${order.id}/shipments/manual`;
    const body = bodyFor(order);
    expect((await http(world.orders.viewer.baseUrl, "POST", path, { body })).status).toBe(403);
    expect(
      (await http(world.orders.owner.baseUrl, "POST", path, { body, csrf: false })).status,
    ).toBe(403);
    expect((await record({ ...order, id: randomUUID() }, body)).status).toBe(404);
    expect(await world.shipmentRows(order.id)).toEqual([]);
  });

  it("validates the strict body and rejects a different amount or currency without writing a shipment or stock holds", async () => {
    const order = await place();
    const valid = bodyFor(order);
    for (const invalid of [
      { ...valid, extra: true },
      { ...valid, trackingNumber: "" },
      { ...valid, trackingNumber: "not a waybill" },
      { ...valid, trackingNumber: "x".repeat(65) },
      { ...valid, codAmount: { ...valid.codAmount, amount: 1.5 } },
      { ...valid, codAmount: { ...valid.codAmount, amount: -1 } },
      { ...valid, codAmount: { ...valid.codAmount, amount: 1_000_000_000_001 } },
      { ...valid, codAmount: { ...valid.codAmount, confirmed: true } },
    ]) {
      expect((await record(order, invalid)).status).toBe(400);
    }
    await expectRefused(order, "cod_amount_mismatch", {
      ...valid,
      codAmount: { amount: order.total - 1, currency: "UAH" },
    });
    await expectRefused(order, "cod_amount_mismatch", {
      ...valid,
      codAmount: { amount: order.total, currency: "USD" },
    });
    expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: false }]);
    expect(await world.shipmentRows(order.id)).toEqual([]);
  });

  it("refuses a second active shipment and a number already recorded for another order of the same provider", async () => {
    const first = await place();
    const { trackingNumber } = await recorded(first);
    await expectRefused(first, "shipment_exists");
    const second = await place();
    const duplicate = await record(second, bodyFor(second, trackingNumber ?? ""));
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe("conflict");
    expect(await world.shipmentRows(second.id)).toEqual([]);
    expect(await cod.reservations(second.id)).toEqual([{ status: "active", held: false }]);
  });

  it("rolls back the shipment on unavailable stock or a reservation that is no longer active", async () => {
    const backorder = await cod.place(
      "pickup",
      [{ onHand: 1, quantity: 2, allowBackorder: true }],
      "manual",
    );
    await expectRefused(backorder, "awaiting_stock");
    expect(await world.shipmentRows(backorder.id)).toEqual([]);
    expect(await cod.reservations(backorder.id)).toEqual([{ status: "active", held: false }]);

    const released = await place();
    await world.pool.query(
      `update reservation set status = 'expired' where id in (
         select link.reservation_id from order_item_reservation link
         join order_item item on item.id = link.order_item_id where item.order_id = $1
       )`,
      [released.id],
    );
    await expectRefused(released, "reservation_not_active");
    expect(await world.shipmentRows(released.id)).toEqual([]);
    expect(await cod.reservations(released.id)).toEqual([{ status: "expired", held: false }]);
  });

  it("serializes concurrent record requests on two API connections and records one event and audit entry", async () => {
    const order = await place();
    const holder = await world.pool.connect();
    let pending: ReturnType<typeof record>[] = [];
    try {
      await holder.query("begin");
      await holder.query("select id from sales_order where id = $1 for update", [order.id]);
      pending = [
        record(order, bodyFor(order)),
        record(order, bodyFor(order), world.orders.manager),
      ];
      await expect
        .poll(
          async () => {
            const waiting = await world.pool.query<{ count: number }>(
              `select count(*)::int as count from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'
                and query ilike '%sales_order%for update%'`,
            );
            return waiting.rows[0]?.count;
          },
          { timeout: 5_000 },
        )
        .toBe(2);
    } finally {
      try {
        await holder.query("rollback");
      } finally {
        holder.release();
        await Promise.allSettled(pending);
      }
    }
    const results = await Promise.all(pending);
    expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(results.find(({ status }) => status === 409)?.body.rule).toBe("shipment_exists");
    const { id } = await cod.onlyShipment(order.id);
    expect(await world.events(id)).toEqual([expect.objectContaining({ type: "shipment.created" })]);
    const audit = await world.pool.query(
      "select detail from admin_audit_event where target_id = $1 and action = 'shipment.manual_recorded'",
      [order.id],
    );
    expect(audit.rows).toEqual([{ detail: { shipmentId: id } }]);
  });

  it("lists actionable manual orders by deadline, restores a task on cancellation and drops it at expiry before the sweep", async () => {
    const later = await place();
    const sooner = await place();
    const carrier = await cod.place();
    const cancelled = await place();
    expect((await world.orders.cancel(cancelled.id)).status).toBe(200);
    const deadline = new Date(world.clock.now().getTime() + HOUR_MS);
    await cod.setDeadline(sooner.id, deadline);
    const cases = [later, sooner, carrier, cancelled].map(({ id }) => id);
    const tasks = async () => {
      const result = await http<{
        manualWaybillsNeeded: { orderId: string; orderNumber: string; expiresAt: string }[];
      }>(world.orders.owner.baseUrl, "GET", "/admin/cod-attention");
      expect(result.status).toBe(200);
      return result.body.manualWaybillsNeeded.filter(({ orderId }) => cases.includes(orderId));
    };
    expect((await tasks()).map(({ orderId }) => orderId)).toEqual([sooner.id, later.id]);
    expect((await tasks())[0]).toEqual({
      orderId: sooner.id,
      orderNumber: sooner.number,
      expiresAt: deadline.toISOString(),
    });
    const { id } = await recorded(sooner);
    expect((await tasks()).map(({ orderId }) => orderId)).toEqual([later.id]);
    expect((await world.action(sooner.id, id, "cancel")).status).toBe(200);
    expect((await tasks()).map(({ orderId }) => orderId)).toEqual([sooner.id, later.id]);
    world.clock.set(deadline);
    expect(await cod.orderStatus(sooner.id)).toBe("awaiting_payment");
    expect((await tasks()).map(({ orderId }) => orderId)).toEqual([later.id]);
  });

  it("never calls the carrier for label, reconcile, confirm-absent or cancel; cancel clears holds and allows another number", async () => {
    const order = await place();
    const { id } = await recorded(order);
    const before = totalCarrierCalls();
    const label = await world.label(order.id, id);
    expect(label.status).toBe(409);
    expect(await label.json()).toMatchObject({ rule: "label_not_available" });
    expect((await world.action(order.id, id, "reconcile")).body.rule).toBe("shipment_not_unknown");
    expect((await cod.confirmAbsent(order.id, id)).body.rule).toBe("no_open_operation");
    const cancelled = await world.action(order.id, id, "cancel");
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(cancelled.body).toMatchObject({ status: "cancelled", nextTrackAt: null });
    expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: false }]);
    const replacement = await recorded(order);
    expect(replacement.id).not.toBe(id);
    expect(totalCarrierCalls()).toBe(before);

    await cod.passDeadline(order.id);
    expect((await world.action(order.id, replacement.id, "cancel")).status).toBe(200);
    expect(await cod.orderStatus(order.id)).toBe("expired");
    expect(await cod.reservations(order.id)).toEqual([{ status: "released", held: false }]);
    expect(totalCarrierCalls()).toBe(before);
  });

  it("dispatches and settles a manual waybill, preserving its carrier and number on the payout", async () => {
    const order = await place();
    const shipment = await recorded(order);
    const dispatched = await world.orders.fulfil(order.id);
    expect(dispatched.status, JSON.stringify(dispatched.body)).toBe(200);
    expect(dispatched.body).toMatchObject({
      status: "fulfilled_unpaid",
      codShipmentId: shipment.id,
    });
    expect(await cod.reservations(order.id)).toEqual([{ status: "committed", held: false }]);
    expect((await world.action(order.id, shipment.id, "cancel")).body.rule).toBe("cod_dispatched");
    await expectRefused(order, "cod_order_not_open");
    const settled = await http(
      world.orders.owner.baseUrl,
      "POST",
      `/admin/orders/${order.id}/cod-settlement`,
      { body: { payoutReference: randomUUID(), gross: bodyFor(order).codAmount } },
    );
    expect(settled.status, JSON.stringify(settled.body)).toBe(200);
    expect(settled.body).toMatchObject({ status: "fulfilled", codCollection: "manual" });
    const tracking = world.orders.owner.app.get(ShipmentTrackingService);
    // A poll that started before the payout must not re-arm tracking once its answer arrives.
    const now = world.clock.now();
    expect(
      await tracking.applyAnswer(shipment.id, undefined, { type: "system" }, now),
    ).toMatchObject({
      applied: "gone",
    });
    expect(await tracking.applyFailure(shipment.id, now)).toMatchObject({ applied: "gone" });
    expect(await world.shipmentRows(order.id)).toMatchObject([
      { status: "created", next_track_at: null },
    ]);
    const line = await world.pool.query(
      "select carrier, waybill from cod_payout where order_id = $1",
      [order.id],
    );
    expect(line.rows).toEqual([
      { carrier: shipment.providerCode, waybill: shipment.trackingNumber },
    ]);
  });

  it("tracks a manual number without a provider reference and accepts carrier return evidence for closure", async () => {
    const order = await place();
    const number = randomUUID();
    const { id } = await recorded(order, number);

    const unknown = await world.action(order.id, id, "refresh");
    expect(unknown.status, JSON.stringify(unknown.body)).toBe(200);
    expect(unknown.body.status).toBe("created");
    expect(world.provider().trackRequests.at(-1)?.trackingNumbers).toEqual([number]);

    expect((await world.orders.fulfil(order.id)).status).toBe(200);
    const carrierRef = "carrier-cabinet-reference";
    world.provider().waybills.set(carrierRef, {
      created: {
        providerRef: carrierRef,
        trackingNumber: number,
        carrierCost: null,
        estimatedDeliveryDate: null,
      },
      clientReference: order.number,
      createdAt: world.clock.now(),
      status: "returned",
      carrierStatusCode: "TEST_RETURNED",
      carrierStatusAt: null,
      untracked: false,
    });
    const tracked = await world.action(order.id, id, "refresh");
    expect(tracked.status, JSON.stringify(tracked.body)).toBe(200);
    expect(tracked.body.status).toBe("returned");
    const closed = await http(
      world.orders.owner.baseUrl,
      "POST",
      `/admin/orders/${order.id}/cod-closure`,
      { body: { disposition: "returned", reason: "Refused at delivery" } },
    );
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(closed.body).toMatchObject({ status: "cancelled", codClosureDisposition: "returned" });
  });
});
