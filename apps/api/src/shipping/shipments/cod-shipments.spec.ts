import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ShippingProviderRegistry } from "../registry/index.js";
import { ReservationsService } from "../../inventory/reservations/reservations.service.js";
import { CodShipments } from "../../test/cod-shipment-world.js";
import { PARCEL, ShipmentWorld } from "../../test/shipment-world.js";
import {
  NOVA_POST_TEST_PROVIDER_CODE,
  testShippingProviders,
  type TestShippingProvider,
} from "../../test/test-shipping-provider.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const CENTURY = 100 * 365 * 24 * HOUR;
/** Older than the minimum claim age of confirm-absent (the 15-minute overdue threshold; the carrier timeout is shorter). */
const CLAIM_MINUTES = 16;

/**
 * COD shipments (ADR 0063 §5, §6, §8): the create claim with its stock holds before any carrier call, fencing by token,
 * what clears a claim and the holds, reconcile without the 5-minute fallback, the cancel claim, operator-confirmed
 * absence, and the carrier's COD echo. Real app, real Postgres, the in-repo test carrier (call counters prove that an
 * unsafe admission makes no carrier call).
 */
describe("COD shipments: claim, holds, fencing, confirm-absent (ADR 0063 §5, §6, §8)", () => {
  let world: ShipmentWorld;
  let cod: CodShipments;

  beforeAll(async () => {
    world = await ShipmentWorld.start({
      extraShippingProviders: testShippingProviders({ novaPost: true }),
    });
    cod = new CodShipments(world);
  });

  beforeEach(() => {
    world.resetProviders();
    world.clock.advanceMinutes(1);
  });

  afterAll(async () => {
    await cod.cleanup();
    await world.stop();
  });

  describe("create", () => {
    it("claims, holds the stock, sends the order total as cod (never the declared value) and settles created with the carrier's echo; the claim clears, the holds stay until dispatch", async () => {
      const order = await cod.place("pickup", [{ quantity: 2, price: 1_500 }]);
      const result = await world.create(order.id);
      expect(result.status, JSON.stringify(result.body)).toBe(201);
      expect(result.body.shipment.status).toBe("created");

      const [request] = world.provider().waybillRequests;
      expect(request?.cod).toEqual({ amount: order.total, currency: "UAH" });
      expect(request?.declaredValue).toEqual({ amount: order.total, currency: "UAH" });

      const row = await cod.shipment(result.body.shipment.id);
      expect(row).toMatchObject({
        status: "created",
        operation: null,
        operation_token: null,
        operation_claimed_at: null,
        cod_amount: String(order.total),
        cod_currency: "UAH",
        cod_confirmed_amount: String(order.total),
        cod_confirmed_currency: "UAH",
      });
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: true }]);
      expect(await cod.orderStatus(order.id)).toBe("awaiting_payment");
      expect(await cod.attention(order.id)).toEqual([]);
    });

    it("the pending row already carries the claim and the holds before the carrier answers", async () => {
      const order = await cod.place();
      const release = world.provider().hold("createWaybill");
      const pending = world.create(order.id);
      await waitFor(() => world.provider().calls.createWaybill === 1);
      const row = await cod.onlyShipment(order.id);
      expect(row).toMatchObject({ status: "pending", operation: "create" });
      expect(row.operation_token).toEqual(expect.any(String));
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: true }]);
      release();
      expect((await pending).status).toBe(201);
    });

    it("no echo: created, but no confirmed amount is stored and cod_amount_unconfirmed is raised once", async () => {
      const order = await cod.place();
      world.provider().codEcho = "omit";
      const result = await world.create(order.id);
      expect(result.body.shipment.status).toBe("created");
      expect(await cod.shipment(result.body.shipment.id)).toMatchObject({
        cod_confirmed_amount: null,
        cod_confirmed_currency: null,
        operation: null,
      });
      expect(await cod.attention(order.id)).toEqual([
        { code: "cod_amount_unconfirmed", shipment_id: result.body.shipment.id, resolved_at: null },
      ]);
    });

    it("a different echo is stored as the carrier's word and raises cod_amount_unconfirmed", async () => {
      const order = await cod.place();
      world.provider().codEcho = "mismatch";
      const result = await world.create(order.id);
      expect(await cod.shipment(result.body.shipment.id)).toMatchObject({
        cod_confirmed_amount: String(order.total - 1),
        cod_confirmed_currency: "UAH",
      });
      expect((await cod.attention(order.id)).map((row) => row.code)).toEqual([
        "cod_amount_unconfirmed",
      ]);
    });

    it("a carrier without the COD capability never receives cod: 409 carrier_no_cod before any carrier call; a non-COD waybill carries no cod", async () => {
      const order = await cod.place();
      world.provider().cashOnDelivery = undefined;
      const refused = await world.create(order.id);
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: "rule_violation", rule: "carrier_no_cod" });
      expect(world.provider().calls.createWaybill).toBe(0);
      expect(await world.shipmentRows(order.id)).toEqual([]);
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: false }]);

      world.resetProviders();
      const paid = await world.paid("pickup");
      expect((await world.create(paid.id)).status).toBe(201);
      expect(world.provider().waybillRequests[0]).not.toHaveProperty("cod");
      const [row] = await world.shipmentRows(paid.id);
      expect(row).toMatchObject({ cod_amount: null, operation: null });
    });

    it("blocks label creation for a restored Nova Post COD order without a pin, before any carrier call or hold", async () => {
      const method = await world.methods.create({
        providerCode: NOVA_POST_TEST_PROVIDER_CODE,
        pricing: { type: "flat", amount: 0 },
        codEnabled: true,
      });
      const order = await world.orders.place([{ quantity: 1 }], {
        shipping: { methodCode: method.code },
      });
      // Simulate imported history, bypassing checkout admission. Order shipping keeps the original carrier.
      await world.pool.query(
        "update sales_order set payment_method = 'cod', cod_collection = 'carrier' where id = $1",
        [order.id],
      );
      const provider = world.orders.owner.app
        .get(ShippingProviderRegistry)
        .get(NOVA_POST_TEST_PROVIDER_CODE) as TestShippingProvider;
      expect(provider.cashOnDelivery).toEqual({ currencies: ["UAH"] });
      const refused = await world.create(order.id);
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({
        code: "rule_violation",
        rule: "cod_profile_unavailable",
      });
      expect(provider.waybillRequests).toEqual([]);
      expect(await world.shipmentRows(order.id)).toEqual([]);
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: false }]);
    });

    it("the sweep expired a reservation first: the claim fails with 409 reservation_not_active, nothing is written, no carrier call", async () => {
      const order = await cod.place();
      await world.pool.query(
        `update reservation set expires_at = now() - interval '1 minute'
          where id in (select r.reservation_id from order_item_reservation r
                         join order_item i on i.id = r.order_item_id where i.order_id = $1)`,
        [order.id],
      );
      await world.orders.owner.app
        .get(ReservationsService, { strict: false })
        .expireDue(new Date(), { limit: 10_000 });
      expect(await cod.reservations(order.id)).toEqual([{ status: "expired", held: false }]);

      const refused = await world.create(order.id);
      expect(refused.status).toBe(409);
      expect(refused.body.rule).toBe("reservation_not_active");
      expect(world.provider().calls.createWaybill).toBe(0);
      expect(await world.shipmentRows(order.id)).toEqual([]);
    });

    it("refuses past the dispatch deadline, on a dispatched order and on a closed one: no row, no hold, no carrier call", async () => {
      const late = await cod.place();
      await cod.passDeadline(late.id);
      expect((await world.create(late.id)).body.rule).toBe("cod_dispatch_deadline_passed");

      const dispatched = await cod.place();
      const shipment = await world.created(dispatched.id);
      await cod.dispatch(dispatched.id, shipment.id);
      world.resetProviders();
      expect((await world.create(dispatched.id)).body.rule).toBe("cod_dispatched");

      const cancelled = await cod.place();
      expect((await world.orders.cancel(cancelled.id)).status).toBe(200);
      expect((await world.create(cancelled.id)).body.rule).toBe("cod_order_not_open");

      expect(world.provider().calls.createWaybill).toBe(0);
      expect(await world.shipmentRows(late.id)).toEqual([]);
      expect(await cod.reservations(late.id)).toEqual([{ status: "active", held: false }]);
    });

    it("a definitive failure clears the claim and the holds; the order goes back to its own deadline", async () => {
      const order = await cod.place();
      world.provider().failWaybill("createWaybill", { reason: "rejected", providerCodes: ["E1"] });
      const result = await world.create(order.id);
      expect(result.body.shipment.status).toBe("failed");
      expect(await cod.shipment(result.body.shipment.id)).toMatchObject({ operation: null });
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: false }]);
      expect(await cod.orderStatus(order.id)).toBe("awaiting_payment");
    });

    it("a definitive failure after the deadline passed in flight releases the stock and expires the order in that transaction", async () => {
      const order = await cod.place();
      await cod.setDeadline(order.id, new Date(world.clock.now().getTime() + 2 * MINUTE));
      world.provider().failWaybill("createWaybill", { reason: "rejected" });
      const release = world.provider().hold("createWaybill");
      const pending = world.create(order.id);
      await waitFor(() => world.provider().calls.createWaybill === 1);
      world.clock.advanceMinutes(5);
      release();
      expect((await pending).body.shipment.status).toBe("failed");
      expect(await cod.orderStatus(order.id)).toBe("expired");
      expect(await cod.reservations(order.id)).toEqual([{ status: "released", held: false }]);
    });

    it("a lost answer keeps the claim and the holds (unknown); elapsed time never releases them", async () => {
      const order = await cod.place();
      world.provider().failWaybill("createWaybill", { hang: true });
      const result = await world.create(order.id);
      expect(result.body.shipment.status).toBe("unknown");
      expect(await cod.shipment(result.body.shipment.id)).toMatchObject({ operation: "create" });
      await world.orders.owner.app
        .get(ReservationsService, { strict: false })
        .expireDue(new Date(Date.now() + CENTURY), { limit: 10_000 });
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: true }]);
    });
  });

  describe("reconcile", () => {
    it("a waybill found by lookup settles created with the lookup's echo and clears the claim", async () => {
      const order = await cod.place();
      world.provider().failWaybill("createWaybill", { hang: true, afterEffect: true });
      const unknown = (await world.create(order.id)).body.shipment;
      expect(unknown.status).toBe("unknown");
      const settled = await world.action(order.id, unknown.id, "reconcile");
      expect(settled.status, JSON.stringify(settled.body)).toBe(200);
      expect(settled.body.status).toBe("created");
      expect(await cod.shipment(unknown.id)).toMatchObject({
        operation: null,
        cod_confirmed_amount: String(order.total),
      });
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: true }]);
    });

    it("no waybill found, however old: COD never settles failed by time (409 waybill_not_found, claim and holds kept); a non-COD one still does", async () => {
      const order = await cod.place();
      world.provider().failWaybill("createWaybill", { hang: true });
      const unknown = (await world.create(order.id)).body.shipment;
      world.clock.advanceMinutes(60);
      const answer = await world.action(order.id, unknown.id, "reconcile");
      expect(answer.status).toBe(409);
      expect(answer.body.rule).toBe("waybill_not_found");
      expect(await cod.shipment(unknown.id)).toMatchObject({
        status: "unknown",
        operation: "create",
      });
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: true }]);

      const paid = await world.paid("pickup");
      world.provider().failWaybill("createWaybill", { hang: true });
      const plain = (await world.create(paid.id)).body.shipment;
      world.clock.advanceMinutes(60);
      expect((await world.action(paid.id, plain.id, "reconcile")).body.status).toBe("failed");
    });
  });

  describe("cancel", () => {
    it("before dispatch: a cancel claim, then cancelled; claim and holds clear, the order keeps its deadline", async () => {
      const order = await cod.place();
      const shipment = await world.created(order.id);
      const cancelled = await world.action(order.id, shipment.id, "cancel");
      expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
      expect(cancelled.body.status).toBe("cancelled");
      expect(await cod.shipment(shipment.id)).toMatchObject({ operation: null });
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: false }]);
      expect(await cod.orderStatus(order.id)).toBe("awaiting_payment");
    });

    it("after dispatch: 409 cod_dispatched even though the shipment still reads created; no carrier call", async () => {
      const order = await cod.place();
      const shipment = await world.created(order.id);
      await cod.dispatch(order.id, shipment.id);
      const refused = await world.action(order.id, shipment.id, "cancel");
      expect(refused.status).toBe(409);
      expect(refused.body.rule).toBe("cod_dispatched");
      expect(world.provider().calls.cancelWaybill).toBe(0);
      expect((await cod.shipment(shipment.id)).status).toBe("created");
    });

    it("an uncertain cancel keeps the cancel claim (503); it blocks a second cancel, a create and reconcile, with no carrier call", async () => {
      const order = await cod.place();
      const shipment = await world.created(order.id);
      world.provider().failWaybill("cancelWaybill", { hang: true });
      const lost = await world.action(order.id, shipment.id, "cancel");
      expect(lost.status).toBe(503);
      expect(await cod.shipment(shipment.id)).toMatchObject({
        status: "created",
        operation: "cancel",
      });
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: true }]);

      const again = await world.action(order.id, shipment.id, "cancel");
      expect(again.status).toBe(409);
      expect(again.body.rule).toBe("operation_in_progress");
      expect((await world.create(order.id)).body.rule).toBe("shipment_exists");
      expect((await world.action(order.id, shipment.id, "reconcile")).body.rule).toBe(
        "shipment_not_unknown",
      );
      expect(world.provider().calls.cancelWaybill).toBe(1);
      expect(world.provider().calls.createWaybill).toBe(1);
    });

    it("a definitive refusal of the carrier clears the cancel claim (nothing happened at the carrier)", async () => {
      const order = await cod.place();
      const shipment = await world.created(order.id);
      world.provider().failWaybill("cancelWaybill", { reason: "rejected", providerCodes: ["NO"] });
      const refused = await world.action(order.id, shipment.id, "cancel");
      expect(refused.status).toBe(409);
      expect(refused.body.rule).toBe("carrier_rejected");
      expect(await cod.shipment(shipment.id)).toMatchObject({ status: "created", operation: null });
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: true }]);
    });
  });

  describe("confirm-absent", () => {
    it("an open create claim: failed with the reason in the journal; claim and holds clear", async () => {
      const order = await cod.place();
      world.provider().failWaybill("createWaybill", { hang: true });
      const unknown = (await world.create(order.id)).body.shipment;
      world.clock.advanceMinutes(CLAIM_MINUTES);
      const confirmed = await cod.confirmAbsent(order.id, unknown.id, {
        reason: "  Called the carrier: no such waybill.  ",
      });
      expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
      expect(confirmed.body.status).toBe("failed");
      expect(confirmed.body.history.at(-1)).toMatchObject({
        fromStatus: "unknown",
        toStatus: "failed",
        actorType: "admin",
        actorAdminId: world.orders.ownerId,
      });
      expect((await cod.journalReasons(unknown.id)).at(-1)).toBe(
        "Called the carrier: no such waybill.",
      );
      expect(await cod.shipment(unknown.id)).toMatchObject({ operation: null });
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: false }]);
      expect(await cod.orderStatus(order.id)).toBe("awaiting_payment");
      expect(world.provider().calls.findWaybill).toBe(0);
      // Audited with ids and codes only: never the reason.
      const audit = await world.pool.query<{
        action: string;
        target_kind: string;
        detail: unknown;
      }>(
        "select action, target_kind, detail from admin_audit_event where target_id = $1 and action = 'shipment.confirmed_absent'",
        [order.id],
      );
      expect(audit.rows).toEqual([
        {
          action: "shipment.confirmed_absent",
          target_kind: "order",
          detail: { shipmentId: unknown.id, operation: "create", toStatus: "failed" },
        },
      ]);
      // A new label may be prepared now.
      world.clock.advanceMinutes(1);
      expect((await world.create(order.id)).status).toBe(201);
    });

    it("past the deadline: the order expires and its stock is released in the same transaction", async () => {
      const order = await cod.place();
      world.provider().failWaybill("createWaybill", { hang: true });
      const unknown = (await world.create(order.id)).body.shipment;
      await cod.passDeadline(order.id);
      world.clock.advanceMinutes(CLAIM_MINUTES);
      expect((await cod.confirmAbsent(order.id, unknown.id)).body.status).toBe("failed");
      expect(await cod.orderStatus(order.id)).toBe("expired");
      expect(await cod.reservations(order.id)).toEqual([{ status: "released", held: false }]);
    });

    it("an open cancel claim: cancelled; claim and holds clear", async () => {
      const order = await cod.place();
      const shipment = await world.created(order.id);
      world.provider().failWaybill("cancelWaybill", { hang: true });
      expect((await world.action(order.id, shipment.id, "cancel")).status).toBe(503);
      world.clock.advanceMinutes(CLAIM_MINUTES);
      const confirmed = await cod.confirmAbsent(order.id, shipment.id);
      expect(confirmed.status).toBe(200);
      expect(confirmed.body.status).toBe("cancelled");
      const audit = await world.pool.query<{ detail: unknown }>(
        "select detail from admin_audit_event where target_id = $1 and action = 'shipment.confirmed_absent'",
        [order.id],
      );
      expect(audit.rows).toEqual([
        { detail: { shipmentId: shipment.id, operation: "cancel", toStatus: "cancelled" } },
      ]);
      expect(await cod.shipment(shipment.id)).toMatchObject({ operation: null });
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: false }]);
    });

    it("refuses a claim younger than the carrier timeout and the 15-minute overdue threshold (claim_too_recent, Retry-After); nothing changes", async () => {
      const order = await cod.place();
      world.provider().failWaybill("createWaybill", { hang: true });
      const unknown = (await world.create(order.id)).body.shipment;
      world.clock.advanceMinutes(14);
      const early = await cod.confirmAbsent(order.id, unknown.id);
      expect(early.status).toBe(409);
      expect(early.body).toMatchObject({ code: "rule_violation", rule: "claim_too_recent" });
      expect(Number(early.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(Number(early.headers.get("retry-after"))).toBeLessThanOrEqual(60);
      expect(await cod.shipment(unknown.id)).toMatchObject({
        status: "unknown",
        operation: "create",
      });
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: true }]);
      const audit = await world.pool.query(
        "select 1 from admin_audit_event where target_id = $1 and action = 'shipment.confirmed_absent'",
        [order.id],
      );
      expect(audit.rowCount).toBe(0);

      world.clock.advanceMinutes(1);
      expect((await cod.confirmAbsent(order.id, unknown.id)).body.status).toBe("failed");
    });

    it("refuses without an open claim, for a non-COD shipment, another order's shipment, a bad body and the viewer", async () => {
      const order = await cod.place();
      const shipment = await world.created(order.id);
      const noClaim = await cod.confirmAbsent(order.id, shipment.id);
      expect(noClaim.status).toBe(409);
      expect(noClaim.body.rule).toBe("no_open_operation");
      // A refusal records nothing.
      const audit = await world.pool.query(
        "select 1 from admin_audit_event where target_id = $1 and action = 'shipment.confirmed_absent'",
        [order.id],
      );
      expect(audit.rowCount).toBe(0);

      const paid = await world.paid("pickup");
      const plain = await world.created(paid.id);
      expect((await cod.confirmAbsent(paid.id, plain.id)).body.rule).toBe("not_cod_shipment");
      expect((await cod.confirmAbsent(paid.id, shipment.id)).status).toBe(404);

      for (const body of [
        {},
        { reason: "   " },
        { reason: "x".repeat(501) },
        { reason: "ok", extra: 1 },
      ]) {
        expect((await cod.confirmAbsent(order.id, shipment.id, body)).status).toBe(400);
      }
      expect(
        (await cod.confirmAbsent(order.id, shipment.id, { reason: "ok" }, world.orders.viewer))
          .status,
      ).toBe(403);
    });
  });

  describe("fencing", () => {
    it("a stale create answer (its claim was confirmed absent meanwhile) cannot clear the next claim or its holds; it raises stale_carrier_answer", async () => {
      const order = await cod.place();
      const release = world.provider().hold("createWaybill");
      const first = world.create(order.id);
      await waitFor(() => world.provider().calls.createWaybill === 1);
      const pending = await cod.onlyShipment(order.id);
      world.clock.advanceMinutes(CLAIM_MINUTES);
      expect((await cod.confirmAbsent(order.id, pending.id)).body.status).toBe("failed");

      world.clock.advanceMinutes(1);
      const second = world.create(order.id, PARCEL);
      await waitFor(() => world.provider().calls.createWaybill === 2);
      const rows = await world.shipmentRows(order.id);
      const next = rows.find((row) => row["id"] !== pending.id);
      const nextToken = (await cod.shipment(String(next?.["id"]))).operation_token;
      expect(nextToken).toEqual(expect.any(String));
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: true }]);

      release();
      await first;
      expect(await cod.shipment(pending.id)).toMatchObject({ status: "failed", operation: null });
      expect(await cod.attention(order.id)).toEqual([
        { code: "stale_carrier_answer", shipment_id: pending.id, resolved_at: null },
      ]);
      expect((await second).body.shipment.status).toBe("created");
      expect(await cod.reservations(order.id)).toEqual([{ status: "active", held: true }]);
    });
  });
});

async function waitFor(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
