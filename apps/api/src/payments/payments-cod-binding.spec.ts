import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it } from "vitest";
import { reservationsOfOrder } from "../test/order-http.js";
import { PaymentWorld } from "../test/payment-world.js";

/**
 * A verified online success bound to a cash-on-delivery order (ADR 0063 §2): `markPaidIn` refuses every COD order with
 * `order_not_payable`, so the payment fact is KEPT and goes the late-payment way (attention and a full automatic
 * refund, core `decideOrderOutcome`), never `invalid_transition` and a rollback of the fact. Real Postgres.
 */
describe("payments: a success bound to a COD order (real Postgres)", () => {
  let world: PaymentWorld;

  beforeAll(async () => {
    world = await PaymentWorld.start();
  });

  beforeEach(() => {
    world.resetProvider();
  });

  afterEach(async () => {
    await world.orders.placed.cleanup();
  });

  afterAll(async () => {
    await world.stop();
  });

  it("keeps the success, refunds it in full with late_payment attention, and leaves the COD order and its stock alone", async () => {
    const placed = await world.place([{ quantity: 2, price: 1_500 }]);
    const { paymentId, invoiceId } = await world.created(placed);
    // The order became cash on delivery behind the attempt's back (checkout refuses the switch; data from another path).
    await world.pool.query(
      "update sales_order set payment_method = 'cod', cod_collection = 'carrier' where id = $1",
      [placed.id],
    );

    world.provider().setStatus(invoiceId, "succeeded");
    await world.notify(invoiceId);

    expect(await world.payment(paymentId)).toMatchObject({
      status: "succeeded",
      order_outcome: "order_not_payable",
      attention_code: "late_payment",
    });
    expect((await world.refundsOf(paymentId))[0]).toMatchObject({
      amount: 3_000,
      reason: "late_payment",
    });
    expect(await world.orderStatus(placed.id)).toMatchObject({
      status: "awaiting_payment",
      payment_reference: null,
    });
    expect((await reservationsOfOrder(world.pool, placed.id)).map((entry) => entry.status)).toEqual(
      ["active"],
    );
    expect(await world.eventTypes(placed.id)).toEqual(["order.placed"]);
  });
});
