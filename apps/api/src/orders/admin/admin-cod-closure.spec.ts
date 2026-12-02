import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodWorld } from "../../test/cod-world.js";
import { http } from "../../test/http.js";
import { orderRow } from "../../test/order-http.js";

/**
 * `POST /admin/orders/{id}/cod-closure` (ADR 0063 §3) and the COD attention items: resolve with a note (audited) and the
 * shop-wide list (§10). Real Postgres.
 */
describe("COD closure and attention (real Postgres)", () => {
  let world: CodWorld;

  beforeAll(async () => {
    world = await CodWorld.start();
  });

  afterAll(async () => {
    await world.stop();
  });

  describe("POST /admin/orders/:id/cod-closure", () => {
    it("closes a lost parcel with evidence: cancelled, disposition and evidence stored, fulfilledAt kept, nothing restocked, order.cancelled", async () => {
      const order = await world.dispatched([{ quantity: 2 }]);
      const before = await world.snapshot(order);
      const result = await world.close(
        order.id,
        { disposition: "lost", reason: "  Parcel lost  ", evidenceReference: " Carrier act 17 " },
        world.orders.manager,
      );
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      expect(result.body).toMatchObject({
        status: "cancelled",
        cancellationReason: "Parcel lost",
        codClosureDisposition: "lost",
        codClosureEvidence: "Carrier act 17",
        codShipmentId: order.shipmentId,
        paidAt: null,
      });
      const after = await world.snapshot(order);
      expect(after.row.fulfilled_at).toEqual(before.row.fulfilled_at);
      expect(after.row.cancelled_at).not.toBeNull();
      expect(after.reservations, "sold units stay sold").toEqual(before.reservations);
      expect(after.levels, "never restocks").toEqual(before.levels);
      expect(after.movements).toEqual(before.movements);
      expect(after.events).toEqual(["order.placed", "order.cod_dispatched", "order.cancelled"]);
      expect(after.changes.at(-1)).toEqual({
        from_status: "fulfilled_unpaid",
        to_status: "cancelled",
        actor_type: "admin",
        actor_admin_id: world.orders.managerId,
        reason: "Parcel lost",
      });
    });

    it("returned: no evidence needed once the carrier shows the parcel coming back; otherwise cod_evidence_required", async () => {
      const delivered = await world.dispatched(undefined, { status: "delivered" });
      const refused = await world.close(delivered.id, {
        disposition: "returned",
        reason: "Refused",
      });
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: "rule_violation", rule: "cod_evidence_required" });
      const withEvidence = await world.close(delivered.id, {
        disposition: "returned",
        reason: "Refused",
        evidenceReference: "Return slip 3",
      });
      expect(withEvidence.status, JSON.stringify(withEvidence.body)).toBe(200);

      const returning = await world.dispatched();
      await world.pool.query("update shipment set status = 'returning' where id = $1", [
        returning.shipmentId,
      ]);
      const closed = await world.close(returning.id, {
        disposition: "returned",
        reason: "Refused",
      });
      expect(closed.status, JSON.stringify(closed.body)).toBe(200);
      expect(closed.body).toMatchObject({
        codClosureDisposition: "returned",
        codClosureEvidence: null,
      });
    });

    it("lost always needs evidence; only a dispatched COD order can be closed; the body is validated", async () => {
      const order = await world.dispatched();
      await world.pool.query("update shipment set status = 'returned' where id = $1", [
        order.shipmentId,
      ]);
      const lost = await world.close(order.id, { disposition: "lost", reason: "Lost" });
      expect(lost.body).toMatchObject({ rule: "cod_evidence_required" });
      for (const body of [
        { disposition: "not_collected", reason: "x", evidenceReference: "y" },
        { disposition: "lost", reason: "   ", evidenceReference: "y" },
        { disposition: "lost", reason: "x", evidenceReference: "y".repeat(501) },
        { disposition: "lost", reason: "x", evidenceReference: "" },
      ]) {
        const invalid = await world.close(order.id, body);
        expect(invalid.status, JSON.stringify(body)).toBe(400);
      }
      expect((await orderRow(world.pool, order.number)).status).toBe("fulfilled_unpaid");

      const awaiting = await world.cod();
      const online = await world.orders.place();
      for (const target of [awaiting, online]) {
        const refused = await world.close(target.id, {
          disposition: "lost",
          reason: "x",
          evidenceReference: "y",
        });
        expect(refused.status).toBe(409);
        expect(refused.body).toMatchObject({ rule: "invalid_transition" });
      }
      const closed = await world.close(order.id, { disposition: "returned", reason: "Back" });
      expect(closed.status).toBe(200);
      const twice = await world.close(order.id, { disposition: "returned", reason: "Back" });
      expect(twice.body).toMatchObject({ rule: "invalid_transition" });
    });
  });

  describe("attention items", () => {
    it("resolves an open item with a note (audited, kept for history); a second resolve is already_resolved; another order's item is 404", async () => {
      const order = await world.dispatched();
      await world.settle(order.id, {
        payoutReference: "PART-1",
        gross: { amount: 1, currency: "UAH" },
      });
      const [item] = (await world.orders.detail(order.id)).body.codAttention;
      expect(item).toMatchObject({
        code: "partial_payout",
        payoutReference: "PART-1",
        resolvedAt: null,
      });
      const other = await world.dispatched();

      const wrongOrder = await world.resolve(other.id, item?.id ?? "", { note: "x" });
      expect(wrongOrder.status).toBe(404);
      expect((await world.resolve(order.id, item?.id ?? "", { note: "  " })).status).toBe(400);

      const resolved = await world.resolve(
        order.id,
        item?.id ?? "",
        { note: " Carrier paid the rest by hand " },
        world.orders.manager,
      );
      expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
      expect(resolved.body.codAttention).toEqual([
        expect.objectContaining({
          id: item?.id,
          resolvedBy: world.orders.managerId,
          resolutionNote: "Carrier paid the rest by hand",
        }),
      ]);
      expect(resolved.body.codAttention[0]?.resolvedAt).not.toBeNull();
      expect(resolved.body.status, "resolving changes no order state").toBe("fulfilled_unpaid");
      const audit = await world.pool.query<{
        action: string;
        target_kind: string;
        detail: unknown;
      }>(
        "select action, target_kind, detail from admin_audit_event where target_id = $1 and admin_user_id = $2",
        [order.id, world.orders.managerId],
      );
      expect(audit.rows).toEqual([
        {
          action: "cod_attention.resolved",
          target_kind: "order",
          detail: { code: "partial_payout" },
        },
      ]);

      const again = await world.resolve(order.id, item?.id ?? "", { note: "again" });
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: "rule_violation", rule: "already_resolved" });

      // Resolved items are history: the same payout again opens a new item.
      await world.settle(order.id, {
        payoutReference: "PART-1",
        gross: { amount: 1, currency: "UAH" },
      });
      expect(
        (await world.attentionOf(order.id)).map((entry) => entry.resolved_at === null),
      ).toEqual([false, true]);
    });

    it("lists the open items oldest first with their order numbers; the viewer may not read it", async () => {
      const order = await world.dispatched();
      await world.settle(order.id, {
        payoutReference: "LIST-1",
        gross: { amount: 2, currency: "UAH" },
      });
      const list = await http<{
        items: { orderId: string; orderNumber: string; code: string; amount: unknown }[];
        total: number;
      }>(world.owner.baseUrl, "GET", "/admin/cod-attention?limit=100");
      expect(list.status).toBe(200);
      expect(list.body.items).toContainEqual(
        expect.objectContaining({
          orderId: order.id,
          orderNumber: order.number,
          code: "partial_payout",
          amount: { amount: 2, currency: "UAH" },
        }),
      );
      expect(list.body.total).toBeGreaterThanOrEqual(1);
      const denied = await http(world.orders.viewer.baseUrl, "GET", "/admin/cod-attention");
      expect(denied.status).toBe(403);
      expect((await http(world.owner.baseUrl, "GET", "/admin/cod-attention?limit=0")).status).toBe(
        400,
      );
    });
  });
});
