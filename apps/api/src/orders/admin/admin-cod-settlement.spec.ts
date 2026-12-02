import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodWorld } from "../../test/cod-world.js";
import { orderRow } from "../../test/order-http.js";

const UAH = (amount: number) => ({ amount, currency: "UAH" });

/**
 * `POST /admin/orders/{id}/cod-settlement` (ADR 0063 §3, §4): the payout line, replay and conflict, partial payout and
 * payout after closure as attention, and the races. Real Postgres.
 */
describe("COD settlement (real Postgres)", () => {
  let world: CodWorld;

  beforeAll(async () => {
    world = await CodWorld.start();
  });

  afterAll(async () => {
    await world.stop();
  });

  it("settles: fulfilled, paidAt and the canonical reference set, fulfilledAt and the stock untouched, one payout line, order.cod_settled once", async () => {
    const order = await world.dispatched([{ quantity: 2 }]);
    const before = await world.snapshot(order);
    const waybill = await world.pool.query<{ tracking_number: string }>(
      "select tracking_number from shipment where id = $1",
      [order.shipmentId],
    );

    // A decomposed "й" (и + U+0306) and surrounding spaces: stored as the NFC, trimmed text.
    const result = await world.settle(
      order.id,
      { payoutReference: "  Виплата-й 7  ", gross: UAH(order.total), net: UAH(order.total - 150) },
      world.orders.manager,
    );
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.body).toMatchObject({
      status: "fulfilled",
      paymentReference: "Виплата-й 7",
      codShipmentId: order.shipmentId,
      codPayout: {
        payoutReference: "Виплата-й 7",
        gross: UAH(order.total),
        net: UAH(order.total - 150),
      },
    });
    const after = await world.snapshot(order);
    expect(after.row.fulfilled_at, "dispatch time stays").toEqual(before.row.fulfilled_at);
    expect(after.row.paid_at).not.toBeNull();
    expect(after.reservations, "no second commit").toEqual(before.reservations);
    expect(after.levels).toEqual(before.levels);
    expect(after.movements).toEqual(before.movements);
    expect(after.payouts).toEqual([
      {
        shipment_id: order.shipmentId,
        carrier: "cod_test_carrier",
        waybill: waybill.rows[0]?.tracking_number,
        payout_reference: "Виплата-й 7",
        gross_amount: order.total,
        net_amount: order.total - 150,
        currency: "UAH",
        created_by: world.orders.managerId,
      },
    ]);
    expect(after.events).toEqual(["order.placed", "order.cod_dispatched", "order.cod_settled"]);
    expect(after.changes.at(-1)).toMatchObject({
      from_status: "fulfilled_unpaid",
      to_status: "fulfilled",
      actor_type: "admin",
      actor_admin_id: world.orders.managerId,
    });
  });

  it("replays the identical payout (omitted net = stored null) and refuses any other as cod_payout_conflict", async () => {
    const order = await world.dispatched();
    const body = { payoutReference: "BATCH-1", gross: UAH(order.total) };
    expect((await world.settle(order.id, body)).status).toBe(200);
    const settled = await world.snapshot(order);

    const replay = await world.settle(order.id, { ...body, payoutReference: " BATCH-1 " });
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body.status).toBe("fulfilled");
    for (const conflict of [
      { ...body, payoutReference: "BATCH-2" },
      { ...body, payoutReference: "batch-1" },
      { ...body, net: UAH(order.total) },
      { ...body, gross: UAH(order.total + 1) },
    ]) {
      const refused = await world.settle(order.id, conflict);
      expect(refused.status, JSON.stringify(conflict)).toBe(409);
      expect(refused.body).toMatchObject({ code: "rule_violation", rule: "cod_payout_conflict" });
    }
    expect(await world.snapshot(order)).toEqual(settled);
  });

  it("a stored net with an omitted net is a conflict", async () => {
    const order = await world.dispatched();
    const body = { payoutReference: "NET-1", gross: UAH(order.total), net: UAH(order.total - 10) };
    expect((await world.settle(order.id, body)).status).toBe(200);
    const refused = await world.settle(order.id, {
      payoutReference: "NET-1",
      gross: UAH(order.total),
    });
    expect(refused.body).toMatchObject({ rule: "cod_payout_conflict" });
  });

  it("a surplus is amount_mismatch without attention; a partial payout is amount_mismatch with one partial_payout item", async () => {
    const order = await world.dispatched();
    const before = await world.snapshot(order);
    const surplus = await world.settle(order.id, {
      payoutReference: "S-1",
      gross: UAH(order.total + 1),
    });
    expect(surplus.status).toBe(409);
    expect(surplus.body).toMatchObject({ code: "rule_violation", rule: "amount_mismatch" });
    expect(await world.attentionOf(order.id)).toEqual([]);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const partial = await world.settle(order.id, {
        payoutReference: "P-1",
        gross: UAH(order.total - 300),
      });
      expect(partial.status).toBe(409);
      expect(partial.body).toMatchObject({ rule: "amount_mismatch" });
    }
    expect(await world.attentionOf(order.id)).toEqual([
      expect.objectContaining({
        code: "partial_payout",
        shipment_id: order.shipmentId,
        payout_reference: "P-1",
        amount: order.total - 300,
        currency: "UAH",
        resolved_at: null,
      }),
    ]);
    const after = await world.snapshot(order);
    expect(
      { ...after, attention: [] },
      "the order stays fulfilled_unpaid, nothing else changes",
    ).toEqual(before);
  });

  it("validates the body: reference characters (named in the message), positive gross, net from 0 to the gross in its currency", async () => {
    const order = await world.dispatched();
    const invalid = await world.settle(order.id, {
      payoutReference: "A​B",
      gross: UAH(order.total),
    });
    expect(invalid.status).toBe(400);
    expect(JSON.stringify(invalid.body.errors)).toMatch(
      /letters, digits, punctuation, symbols and spaces/,
    );
    for (const body of [
      { payoutReference: "   ", gross: UAH(order.total) },
      { payoutReference: "x".repeat(129), gross: UAH(order.total) },
      { payoutReference: "OK", gross: UAH(0) },
      { payoutReference: "OK", gross: UAH(order.total), net: UAH(order.total + 1) },
      { payoutReference: "OK", gross: UAH(order.total), net: { amount: 1, currency: "EUR" } },
      { payoutReference: "OK", gross: UAH(order.total), extra: true },
    ]) {
      const refused = await world.settle(order.id, body);
      expect(refused.status, JSON.stringify(body)).toBe(400);
      expect(refused.body.code).toBe("validation_failed");
    }
    expect((await orderRow(world.pool, order.number)).status).toBe("fulfilled_unpaid");
  });

  it("other statuses and non-COD orders are invalid_transition", async () => {
    const awaiting = await world.cod();
    const online = await world.orders.place();
    for (const order of [awaiting, online]) {
      const refused = await world.settle(order.id, {
        payoutReference: "X",
        gross: UAH(order.total),
      });
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ rule: "invalid_transition" });
    }
  });

  it("a payout for a closed COD order is cod_order_closed and recorded once as payout_after_closure; no line, no change, no event", async () => {
    const order = await world.dispatched();
    expect(
      (
        await world.close(order.id, {
          disposition: "lost",
          reason: "Lost",
          evidenceReference: "ACT-1",
        })
      ).status,
    ).toBe(200);
    const closed = await world.snapshot(order);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const refused = await world.settle(order.id, {
        payoutReference: "LATE-1",
        gross: UAH(order.total),
      });
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: "rule_violation", rule: "cod_order_closed" });
    }
    const after = await world.snapshot(order);
    expect(after.attention).toEqual([
      expect.objectContaining({
        code: "payout_after_closure",
        payout_reference: "LATE-1",
        amount: order.total,
        currency: "UAH",
      }),
    ]);
    expect({ ...after, attention: [] }).toEqual(closed);
    expect(after.row.paid_at).toBeNull();
  });

  it("one batch reference settles orders with distinct waybills; one waybill never settles two orders", async () => {
    const first = await world.dispatched();
    const second = await world.dispatched();
    for (const order of [first, second]) {
      const result = await world.settle(order.id, {
        payoutReference: "NP-BATCH-77",
        gross: UAH(order.total),
      });
      expect(result.status, JSON.stringify(result.body)).toBe(200);
    }
    const [line] = await world.payoutsOf(first.id);
    // The waybill key: a line for another dispatched order (its own total, currency and pinned shipment) that names the
    // first order's carrier waybill is refused by the database (unique key).
    const third = await world.dispatched();
    await expect(
      world.pool.query(
        `insert into cod_payout (order_id, shipment_id, carrier, waybill, payout_reference, gross_amount, currency)
         values ($1, $2, $3, $4, 'OTHER', $5, 'UAH')`,
        [third.id, third.shipmentId, line?.carrier, line?.waybill, third.total],
      ),
    ).rejects.toThrow(/cod_payout_carrier_waybill_key/);
  });

  it("two parallel identical settlements: one settles, the other replays; one line and one event", async () => {
    const order = await world.dispatched();
    const other = await world.orders.extraOwnerApp();
    const body = { payoutReference: "RACE-1", gross: UAH(order.total) };
    const results = await Promise.all([
      world.settle(order.id, body),
      world.settle(order.id, body, other),
    ]);
    expect(results.map((result) => result.status)).toEqual([200, 200]);
    expect(await world.payoutsOf(order.id)).toHaveLength(1);
    expect(
      (await world.snapshot(order)).events.filter((type) => type === "order.cod_settled"),
    ).toHaveLength(1);
  });

  it("settlement against closure in parallel: exactly one wins; the loser changes nothing", async () => {
    const order = await world.dispatched();
    const other = await world.orders.extraOwnerApp();
    const [settled, closed] = await Promise.all([
      world.settle(order.id, { payoutReference: "RACE-2", gross: UAH(order.total) }),
      world.close(
        order.id,
        { disposition: "lost", reason: "Lost", evidenceReference: "ACT-9" },
        other,
      ),
    ]);
    const row = await orderRow(world.pool, order.number);
    if (settled.status === 200) {
      expect(closed.status).toBe(409);
      expect(closed.body).toMatchObject({ rule: "invalid_transition" });
      expect(row).toMatchObject({ status: "fulfilled", cod_closure_disposition: null });
      expect(await world.attentionOf(order.id)).toEqual([]);
    } else {
      expect(closed.status).toBe(200);
      expect(settled.body).toMatchObject({ rule: "cod_order_closed" });
      expect(row).toMatchObject({
        status: "cancelled",
        cod_closure_disposition: "lost",
        paid_at: null,
      });
      expect((await world.attentionOf(order.id)).map((item) => item.code)).toEqual([
        "payout_after_closure",
      ]);
      expect(await world.payoutsOf(order.id)).toEqual([]);
    }
  });
});
