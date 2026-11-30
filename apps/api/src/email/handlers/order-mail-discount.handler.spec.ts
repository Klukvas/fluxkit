import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ORDER_READ_PORT, type AdminOrderView, type OrderReadPort } from "@fluxkit/core";
import { CLOCK } from "../../auth/clock.js";
import { LOCALE_CONFIG } from "../../common/locale.js";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { ShipmentWorld } from "../../test/shipment-world.js";
import { testEmailProviders } from "../../test/test-email-provider.js";
import { EmailOutbox } from "../outbox/index.js";
import { OrderMailHandler } from "./order-mail.handler.js";

/*
 * The discount members of the `order.placed` variables (discounts plan 11): what the handler freezes from the order read
 * model. The orders placed here are code-free; the read model's answer is overridden per test, so no discounted order (which
 * could not be deleted) is left behind.
 */
describe("order mail discount lines (real Postgres, the handler with an overridden order read)", () => {
  let world: ShipmentWorld;

  const owner = () => world.orders.owner;
  const database = () => owner().app.get<Database>(DRIZZLE);

  async function mails(orderId: string): Promise<{ variables: Record<string, unknown> }[]> {
    const result = await world.pool.query<{ variables: Record<string, unknown> }>(
      "select variables from email_message where order_id = $1 order by created_at, template_key",
      [orderId],
    );
    return result.rows;
  }

  function placeOrder() {
    const method = world.method.address_no_carrier;
    if (method === undefined) {
      throw new Error("Test setup bug: no method");
    }
    return world.orders.place([{ quantity: 1 }], { shipping: { methodCode: method.code } });
  }

  beforeAll(async () => {
    world = await ShipmentWorld.start({ extraEmailProviders: testEmailProviders() });
  });

  beforeEach(async () => {
    await world.pool.query("delete from email_message");
  });

  afterAll(async () => {
    try {
      await world.pool.query("delete from email_message");
    } finally {
      await world.stop();
    }
  });

  async function placedMail(override: (view: AdminOrderView) => AdminOrderView) {
    const placed = await placeOrder();
    const real = owner().app.get<OrderReadPort>(ORDER_READ_PORT);
    const view = override((await real.getOrder(placed.id)) as AdminOrderView);
    const handler = new OrderMailHandler(
      { getOrder: () => Promise.resolve(view) },
      owner().app.get(EmailOutbox),
      database(),
      owner().app.get(CLOCK),
      owner().app.get(LOCALE_CONFIG),
    );
    await handler.handle({
      id: randomUUID(),
      type: "order.placed",
      aggregateId: placed.id,
      payload: { orderId: placed.id, orderNumber: placed.number, status: "awaiting_payment" },
      occurredAt: new Date(),
      previousFailures: 0,
    });
    const [row] = await mails(placed.id);
    return row;
  }

  it("freezes the code and the split savings of a discount snapshot", async () => {
    const row = await placedMail((view) => ({
      ...view,
      discountTotal: { amount: -1_234, currency: view.currency },
      discounts: [
        {
          source: "coupons",
          sourceId: randomUUID(),
          revision: 1,
          code: "SAVE10",
          type: "percentage",
          merchandiseAmount: { amount: 1_234, currency: view.currency },
          shippingAmount: { amount: 0, currency: view.currency },
          totalAmount: { amount: 1_234, currency: view.currency },
        },
      ],
      merchandiseDiscountTotal: { amount: 1_234, currency: view.currency },
      shippingDiscountTotal: { amount: 0, currency: view.currency },
    }));
    expect(row?.variables).toMatchObject({
      discount: 1_234,
      discountLines: { code: "SAVE10", merchandise: 1_234, shipping: 0 },
    });
  });

  it("adds nothing for a code-free order or a legacy one (no snapshot)", async () => {
    const plain = await placedMail((view) => view);
    expect(plain?.variables).not.toHaveProperty("discountLines");
    const legacy = await placedMail((view) => ({
      ...view,
      discountTotal: { amount: -500, currency: view.currency },
      discounts: [],
      merchandiseDiscountTotal: null,
      shippingDiscountTotal: null,
    }));
    expect(legacy?.variables).toMatchObject({ discount: 500 });
    expect(legacy?.variables).not.toHaveProperty("discountLines");
  });
});
