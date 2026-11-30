import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { trackShipments } from "../../jobs/track-shipments.job.js";
import { CodShipments } from "../../test/cod-shipment-world.js";
import { requireTestDatabaseUrl } from "../../test/env.js";
import { ShipmentWorld } from "../../test/shipment-world.js";
import { ShipmentTrackingService } from "./shipment-tracking.service.js";

const HOUR = 3_600_000;

/**
 * Tracking of COD shipments (job 8 and refresh; ADR 0063 §6): the order is locked before the shipment, a carrier-reported
 * cancellation before dispatch is a confirmed cancellation, after dispatch it only raises attention, and an open cancel
 * claim outranks every other carrier status. Real app, real Postgres, the in-repo test carrier.
 */
describe("COD shipments: tracking (job 8; ADR 0063 §6)", () => {
  let world: ShipmentWorld;
  let cod: CodShipments;
  let tracking: ShipmentTrackingService;
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });

  beforeAll(async () => {
    world = await ShipmentWorld.start();
    cod = new CodShipments(world);
    tracking = world.orders.owner.app.get(ShipmentTrackingService);
  });

  beforeEach(() => {
    world.resetProviders();
    world.clock.advanceMinutes(1);
  });

  afterEach(async () => {
    // Nothing of a finished test may be due for the next one.
    await world.pool.query(
      "update shipment set next_track_at = null where next_track_at is not null",
    );
  });

  afterAll(async () => {
    await pool.end();
    await cod.cleanup();
    await world.stop();
  });

  /** A COD order with a created waybill that is due for a poll now. */
  async function dueCod() {
    const order = await cod.place();
    const shipment = await world.created(order.id);
    const trackingNumber = shipment.trackingNumber ?? "";
    await world.pool.query("update shipment set next_track_at = $2 where id = $1", [
      shipment.id,
      new Date(world.clock.now().getTime() - HOUR),
    ]);
    return { order, shipment, trackingNumber };
  }

  const run = () => trackShipments({ tracking }, world.clock.now());

  it("a carrier-reported cancellation before dispatch is a confirmed cancellation: cancelled as system, holds clear", async () => {
    const { order, shipment, trackingNumber } = await dueCod();
    world.provider().setTracking(trackingNumber, { status: "cancelled", carrierStatusCode: "C1" });
    const result = await run();
    expect(result).toMatchObject({ changed: 1, failures: [] });
    expect(await cod.shipment(shipment.id)).toMatchObject({ status: "cancelled", operation: null });
    expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: false }]);
    expect((await world.journal(shipment.id)).at(-1)).toMatchObject({
      to_status: "cancelled",
      actor_type: "system",
      carrier_status_code: "C1",
    });
  });

  it("past the deadline, the carrier's cancellation also expires the order and releases its stock", async () => {
    const { order, trackingNumber } = await dueCod();
    await cod.passDeadline(order.id);
    world.provider().setTracking(trackingNumber, { status: "cancelled", carrierStatusCode: "C1" });
    expect((await run()).failures).toEqual([]);
    expect(await cod.orderStatus(order.id)).toBe("expired");
    expect(await cod.reservations(order.id)).toEqual([{ status: "released", held: false }]);
  });

  it("after dispatch it never changes the shipment or the order: one open waybill_cancelled_after_dispatch, however often it is reported", async () => {
    const { order, shipment, trackingNumber } = await dueCod();
    await cod.dispatch(order.id, shipment.id);
    world.provider().setTracking(trackingNumber, { status: "cancelled", carrierStatusCode: "C1" });
    expect(await run()).toMatchObject({ ignored: 1, changed: 0, failures: [] });
    await world.pool.query("update shipment set next_track_at = $2 where id = $1", [
      shipment.id,
      new Date(world.clock.now().getTime() - HOUR),
    ]);
    expect(await run()).toMatchObject({ ignored: 1, failures: [] });
    expect((await cod.shipment(shipment.id)).status).toBe("created");
    expect(await cod.orderStatus(order.id)).toBe("fulfilled_unpaid");
    expect(await cod.attention(order.id)).toEqual([
      { code: "waybill_cancelled_after_dispatch", shipment_id: shipment.id, resolved_at: null },
    ]);
  });

  it("an open cancel claim outranks other carrier statuses; the carrier's cancellation then settles it", async () => {
    const { order, shipment, trackingNumber } = await dueCod();
    world.provider().failWaybill("cancelWaybill", { hang: true });
    expect((await world.action(order.id, shipment.id, "cancel")).status).toBe(503);
    world.provider().setTracking(trackingNumber, { status: "in_transit", carrierStatusCode: "T1" });
    const refreshed = await world.action(order.id, shipment.id, "refresh");
    expect(refreshed.status).toBe(200);
    expect(await cod.shipment(shipment.id)).toMatchObject({
      status: "created",
      operation: "cancel",
    });

    world.provider().setTracking(trackingNumber, { status: "cancelled", carrierStatusCode: "C1" });
    expect((await world.action(order.id, shipment.id, "refresh")).body.status).toBe("cancelled");
    expect(await cod.shipment(shipment.id)).toMatchObject({ operation: null });
    expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: false }]);
  });

  it("job 8 locks the COD order before the shipment: while the order is locked it waits without holding the shipment row", async () => {
    const { order, shipment, trackingNumber } = await dueCod();
    world.provider().setTracking(trackingNumber, { status: "in_transit", carrierStatusCode: "T1" });
    const holder = await pool.connect();
    const probe = await pool.connect();
    try {
      await holder.query("begin");
      await holder.query("select id from sales_order where id = $1 for update", [order.id]);
      const job = run();
      await waitForLockWait(probe, order.id);
      // The job waits for the order: the shipment row is free.
      await probe.query("begin");
      await probe.query("select id from shipment where id = $1 for update nowait", [shipment.id]);
      await probe.query("rollback");
      await holder.query("commit");
      expect(await job).toMatchObject({ changed: 1, failures: [] });
      expect((await cod.shipment(shipment.id)).status).toBe("in_transit");
    } finally {
      holder.release();
      probe.release();
    }
  });
});

/** Waits until some backend waits for a lock on the order's row (the job's `FOR UPDATE`). */
async function waitForLockWait(client: pg.PoolClient, orderId: string): Promise<void> {
  const started = Date.now();
  for (;;) {
    const waiting = await client.query<{ count: string }>(
      `select count(*) from pg_stat_activity
        where wait_event_type = 'Lock' and query ilike '%sales_order%' and datname = current_database()`,
    );
    if (Number(waiting.rows[0]?.count ?? "0") > 0) return;
    if (Date.now() - started > 5_000) throw new Error(`no backend waits for order ${orderId}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
