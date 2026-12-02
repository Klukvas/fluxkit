import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DomainEventEnvelope } from "@fluxkit/core";
import { JobsRunner } from "../../jobs/jobs-runner.js";
import { CodShipments } from "../../test/cod-shipment-world.js";
import { http } from "../../test/http.js";
import { ShipmentWorld } from "../../test/shipment-world.js";
import { captureLogs } from "../../test/shipping-fixtures.js";
import { testEmailProviders, type TestEmailProvider } from "../../test/test-email-provider.js";
import { EmailProviderRegistry } from "../registry/index.js";
import { OrderMailHandler } from "./order-mail.handler.js";

interface MailRow {
  template_key: string;
  locale: string;
  recipient_kind: string;
  variables: Record<string, unknown>;
  dedupe_key: string | null;
  status: string;
}

/**
 * The cash-on-delivery mails (ADR 0063 step 5) through the real chain: the COD order actions write their domain events,
 * the dispatcher hands them to `OrderMailHandler`, the outbox stores one row per event and template, the sender renders
 * and sends through the in-repo test email provider. Real Postgres, the test carrier, guest orders (locale `uk`).
 */
describe("cash-on-delivery mails (real Postgres, domain events, the outbox)", () => {
  let world: ShipmentWorld;
  let cod: CodShipments;

  const owner = () => world.orders.owner;
  const provider = () => owner().app.get(EmailProviderRegistry).get() as TestEmailProvider;

  async function tick(): Promise<void> {
    const reports = await owner().app.get(JobsRunner).runAll(world.clock.now());
    for (const report of reports) {
      expect(report.ok, JSON.stringify(report)).toBe(true);
    }
  }

  async function mails(orderId: string): Promise<MailRow[]> {
    const result = await world.pool.query<MailRow>(
      `select template_key, locale, recipient_kind, variables, dedupe_key, status
         from email_message where order_id = $1 order by template_key`,
      [orderId],
    );
    return result.rows;
  }

  async function mailOf(orderId: string, templateKey: string): Promise<MailRow> {
    const rows = (await mails(orderId)).filter((row) => row.template_key === templateKey);
    expect(rows, templateKey).toHaveLength(1);
    return rows[0] as MailRow;
  }

  async function eventIdOf(orderId: string, type: string): Promise<string> {
    const result = await world.pool.query<{ id: string }>(
      "select id from domain_event where aggregate_id = $1 and type = $2",
      [orderId, type],
    );
    expect(result.rows, type).toHaveLength(1);
    return result.rows[0]?.id ?? "";
  }

  /** The text part of the one sent mail whose subject contains `subjectPart`. */
  function sentText(subjectPart: string): string {
    const sent = provider().sent.filter((entry) => entry.message.subject.includes(subjectPart));
    expect(sent, subjectPart).toHaveLength(1);
    return sent[0]?.message.text ?? "";
  }

  function settle(orderId: string, total: number) {
    return http(owner().baseUrl, "POST", `/admin/orders/${orderId}/cod-settlement`, {
      body: { payoutReference: "PAYOUT-1", gross: { amount: total, currency: "UAH" } },
    });
  }

  function close(orderId: string) {
    return http(owner().baseUrl, "POST", `/admin/orders/${orderId}/cod-closure`, {
      body: {
        disposition: "lost",
        reason: "The carrier lost the parcel.",
        evidenceReference: "Carrier claim 42",
      },
    });
  }

  /** An awaiting COD order with a created COD waybill, dispatched through the admin route. */
  async function dispatchedOrder() {
    const order = await cod.place("pickup", [{ quantity: 2, price: 1_500 }]);
    const created = await world.create(order.id);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const fulfilled = await world.orders.fulfil(order.id);
    expect(fulfilled.status, JSON.stringify(fulfilled.body)).toBe(200);
    expect(fulfilled.body.status).toBe("fulfilled_unpaid");
    return { order, shipment: created.body.shipment };
  }

  beforeAll(async () => {
    world = await ShipmentWorld.start({
      extraEmailProviders: testEmailProviders(),
      emailDeliveryTuning: { sendTimeoutMs: 500, sendsPerSecond: 1_000 },
    });
    cod = new CodShipments(world);
  });

  beforeEach(async () => {
    await world.pool.query("delete from domain_event where dispatched_at is null");
    await world.pool.query("delete from email_message");
    provider().reset();
    world.resetProviders();
    world.clock.advanceMinutes(1);
  });

  afterAll(async () => {
    try {
      await world.pool.query("delete from email_message");
    } finally {
      await world.stop();
    }
  });

  it("placed, label, dispatch and settlement: one mail each with the COD wording, and never order.paid or order.fulfilled", async () => {
    const logs = captureLogs();
    const order = await cod.place("pickup", [{ quantity: 2, price: 1_500 }]);
    await tick();
    const placed = await mailOf(order.id, "order.placed");
    expect(placed.variables).toMatchObject({ paymentMethod: "cod", payBefore: null, total: 3_000 });
    const placedText = sentText("прийнято");
    expect(placedText).toContain("Оплата при отриманні: ви сплачуєте 30.00 UAH");
    expect(placedText).toContain("Комісія за переказ сплачується окремо за тарифами перевізника.");
    expect(placedText).not.toContain("Оплатіть до");

    const created = await world.create(order.id);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    await tick();
    const label = await mailOf(order.id, "shipment.created");
    expect(label.variables).toMatchObject({
      paymentMethod: "cod",
      trackingNumber: created.body.shipment.trackingNumber,
    });
    const labelText = sentText("Етикетку");
    expect(labelText).toContain("Етикетку для відправлення підготовлено");
    expect(labelText).not.toContain("в дорозі");

    const fulfilled = await world.orders.fulfil(order.id);
    expect(fulfilled.body.status).toBe("fulfilled_unpaid");
    await tick();
    const dispatchedMail = await mailOf(order.id, "order.cod_dispatched");
    const dispatchEvent = await eventIdOf(order.id, "order.cod_dispatched");
    expect(dispatchedMail).toMatchObject({
      locale: "uk",
      recipient_kind: "guest",
      dedupe_key: `${dispatchEvent}:order.cod_dispatched`,
      status: "sent",
      variables: {
        orderNumber: order.number,
        currency: "UAH",
        total: 3_000,
        trackingNumber: created.body.shipment.trackingNumber,
        shipmentStatus: "created",
      },
    });
    const dispatchText = sentText("відправлено, оплата при отриманні");
    expect(dispatchText).toContain("Під час отримання сплатіть 30.00 UAH");
    expect(dispatchText).toContain("Ваше замовлення вже в дорозі");
    expect(dispatchText).toContain(created.body.shipment.trackingNumber ?? "never");
    expect(dispatchText).toContain(
      `https://shop.example.com/uk/order/${order.number}#t=${order.accessToken}`,
    );

    const settled = await settle(order.id, 3_000);
    expect(settled.status, JSON.stringify(settled.body)).toBe(200);
    await tick();
    const settledMail = await mailOf(order.id, "order.cod_settled");
    expect(settledMail).toMatchObject({
      status: "sent",
      dedupe_key: `${await eventIdOf(order.id, "order.cod_settled")}:order.cod_settled`,
      variables: { orderNumber: order.number, currency: "UAH", total: 3_000 },
    });
    const settledText = sentText("Оплату при отриманні");
    expect(settledText).toContain("отримав вашу оплату 30.00 UAH");
    expect(settledText).not.toContain("готуємо");

    expect((await mails(order.id)).map((row) => row.template_key)).toEqual([
      "order.cod_dispatched",
      "order.cod_settled",
      "order.placed",
      "shipment.created",
    ]);
    expect(provider().sent).toHaveLength(4);
    // Logs carry codes and ids only, never the address, the token or the link.
    logs.stop();
    for (const secret of [order.email, order.accessToken, "shop.example.com/uk/order"]) {
      expect(logs.text()).not.toContain(secret);
    }

    // A redelivered COD event (a direct call, twice) makes no second row.
    const handler = owner().app.get(OrderMailHandler);
    const envelope: DomainEventEnvelope = {
      id: dispatchEvent,
      type: "order.cod_dispatched",
      aggregateId: order.id,
      payload: { orderId: order.id, orderNumber: order.number, status: "fulfilled_unpaid" },
      occurredAt: new Date(),
      previousFailures: 1,
    };
    await handler.handle(envelope);
    await handler.handle(envelope);
    expect(await mails(order.id)).toHaveLength(4);
  });

  it("closed after dispatch: one order.cancelled mail that promises neither released stock nor a refund", async () => {
    const { order } = await dispatchedOrder();
    await tick();
    const closed = await close(order.id);
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    await tick();
    const mail = await mailOf(order.id, "order.cancelled");
    expect(mail.variables).toEqual({
      orderNumber: order.number,
      paymentMethod: "cod",
      codDispatched: true,
    });
    const text = sentText("скасовано");
    expect(text).toMatch(/посилку було відправлено, але .+ не отримав оплату при отриманні за неї/);
    expect(text).toContain("Сплачувати за це замовлення нічого не потрібно.");
    expect(text).not.toMatch(/звільнено|поверн/);
  });

  it("cancelled or expired before dispatch: reserved items released, nothing to pay, no payment deadline", async () => {
    const cancelledOrder = await cod.place();
    const cancelled = await world.orders.cancel(cancelledOrder.id);
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    await tick();
    expect((await mailOf(cancelledOrder.id, "order.cancelled")).variables).toEqual({
      orderNumber: cancelledOrder.number,
      paymentMethod: "cod",
      codDispatched: false,
    });
    const cancelText = sentText("скасовано");
    expect(cancelText).toContain("скасовано до відправлення, зарезервовані товари звільнено");
    expect(cancelText).toContain("Сплачувати нічого не потрібно.");

    const expiring = await cod.place();
    await cod.passDeadline(expiring.id);
    // The sweep expires the order and writes the event; the next tick surely delivers and sends its mail.
    await tick();
    await tick();
    expect(await cod.orderStatus(expiring.id)).toBe("expired");
    expect((await mailOf(expiring.id, "order.expired")).variables).toMatchObject({
      paymentMethod: "cod",
      codDispatched: false,
    });
    const expiredText = sentText("втратило чинність");
    expect(expiredText).toContain("не відправив замовлення");
    expect(expiredText).not.toContain("не отримав оплату");
  });
  it("a dispatch mail sent when the pinned waybill already reads delivered uses the neutral wording (step 5 review)", async () => {
    const { order, shipment } = await dispatchedOrder();
    await world.pool.query("update shipment set status = 'delivered' where id = $1", [shipment.id]);
    await tick();
    expect((await mailOf(order.id, "order.cod_dispatched")).variables).toMatchObject({
      shipmentStatus: "delivered",
    });
    const text = sentText("відправлено, оплата при отриманні");
    expect(text).toContain("Замовлення передано перевізнику");
    expect(text).toContain("Це замовлення сплачується при отриманні: 30.00 UAH");
    expect(text).not.toMatch(/в дорозі|Під час отримання сплатіть/);
  });

  it("a dispatch mail handled after settlement uses the neutral wording even when the waybill does not read delivered (PR3a review)", async () => {
    const { order, shipment } = await dispatchedOrder();
    const settled = await settle(order.id, 3_000);
    expect(settled.status, JSON.stringify(settled.body)).toBe(200);
    const waybill = await world.pool.query<{ status: string }>(
      "select status from shipment where id = $1",
      [shipment.id],
    );
    expect(waybill.rows[0]?.status).not.toBe("delivered");
    await tick();
    expect((await mailOf(order.id, "order.cod_dispatched")).variables).toMatchObject({
      shipmentStatus: "delivered",
    });
    const text = sentText("відправлено, оплата при отриманні");
    expect(text).toContain("Замовлення передано перевізнику");
    expect(text).not.toMatch(/в дорозі|Під час отримання сплатіть/);
  });

  it("no dispatch mail for an order already cancelled when the event is handled; its cancellation mail still goes (step 5 review)", async () => {
    const logs = captureLogs();
    const { order } = await dispatchedOrder();
    const closed = await close(order.id);
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    await tick();
    logs.stop();
    expect((await mails(order.id)).map((row) => row.template_key)).toEqual([
      "order.cancelled",
      "order.placed",
      "shipment.created",
    ]);
    expect(logs.text()).toContain("no mail (order_cancelled)");
  });

  it("cancelled after its waybill came back before dispatch: the neutral 'parcel came back' wording (step 5 review)", async () => {
    const order = await cod.place();
    const shipment = await world.created(order.id);
    await world.pool.query("update shipment set status = 'returned' where id = $1", [shipment.id]);
    const cancelled = await world.orders.cancel(order.id);
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    await tick();
    expect((await mailOf(order.id, "order.cancelled")).variables).toEqual({
      orderNumber: order.number,
      paymentMethod: "cod",
      codDispatched: false,
      codParcelReturned: true,
    });
    const text = sentText("скасовано");
    expect(text).toContain("Посилка повернулася до");
    expect(text).not.toContain("відправлено вам");
    expect(text).not.toContain("скасовано до відправлення");
  });
});
