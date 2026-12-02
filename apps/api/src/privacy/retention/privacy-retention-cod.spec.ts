import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodWorld } from "../../test/cod-world.js";
import type { PlacedForAdmin } from "../../test/admin-orders-world.js";
import { PrivacyRetentionService } from "./privacy-retention.service.js";

const DAY = 24 * 60 * 60 * 1000;

/**
 * Job 12's candidate query for cash-on-delivery orders (ADR 0063 §9): a COD order closes at its settlement (`paid_at`)
 * or its closure (`cancelled_at`), never at its dispatch (`fulfilled_at`), the same closing time core
 * `orderFinalDate` uses. Real Postgres.
 */
describe("retention candidates of COD orders (real Postgres)", () => {
  let world: CodWorld;
  let retention: PrivacyRetentionService;
  const now = new Date();
  const cutoff = new Date(now.getTime() - 100 * DAY);
  const longAgo = new Date(now.getTime() - 400 * DAY);
  const recently = new Date(now.getTime() - 10 * DAY);

  beforeAll(async () => {
    world = await CodWorld.start();
    retention = world.owner.app.get(PrivacyRetentionService);
  });

  afterAll(async () => {
    await world.stop();
  });

  /** Moves the order's placement and dispatch far into the past; `columns` sets the closing times. */
  async function dated(placed: PlacedForAdmin, columns: { paidAt?: Date; cancelledAt?: Date }) {
    await world.pool.query(
      `update sales_order
          set placed_at = $2::timestamptz - interval '1 day', expires_at = $2, fulfilled_at = $2,
              paid_at = coalesce($3, paid_at), cancelled_at = coalesce($4, cancelled_at)
        where id = $1`,
      [placed.id, longAgo, columns.paidAt ?? null, columns.cancelledAt ?? null],
    );
  }

  async function isCandidate(orderId: string): Promise<boolean> {
    return (await retention.candidates(cutoff, null, 100_000)).includes(orderId);
  }

  it("a settled COD order dispatched long ago but paid out recently is not a candidate; paid out long ago it is", async () => {
    const recent = await world.dispatched();
    const old = await world.dispatched();
    for (const order of [recent, old]) {
      const settled = await world.settle(order.id, {
        payoutReference: `RET-${order.number}`,
        gross: { amount: order.total, currency: "UAH" },
      });
      expect(settled.status, JSON.stringify(settled.body)).toBe(200);
    }
    await dated(recent, { paidAt: recently });
    await dated(old, { paidAt: new Date(longAgo.getTime() + DAY) });
    expect(await isCandidate(recent.id)).toBe(false);
    expect(await isCandidate(old.id)).toBe(true);
  });

  it("a COD order closed recently after an old dispatch is not a candidate; closed long ago it is", async () => {
    const recent = await world.dispatched();
    const old = await world.dispatched();
    for (const order of [recent, old]) {
      const closed = await world.close(order.id, {
        disposition: "lost",
        reason: "Lost",
        evidenceReference: "ACT",
      });
      expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    }
    await dated(recent, { cancelledAt: recently });
    await dated(old, { cancelledAt: new Date(longAgo.getTime() + DAY) });
    expect(await isCandidate(recent.id)).toBe(false);
    expect(await isCandidate(old.id)).toBe(true);
  });

  it.each(["settled", "closed"] as const)(
    "anonymises %s manual COD contact when the waybill is still created, but keeps API shipments' rules",
    async (outcome) => {
      for (const origin of ["manual", "api"] as const) {
        const order = await world.dispatched();
        await world.pool.query(
          "update shipment set origin = $2, next_track_at = $3 where id = $1",
          [order.shipmentId, origin, now],
        );
        if (origin === "manual") {
          // A cabinet number never found by tracking stays created through the final order action.
          await world.pool.query("update sales_order set cod_collection = 'manual' where id = $1", [
            order.id,
          ]);
        }
        const finalAt = new Date(longAgo.getTime() + DAY);
        const result =
          outcome === "settled"
            ? await world.settle(order.id, {
                payoutReference: `RET-${order.number}`,
                gross: { amount: order.total, currency: "UAH" },
              })
            : await world.close(order.id, {
                disposition: "lost",
                reason: "Lost",
                evidenceReference: "ACT 42",
              });
        expect(result.status, JSON.stringify(result.body)).toBe(200);
        await dated(order, outcome === "settled" ? { paidAt: finalAt } : { cancelledAt: finalAt });
        expect(await isCandidate(order.id)).toBe(true);
        const shipped = await world.pool.query(
          "select status, next_track_at from shipment where id = $1",
          [order.shipmentId],
        );
        expect(shipped.rows).toEqual([
          { status: "created", next_track_at: origin === "manual" ? null : now },
        ]);
        expect(await retention.anonymiseIfDue(order.id, cutoff, now)).toBe(
          origin === "manual" ? "anonymised" : "blocked",
        );
        const contact = await world.pool.query(
          "select email, contact_erased_at from sales_order where id = $1",
          [order.id],
        );
        expect(contact.rows).toEqual([
          origin === "manual"
            ? { email: null, contact_erased_at: now }
            : { email: order.email, contact_erased_at: null },
        ]);
      }
    },
  );
});
