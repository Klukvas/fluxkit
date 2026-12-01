import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expireDueOrders } from "../../jobs/expire-due-orders.job.js";
import { JobsRepository } from "../../jobs/jobs.repository.js";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { CodWorld } from "../../test/cod-world.js";
import { http } from "../../test/http.js";
import { orderRow } from "../../test/order-http.js";
import { OrdersService } from "../orders.service.js";

/**
 * COD dispatch through `POST /admin/orders/{id}/mark-fulfilled` and the COD guards of mark-paid, cancel and expiry
 * (ADR 0063 §2, §3, §5). Real Postgres; the waybills are rows written by the spec (no carrier call).
 */
describe("COD dispatch and the COD guards (real Postgres)", () => {
  let world: CodWorld;

  beforeAll(async () => {
    world = await CodWorld.start();
  });

  afterAll(async () => {
    await world.stop();
  });

  describe("POST /admin/orders/:id/mark-fulfilled on a COD order", () => {
    it("dispatches: fulfilled_unpaid, pinned shipment, every reservation committed and unheld, order.cod_dispatched once", async () => {
      const order = await world.cod([{ quantity: 2 }, { quantity: 1 }]);
      const shipmentId = await world.waybill(order);
      await world.holdReservations(order.id);

      const result = await world.orders.fulfil(order.id, world.orders.manager);
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      expect(result.body).toMatchObject({
        status: "fulfilled_unpaid",
        codShipmentId: shipmentId,
        paidAt: null,
        paymentReference: null,
        codPayout: null,
        codAttention: [],
      });
      expect(result.body.fulfilledAt).not.toBeNull();
      const after = await world.snapshot(order);
      expect(after.row).toMatchObject({ status: "fulfilled_unpaid", cod_shipment_id: shipmentId });
      expect(after.reservations).toEqual([
        { status: "committed", expiry_held: false },
        { status: "committed", expiry_held: false },
      ]);
      expect(after.levels).toEqual([
        { on_hand: 48, reserved: 0 },
        { on_hand: 49, reserved: 0 },
      ]);
      expect(after.movements.map((kinds) => kinds.filter((kind) => kind === "sale"))).toEqual([
        ["sale"],
        ["sale"],
      ]);
      expect(after.changes.at(-1)).toEqual({
        from_status: "awaiting_payment",
        to_status: "fulfilled_unpaid",
        actor_type: "admin",
        actor_admin_id: world.orders.managerId,
        reason: null,
      });
      expect(after.events).toEqual(["order.placed", "order.cod_dispatched"]);

      const again = await world.orders.fulfil(order.id);
      expect(again.status, "a repeated dispatch answers the unchanged order").toBe(200);
      expect(again.body.status).toBe("fulfilled_unpaid");
      expect(await world.snapshot(order)).toEqual(after);
    });

    it("all or nothing: a line not on hand refuses awaiting_stock and rolls the other line and the holds back", async () => {
      const order = await world.cod([
        { quantity: 2 },
        { quantity: 3, onHand: 1, allowBackorder: true },
      ]);
      await world.waybill(order);
      await world.holdReservations(order.id);
      const before = await world.snapshot(order);

      const refused = await world.orders.fulfil(order.id);
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: "rule_violation", rule: "awaiting_stock" });
      expect(await world.snapshot(order), "nothing committed, the holds stay").toEqual(before);
      expect(before.reservations.every((entry) => entry.expiry_held)).toBe(true);
    });

    it("a reservation that is no longer active refuses reservation_not_active and changes nothing", async () => {
      const order = await world.cod([{ quantity: 1 }]);
      await world.waybill(order);
      // The sweep took the stock behind the order's back (the figures are put right afterwards for the cleanup).
      const [line] = order.lines;
      await world.pool.query(
        `update reservation set status = 'expired' where id in (select l.reservation_id from order_item_reservation l
           join order_item i on i.id = l.order_item_id where i.order_id = $1)`,
        [order.id],
      );
      await world.pool.query(
        "update inventory_level set reserved = reserved - 1 where variant_id = $1",
        [line?.variantId],
      );
      const before = await world.snapshot(order);
      const refused = await world.orders.fulfil(order.id);
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ rule: "reservation_not_active" });
      expect(await world.snapshot(order)).toEqual(before);
    });

    it("refuses without a dispatchable waybill: none, failed, returning (cod_waybill_required); pending or claimed (cod_waybill_pending)", async () => {
      const none = await world.cod();
      expect((await world.orders.fulfil(none.id)).body).toMatchObject({
        rule: "cod_waybill_required",
      });
      const failed = await world.cod();
      await world.waybill(failed, { status: "failed", operation: null });
      expect((await world.orders.fulfil(failed.id)).body).toMatchObject({
        rule: "cod_waybill_required",
      });
      const returning = await world.cod();
      await world.waybill(returning, { status: "returning" });
      expect((await world.orders.fulfil(returning.id)).body).toMatchObject({
        rule: "cod_waybill_required",
      });
      const pending = await world.cod();
      await world.waybill(pending, {
        status: "pending",
        trackingNumber: null,
        operation: "create",
      });
      expect((await world.orders.fulfil(pending.id)).body).toMatchObject({
        rule: "cod_waybill_pending",
      });
      const cancelling = await world.cod();
      await world.waybill(cancelling, { operation: "cancel" });
      const refused = await world.orders.fulfil(cancelling.id);
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: "rule_violation", rule: "cod_waybill_pending" });
      for (const order of [none, failed, returning, pending, cancelling]) {
        expect((await orderRow(world.pool, order.number)).status).toBe("awaiting_payment");
        expect(await world.reservationStatuses(order.id)).toEqual(["active"]);
      }
    });

    it("a wrong requested amount is cod_amount_mismatch without attention; a missing or different echo also records cod_amount_unconfirmed once", async () => {
      const wrong = await world.cod();
      await world.waybill(wrong, { codAmount: wrong.total - 1 });
      expect((await world.orders.fulfil(wrong.id)).body).toMatchObject({
        rule: "cod_amount_mismatch",
      });
      expect(await world.attentionOf(wrong.id)).toEqual([]);

      const unconfirmed = await world.cod();
      const shipmentId = await world.waybill(unconfirmed, { confirmedAmount: null });
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const refused = await world.orders.fulfil(unconfirmed.id);
        expect(refused.status).toBe(409);
        expect(refused.body).toMatchObject({ rule: "cod_amount_mismatch" });
      }
      expect(await world.attentionOf(unconfirmed.id), "idempotent: one open item").toEqual([
        expect.objectContaining({
          code: "cod_amount_unconfirmed",
          shipment_id: shipmentId,
          resolved_at: null,
        }),
      ]);
      const detail = await world.orders.detail(unconfirmed.id);
      expect(detail.body.status).toBe("awaiting_payment");
      expect(detail.body.codAttention).toEqual([
        expect.objectContaining({ code: "cod_amount_unconfirmed", shipmentId, resolvedAt: null }),
      ]);

      const different = await world.cod();
      await world.waybill(different, { confirmedAmount: different.total + 100 });
      expect((await world.orders.fulfil(different.id)).body).toMatchObject({
        rule: "cod_amount_mismatch",
      });
      expect((await world.attentionOf(different.id)).map((item) => item.code)).toEqual([
        "cod_amount_unconfirmed",
      ]);
    });

    it("a settled COD order is invalid_transition, like any fulfilled order", async () => {
      const order = await world.dispatched();
      const settled = await world.settle(order.id, {
        payoutReference: "NP-1",
        gross: { amount: order.total, currency: "UAH" },
      });
      expect(settled.status, JSON.stringify(settled.body)).toBe(200);
      const refused = await world.orders.fulfil(order.id);
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ rule: "invalid_transition" });
    });
  });

  describe("generic mark-paid never pays a COD order (cod_not_payable)", () => {
    it("refuses an awaiting, a dispatched and a settled COD order (even with the settled reference); nothing changes", async () => {
      const awaiting = await world.cod();
      const dispatched = await world.dispatched();
      const settled = await world.dispatched();
      expect(
        (
          await world.settle(settled.id, {
            payoutReference: "NP-SETTLED",
            gross: { amount: settled.total, currency: "UAH" },
          })
        ).status,
      ).toBe(200);
      for (const [order, reference] of [
        [awaiting, "BANK-1"],
        [dispatched, "BANK-2"],
        [settled, "NP-SETTLED"],
      ] as const) {
        const before = await world.snapshot(order);
        const refused = await world.orders.pay(order, reference);
        expect(refused.status).toBe(409);
        expect(refused.body).toMatchObject({ code: "rule_violation", rule: "cod_not_payable" });
        expect(await world.snapshot(order)).toEqual(before);
      }
    });

    it("refuses before the online-payment guard: an attempt in flight is not reported and an open one is not invalidated", async () => {
      const attemptOf = async (orderId: string, status: string) => {
        const id = randomUUID();
        await world.pool.query(
          `insert into payment (id, order_id, provider_code, provider_payment_id, amount, currency, status, expires_at,
             next_check_at, created_by, idempotency_key, redirect_url)
           values ($1::uuid, $2::uuid, 'wayforpay', $1::uuid::text, 1000, 'UAH', $3, now() + interval '10 minutes',
             now() + interval '1 minute', 'guest', $4::uuid,
             case when $3 = 'awaiting_customer' then 'https://pay.example.test/x' end)`,
          [id, orderId, status, randomUUID()],
        );
        return id;
      };
      const statusOf = async (paymentId: string) =>
        (
          await world.pool.query<{ status: string }>("select status from payment where id = $1", [
            paymentId,
          ])
        ).rows[0]?.status;

      const inFlight = await world.cod();
      const processing = await attemptOf(inFlight.id, "processing");
      const refused = await world.orders.pay(inFlight, "BANK-3");
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: "rule_violation", rule: "cod_not_payable" });
      expect(await statusOf(processing)).toBe("processing");

      const open = await world.cod();
      const awaiting = await attemptOf(open.id, "awaiting_customer");
      expect((await world.orders.pay(open, "BANK-4")).body).toMatchObject({
        rule: "cod_not_payable",
      });
      expect(await statusOf(awaiting)).toBe("awaiting_customer");
    });

    it("OrdersService.markPaid answers order_not_payable for a COD order before the amount check", async () => {
      const order = await world.cod();
      const outcome = await world.owner.app.get(OrdersService).markPaid(order.id, {
        amount: { amount: 1, currency: "UAH" },
        providerReference: "anything",
        source: "manual",
      });
      expect(outcome).toEqual({ ok: false, reason: "order_not_payable" });
    });
  });

  describe("cancel and expiry while the waybill is live (cod_waybill_pending)", () => {
    it("admin, guest and the expiry refuse while a claim is open or the waybill is live; a failed waybill lets them through", async () => {
      const order = await world.cod();
      const shipmentId = await world.waybill(order, {
        status: "pending",
        trackingNumber: null,
        operation: "create",
      });
      const admin = await world.orders.cancel(order.id, "Customer called");
      expect(admin.status).toBe(409);
      expect(admin.body).toMatchObject({ code: "rule_violation", rule: "cod_waybill_pending" });
      const guest = await http<{ rule?: string }>(
        world.owner.baseUrl,
        "POST",
        "/store/orders/cancel",
        {
          body: { number: order.number, accessToken: order.accessToken },
        },
      );
      expect(guest.status).toBe(409);
      expect(guest.body.rule).toBe("cod_waybill_pending");
      const row = await orderRow(world.pool, order.number);
      const service = world.owner.app.get(OrdersService);
      const due = new Date(row.expires_at.getTime() + 1);
      expect(await service.expireOne(order.id, due)).toBe("waybill_pending");

      // Job 1 does not even read it: the candidate query leaves it out (no starvation), the attention list shows it.
      const jobs = await expireDueOrders(
        {
          database: world.owner.app.get<Database>(DRIZZLE),
          repository: world.owner.app.get(JobsRepository),
          orders: service,
        },
        due,
      );
      expect(jobs.waybillPending).toBe(0);
      expect((await orderRow(world.pool, order.number)).status).toBe("awaiting_payment");
      const list = await http<{ pastDispatchDeadline: { orderId: string }[] }>(
        world.owner.baseUrl,
        "GET",
        "/admin/cod-attention?limit=100",
      );
      expect(list.status).toBe(200);
      // The admin list uses the real clock; this order is due only at the fake `due`, so it is not listed yet.
      expect(list.body.pastDispatchDeadline.map((entry) => entry.orderId)).not.toContain(order.id);

      await world.pool.query(
        "update shipment set status = 'failed', operation = null, operation_token = null, operation_claimed_at = null where id = $1",
        [shipmentId],
      );
      const cancelled = await world.orders.cancel(order.id, "Customer called");
      expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
      expect(cancelled.body.status).toBe("cancelled");
      expect(await world.reservationStatuses(order.id)).toEqual(["released"]);
    });

    it("a COD waybill in returned is closed, returning is live: cancel, expiry, job 1 and the attention list agree (step 3 review)", async () => {
      const service = world.owner.app.get(OrdersService);
      const jobDeps = {
        database: world.owner.app.get<Database>(DRIZZLE),
        repository: world.owner.app.get(JobsRepository),
        orders: service,
      };
      const pastDeadline = async (order: { id: string }) => {
        await world.pool.query(
          `update sales_order set placed_at = now() - interval '2 hours', expires_at = now() - interval '1 minute'
            where id = $1`,
          [order.id],
        );
      };
      const attentionList = async () =>
        (
          await http<{ pastDispatchDeadline: { orderId: string }[] }>(
            world.owner.baseUrl,
            "GET",
            "/admin/cod-attention?limit=100",
          )
        ).body.pastDispatchDeadline.map((entry) => entry.orderId);

      const live = await world.cod();
      await world.waybill(live, { status: "returning" });
      await pastDeadline(live);
      expect((await world.orders.cancel(live.id, "Customer called")).body).toMatchObject({
        rule: "cod_waybill_pending",
      });
      expect(await attentionList()).toContain(live.id);

      const back = await world.cod();
      await world.waybill(back, { status: "returned" });
      await pastDeadline(back);
      expect(await attentionList()).not.toContain(back.id);
      // Dispatch still needs a waybill the carrier holds.
      expect((await world.orders.fulfil(back.id)).body).toMatchObject({
        rule: "cod_waybill_required",
      });
      const jobs = await expireDueOrders(jobDeps, new Date());
      expect(jobs.waybillPending).toBe(0);
      expect((await orderRow(world.pool, back.number)).status).toBe("expired");
      expect(await world.reservationStatuses(back.id)).toEqual(["released"]);
      expect((await orderRow(world.pool, live.number)).status).toBe("awaiting_payment");

      const cancellable = await world.cod();
      await world.waybill(cancellable, { status: "returned" });
      const cancelled = await world.orders.cancel(cancellable.id, "Customer called");
      expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
      expect(await world.reservationStatuses(cancellable.id)).toEqual(["released"]);
    });

    it("lists a COD order past its dispatch deadline with a live waybill in the attention list", async () => {
      const order = await world.cod();
      await world.waybill(order);
      await world.pool.query(
        `update sales_order set placed_at = now() - interval '2 hours', expires_at = now() - interval '1 minute'
          where id = $1`,
        [order.id],
      );
      const list = await http<{ pastDispatchDeadline: { orderId: string; orderNumber: string }[] }>(
        world.owner.baseUrl,
        "GET",
        "/admin/cod-attention",
      );
      expect(list.status).toBe(200);
      expect(list.body.pastDispatchDeadline).toContainEqual(
        expect.objectContaining({ orderId: order.id, orderNumber: order.number }),
      );
      const service = world.owner.app.get(OrdersService);
      expect(await service.expireOne(order.id, new Date())).toBe("waybill_pending");
    });

    it("lists a COD shipment whose operation claim is open for 15 minutes or more as an overdue claim", async () => {
      const overdue = await world.cod();
      const overdueShipmentId = await world.waybill(overdue, {
        status: "pending",
        trackingNumber: null,
        operation: "create",
      });
      const recent = await world.cod();
      const recentShipmentId = await world.waybill(recent, {
        status: "pending",
        trackingNumber: null,
        operation: "create",
      });
      await world.pool.query(
        "update shipment set operation_claimed_at = now() - interval '15 minutes 1 second' where id = $1",
        [overdueShipmentId],
      );
      await world.pool.query(
        "update shipment set operation_claimed_at = now() - interval '14 minutes' where id = $1",
        [recentShipmentId],
      );
      const list = await http<{
        overdueClaims: { orderId: string; shipmentId: string; operation: string }[];
      }>(world.owner.baseUrl, "GET", "/admin/cod-attention");
      expect(list.status).toBe(200);
      expect(list.body.overdueClaims).toContainEqual({
        orderId: overdue.id,
        orderNumber: overdue.number,
        shipmentId: overdueShipmentId,
        operation: "create",
        claimedAt: expect.any(String),
      });
      expect(list.body.overdueClaims.map((entry) => entry.shipmentId)).not.toContain(
        recentShipmentId,
      );
      // Listing it changes nothing: elapsed time never settles a claim.
      const claim = await world.pool.query<{ status: string; operation: string | null }>(
        "select status, operation from shipment where id = $1",
        [overdueShipmentId],
      );
      expect(claim.rows).toEqual([{ status: "pending", operation: "create" }]);
    });

    it("shows the COD amounts and the open claim (never its token) in the admin shipment view", async () => {
      const order = await world.cod();
      await world.waybill(order, { status: "pending", trackingNumber: null, operation: "create" });
      const view = await http<{ shipments: Record<string, unknown>[] }>(
        world.owner.baseUrl,
        "GET",
        `/admin/orders/${order.id}`,
      );
      expect(view.status).toBe(200);
      const [shipment] = view.body.shipments;
      expect(shipment).toMatchObject({
        cod: { amount: order.total, currency: "UAH" },
        codConfirmed: { amount: order.total, currency: "UAH" },
        operation: { kind: "create", claimedAt: expect.any(String) },
      });
      expect(JSON.stringify(view.body)).not.toMatch(/operation_?token/i);

      const plain = await world.cod();
      await world.waybill(plain, { codAmount: null, confirmedAmount: null });
      const plainView = await http<{ shipments: Record<string, unknown>[] }>(
        world.owner.baseUrl,
        "GET",
        `/admin/orders/${plain.id}`,
      );
      expect(plainView.body.shipments[0]).toMatchObject({
        cod: null,
        codConfirmed: null,
        operation: null,
      });
    });

    it("generic admin cancel of a dispatched COD order is cod_dispatched", async () => {
      const order = await world.dispatched();
      const before = await world.snapshot(order);
      const refused = await world.orders.cancel(order.id, "Changed mind");
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: "rule_violation", rule: "cod_dispatched" });
      expect(await world.snapshot(order)).toEqual(before);
    });
  });
});
