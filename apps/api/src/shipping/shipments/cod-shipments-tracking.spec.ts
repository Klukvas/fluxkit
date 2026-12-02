import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { trackShipments } from "../../jobs/track-shipments.job.js";
import { OrdersService } from "../../orders/orders.service.js";
import { CodShipments, COD_DEADLINE_HOURS } from "../../test/cod-shipment-world.js";
import { requireTestDatabaseUrl } from "../../test/env.js";
import { http } from "../../test/http.js";
import { ShipmentWorld, type ShipmentAnswer } from "../../test/shipment-world.js";
import { ShipmentTrackingService } from "./shipment-tracking.service.js";

const HOUR = 3_600_000;

/**
 * Tracking of COD shipments (job 8 and refresh; ADR 0063 §6): the order is locked before the shipment, a carrier-reported
 * cancellation before dispatch is a confirmed cancellation, after dispatch it only raises attention (once), a movement
 * reported during an open cancel clears that claim, and a waybill that comes back before dispatch frees the order (step 3
 * review). Real app, real Postgres, the in-repo test carrier.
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

  /** Makes the shipment due for the next `run`. */
  const due = (shipmentId: string) =>
    world.pool.query("update shipment set next_track_at = $2 where id = $1", [
      shipmentId,
      new Date(world.clock.now().getTime() - HOUR),
    ]);

  async function carrierStatus(shipmentId: string) {
    const result = await world.pool.query<{ code: string | null; at: Date | null }>(
      "select carrier_status_code as code, carrier_status_at as at from shipment where id = $1",
      [shipmentId],
    );
    return result.rows[0];
  }

  it.each([
    { reported: "cancelled", dispatched: false, status: "cancelled", attention: [] },
    {
      reported: "cancelled",
      dispatched: true,
      status: "created",
      attention: ["waybill_cancelled_after_dispatch"],
    },
    {
      reported: "returned",
      dispatched: false,
      status: "returned",
      attention: ["waybill_returned_before_dispatch"],
    },
    { reported: "returned", dispatched: true, status: "returned", attention: [] },
  ] as const)(
    "job 8 processes a cabinet waybill reported $reported (dispatched: $dispatched)",
    async ({ reported, dispatched, status, attention }) => {
      const order = await cod.place("pickup", undefined, "manual");
      const trackingNumber = randomUUID();
      const recorded = await http<ShipmentAnswer>(
        world.orders.owner.baseUrl,
        "POST",
        `/admin/orders/${order.id}/shipments/manual`,
        { body: { trackingNumber, codAmount: { amount: order.total, currency: "UAH" } } },
      );
      expect(recorded.status, JSON.stringify(recorded.body)).toBe(201);
      const { id } = recorded.body;
      expect(await world.shipmentRows(order.id)).toMatchObject([{ provider_ref: null }]);
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: true }]);
      if (dispatched) expect((await world.orders.fulfil(order.id)).status).toBe(200);
      world.provider().waybills.set(trackingNumber, {
        created: {
          providerRef: "cabinet-reference",
          trackingNumber,
          carrierCost: null,
          estimatedDeliveryDate: null,
        },
        clientReference: order.number,
        createdAt: world.clock.now(),
        status: reported,
        carrierStatusCode: "CABINET",
        carrierStatusAt: null,
        untracked: false,
      });
      world.clock.advanceMinutes(120);
      const ignored = reported === "cancelled" && dispatched;
      expect(await run()).toMatchObject({
        scanned: 1,
        changed: ignored ? 0 : 1,
        ignored: ignored ? 1 : 0,
        failures: [],
      });
      expect(world.provider().trackRequests.at(-1)?.trackingNumbers).toEqual([trackingNumber]);
      expect(await cod.shipment(id)).toMatchObject({ status, operation: null });
      expect(await cod.orderStatus(order.id)).toBe(
        dispatched ? "fulfilled_unpaid" : "awaiting_payment",
      );
      expect(await cod.reservations(order.id)).toEqual([
        { status: dispatched ? "committed" : "active", held: false },
      ]);
      expect((await cod.attention(order.id)).map((item) => item.code)).toEqual(attention);
      if (reported === "returned") {
        expect((await world.journal(id)).slice(-2)).toMatchObject([
          { to_status: "returning", actor_type: "system" },
          { to_status: "returned", actor_type: "system" },
        ]);
      }
    },
  );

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

  it("after dispatch it never changes the shipment or the order: waybill_cancelled_after_dispatch once, never again after it was resolved; the carrier code is kept", async () => {
    const { order, shipment, trackingNumber } = await dueCod();
    await cod.dispatch(order.id, shipment.id);
    const reportedAt = new Date(world.clock.now().getTime() - 5 * 60_000);
    world.provider().setTracking(trackingNumber, {
      status: "cancelled",
      carrierStatusCode: "C1",
      carrierStatusAt: reportedAt,
    });
    expect(await run()).toMatchObject({ ignored: 1, changed: 0, failures: [] });
    await due(shipment.id);
    expect(await run()).toMatchObject({ ignored: 1, failures: [] });
    expect((await cod.shipment(shipment.id)).status).toBe("created");
    expect(await carrierStatus(shipment.id)).toEqual({ code: "C1", at: reportedAt });
    expect(await cod.orderStatus(order.id)).toBe("fulfilled_unpaid");
    expect(await cod.attention(order.id)).toEqual([
      { code: "waybill_cancelled_after_dispatch", shipment_id: shipment.id, resolved_at: null },
    ]);

    // Resolved by an admin: the same carrier fact on the next polls raises nothing new, and polling goes on.
    await world.pool.query(
      "update cod_attention set resolved_at = now(), resolution_note = 'Checked with the carrier' where order_id = $1",
      [order.id],
    );
    await due(shipment.id);
    expect(await run()).toMatchObject({ ignored: 1, failures: [] });
    const items = await cod.attention(order.id);
    expect(items.map((item) => item.code)).toEqual(["waybill_cancelled_after_dispatch"]);
    expect(items[0]?.resolved_at).not.toBeNull();
    expect(
      (
        await world.pool.query<{ next: Date | null }>(
          "select next_track_at as next from shipment where id = $1",
          [shipment.id],
        )
      ).rows[0]?.next,
    ).not.toBeNull();
  });

  it("a movement reported while a cancel claim is open proves the cancel did not happen: the claim clears, the status applies, stale_carrier_answer once; confirm-absent then has nothing to confirm", async () => {
    for (const moved of ["in_transit", "arrived", "delivered", "returning"] as const) {
      const { order, shipment, trackingNumber } = await dueCod();
      world.provider().failWaybill("cancelWaybill", { hang: true });
      expect((await world.action(order.id, shipment.id, "cancel")).status).toBe(503);
      world.provider().setTracking(trackingNumber, { status: moved, carrierStatusCode: "M1" });
      const refreshed = await world.action(order.id, shipment.id, "refresh");
      expect(refreshed.status, moved).toBe(200);
      expect(await cod.shipment(shipment.id), moved).toMatchObject({
        status: moved,
        operation: null,
        operation_token: null,
      });
      // The waybill is live: the holds stay (as after a definitive cancel refusal).
      expect(await cod.reservations(order.id), moved).toEqual([{ status: "active", held: true }]);
      expect(await cod.attention(order.id), moved).toEqual([
        { code: "stale_carrier_answer", shipment_id: shipment.id, resolved_at: null },
      ]);
      await world.action(order.id, shipment.id, "refresh");
      expect(await cod.attention(order.id), `${moved}: deduplicated`).toHaveLength(1);

      world.clock.advanceMinutes(20);
      const absent = await cod.confirmAbsent(order.id, shipment.id);
      expect(absent.status, moved).toBe(409);
      expect(absent.body.rule, moved).toBe("no_open_operation");
      world.resetProviders();
    }
  });

  describe("returned while a cancel claim is open proves the cancel did not happen (step 3 review)", () => {
    /** A COD order whose cancel answer was lost (claim open, still `created`) and whose waybill the carrier now reports `returned`. */
    async function returnedDuringCancel() {
      const placed = await dueCod();
      const { order, shipment, trackingNumber } = placed;
      world.provider().failWaybill("cancelWaybill", { hang: true });
      expect((await world.action(order.id, shipment.id, "cancel")).status).toBe(503);
      expect(await cod.shipment(shipment.id)).toMatchObject({
        status: "created",
        operation: "cancel",
      });
      world.provider().setTracking(trackingNumber, { status: "returned", carrierStatusCode: "R2" });
      return placed;
    }

    const attentionCodes = async (orderId: string) =>
      (await cod.attention(orderId)).map((item) => item.code).sort();

    it("the claim clears, the shipment ends returned through returning, the holds clear, stale_carrier_answer and waybill_returned_before_dispatch; confirm-absent then has nothing to confirm", async () => {
      const { order, shipment } = await returnedDuringCancel();
      const refreshed = await world.action(order.id, shipment.id, "refresh");
      expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
      expect(await cod.shipment(shipment.id)).toMatchObject({
        status: "returned",
        operation: null,
        operation_token: null,
      });
      expect((await world.journal(shipment.id)).slice(-2)).toMatchObject([
        { from_status: "created", to_status: "returning", carrier_status_code: null },
        { from_status: "returning", to_status: "returned", carrier_status_code: "R2" },
      ]);
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: false }]);
      expect(await cod.orderStatus(order.id)).toBe("awaiting_payment");
      expect(await attentionCodes(order.id)).toEqual([
        "stale_carrier_answer",
        "waybill_returned_before_dispatch",
      ]);

      world.clock.advanceMinutes(20);
      const absent = await cod.confirmAbsent(order.id, shipment.id);
      expect(absent.status).toBe(409);
      expect(absent.body.rule).toBe("no_open_operation");
      expect((await cod.shipment(shipment.id)).status).toBe("returned");
    });

    it("past the dispatch deadline the job expires the order and releases its stock in the same transaction", async () => {
      const { order, shipment } = await returnedDuringCancel();
      await cod.passDeadline(order.id);
      expect(await run()).toMatchObject({ changed: 1, failures: [] });
      expect(await cod.shipment(shipment.id)).toMatchObject({
        status: "returned",
        operation: null,
      });
      expect(await cod.orderStatus(order.id)).toBe("expired");
      expect(await cod.reservations(order.id)).toEqual([{ status: "released", held: false }]);
      expect(await attentionCodes(order.id)).toEqual([
        "stale_carrier_answer",
        "waybill_returned_before_dispatch",
      ]);
    });
  });

  it("the carrier's cancellation settles an open cancel claim", async () => {
    const { order, shipment, trackingNumber } = await dueCod();
    world.provider().failWaybill("cancelWaybill", { hang: true });
    expect((await world.action(order.id, shipment.id, "cancel")).status).toBe(503);

    world.provider().setTracking(trackingNumber, { status: "cancelled", carrierStatusCode: "C1" });
    expect((await world.action(order.id, shipment.id, "refresh")).body.status).toBe("cancelled");
    expect(await cod.shipment(shipment.id)).toMatchObject({ operation: null });
    expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: false }]);
  });

  describe("a waybill that comes back before dispatch (step 3 review)", () => {
    /** A COD order whose waybill the carrier reports `returning`; checks that it is still live. */
    async function returning() {
      const placed = await dueCod();
      const { order, shipment, trackingNumber } = placed;
      world
        .provider()
        .setTracking(trackingNumber, { status: "returning", carrierStatusCode: "R1" });
      expect(await run()).toMatchObject({ changed: 1, failures: [] });
      expect((await cod.shipment(shipment.id)).status).toBe("returning");
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: true }]);
      const cancel = await world.orders.cancel(order.id, "Customer called");
      expect(cancel.body).toMatchObject({ code: "rule_violation", rule: "cod_waybill_pending" });
      expect((await world.create(order.id)).body.rule).toBe("shipment_exists");
      await due(shipment.id);
      world.provider().setTracking(trackingNumber, { status: "returned", carrierStatusCode: "R2" });
      return placed;
    }

    it("returning stays live (cancel, expiry and a new label are refused); returned clears the holds, raises waybill_returned_before_dispatch and allows a new label", async () => {
      const { order, shipment } = await returning();
      const orders = world.orders.owner.app.get(OrdersService);
      const later = new Date(world.clock.now().getTime() + (COD_DEADLINE_HOURS + 1) * HOUR);
      expect(await orders.expireOne(order.id, later)).toBe("waybill_pending");

      expect(await run()).toMatchObject({ changed: 1, failures: [] });
      expect(await cod.shipment(shipment.id)).toMatchObject({
        status: "returned",
        operation: null,
      });
      expect((await world.journal(shipment.id)).at(-1)).toMatchObject({
        from_status: "returning",
        to_status: "returned",
        actor_type: "system",
        carrier_status_code: "R2",
      });
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: false }]);
      expect(await cod.orderStatus(order.id)).toBe("awaiting_payment");
      expect(await cod.attention(order.id)).toEqual([
        { code: "waybill_returned_before_dispatch", shipment_id: shipment.id, resolved_at: null },
      ]);

      const label = await world.create(order.id);
      expect(label.status, JSON.stringify(label.body)).toBe(201);
      expect(label.body.shipment.status).toBe("created");
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: true }]);
    });

    it("after returned the order can be cancelled and its stock is released", async () => {
      const { order } = await returning();
      expect(await run()).toMatchObject({ changed: 1, failures: [] });
      const cancelled = await world.orders.cancel(order.id, "Customer called");
      expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
      expect(cancelled.body.status).toBe("cancelled");
      expect(await cod.reservations(order.id)).toEqual([{ status: "released", held: false }]);
    });

    it("returned past the dispatch deadline expires the order and releases its stock in that transaction", async () => {
      const { order } = await returning();
      await cod.passDeadline(order.id);
      expect(await run()).toMatchObject({ changed: 1, failures: [] });
      expect(await cod.orderStatus(order.id)).toBe("expired");
      expect(await cod.reservations(order.id)).toEqual([{ status: "released", held: false }]);
    });
  });

  describe("returned reported without returning first, no claim open (step 5 review)", () => {
    /** Moves the due COD shipment to `status` through one poll, then makes it due again. */
    async function reach(
      shipmentId: string,
      trackingNumber: string,
      status: "in_transit" | "arrived",
    ) {
      world.provider().setTracking(trackingNumber, { status, carrierStatusCode: "T1" });
      expect(await run()).toMatchObject({ changed: 1, failures: [] });
      expect((await cod.shipment(shipmentId)).status).toBe(status);
      await due(shipmentId);
    }

    async function expectReturnedThroughReturning(shipmentId: string, from: string) {
      expect(await cod.shipment(shipmentId)).toMatchObject({ status: "returned", operation: null });
      expect((await world.journal(shipmentId)).slice(-2)).toMatchObject([
        {
          from_status: from,
          to_status: "returning",
          actor_type: "system",
          carrier_status_code: null,
        },
        {
          from_status: "returning",
          to_status: "returned",
          actor_type: "system",
          carrier_status_code: "R2",
        },
      ]);
    }

    for (const from of ["created", "in_transit"] as const) {
      it(`before dispatch, from ${from}: through returning, the holds clear and waybill_returned_before_dispatch is raised`, async () => {
        const { order, shipment, trackingNumber } = await dueCod();
        if (from !== "created") await reach(shipment.id, trackingNumber, from);
        world
          .provider()
          .setTracking(trackingNumber, { status: "returned", carrierStatusCode: "R2" });
        expect(await run()).toMatchObject({ changed: 1, ignored: 0, failures: [] });
        await expectReturnedThroughReturning(shipment.id, from);
        expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: false }]);
        expect(await cod.orderStatus(order.id)).toBe("awaiting_payment");
        expect(await cod.attention(order.id)).toEqual([
          { code: "waybill_returned_before_dispatch", shipment_id: shipment.id, resolved_at: null },
        ]);
      });
    }

    it("before dispatch and past the deadline, the order expires and its stock is released", async () => {
      const { order, shipment, trackingNumber } = await dueCod();
      await cod.passDeadline(order.id);
      world.provider().setTracking(trackingNumber, { status: "returned", carrierStatusCode: "R2" });
      expect(await run()).toMatchObject({ changed: 1, failures: [] });
      await expectReturnedThroughReturning(shipment.id, "created");
      expect(await cod.orderStatus(order.id)).toBe("expired");
      expect(await cod.reservations(order.id)).toEqual([{ status: "released", held: false }]);
    });

    for (const from of ["in_transit", "arrived"] as const) {
      it(`after dispatch, from ${from}: through returning; the order stays fulfilled_unpaid and raises nothing`, async () => {
        const { order, shipment, trackingNumber } = await dueCod();
        await cod.dispatch(order.id, shipment.id);
        await reach(shipment.id, trackingNumber, from);
        world
          .provider()
          .setTracking(trackingNumber, { status: "returned", carrierStatusCode: "R2" });
        expect(await run()).toMatchObject({ changed: 1, ignored: 0, failures: [] });
        await expectReturnedThroughReturning(shipment.id, from);
        expect(await cod.orderStatus(order.id)).toBe("fulfilled_unpaid");
        expect(await cod.attention(order.id)).toEqual([]);
      });
    }

    it("a non-COD shipment keeps ADR 0029: returned straight from in_transit is ignored", async () => {
      const order = await world.paid();
      const shipment = await world.created(order.id);
      await due(shipment.id);
      await reach(shipment.id, shipment.trackingNumber ?? "", "in_transit");
      world.provider().setTracking(shipment.trackingNumber ?? "", {
        status: "returned",
        carrierStatusCode: "R2",
      });
      expect(await run()).toMatchObject({ changed: 0, ignored: 1, failures: [] });
      expect((await cod.shipment(shipment.id)).status).toBe("in_transit");
    });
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
