import { describe, expect, it } from "vitest";
import {
  CUSTOMER_EVENT_TYPES,
  DOMAIN_EVENT_HANDLER_METADATA,
  DOMAIN_EVENT_TYPE_PATTERN,
  ORDER_EVENT_TYPES,
  ORDER_PAYMENTS_PORT,
  buildOrderEventPayload,
  domainEventHandlerMetadata,
  orderEventTypeFor,
  orderEventTypeForTransition,
} from "./events.js";
import { ORDER_STATUSES, ORDER_TRANSITIONS } from "./status.js";

describe("event names", () => {
  it("are the events of ADR 0018 and 0063, dotted lower case (the database CHECK pattern)", () => {
    expect([...ORDER_EVENT_TYPES]).toEqual([
      "order.placed",
      "order.paid",
      "order.cancelled",
      "order.expired",
      "order.fulfilled",
      "order.cod_dispatched",
      "order.cod_settled",
    ]);
    expect([...CUSTOMER_EVENT_TYPES]).toEqual(["customer.registered"]);
    for (const type of [...ORDER_EVENT_TYPES, ...CUSTOMER_EVENT_TYPES]) {
      expect(type).toMatch(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/);
    }
    expect(Object.isFrozen(ORDER_EVENT_TYPES)).toBe(true);
  });

  it("the contract constants are the ones the plugins will import", () => {
    expect(DOMAIN_EVENT_HANDLER_METADATA).toBe("fluxkit:domain-event-handler");
    expect(ORDER_PAYMENTS_PORT).toBe("fluxkit:order-payments-port");
  });
});

describe("orderEventTypeFor", () => {
  it("maps the status an order enters to its event, and nothing else", () => {
    expect(orderEventTypeFor("awaiting_payment")).toBe("order.placed");
    expect(orderEventTypeFor("paid")).toBe("order.paid");
    expect(orderEventTypeFor("fulfilled")).toBe("order.fulfilled");
    expect(orderEventTypeFor("cancelled")).toBe("order.cancelled");
    expect(orderEventTypeFor("expired")).toBe("order.expired");
  });

  it("covers every status, one event each", () => {
    const types = ORDER_STATUSES.map((status) => orderEventTypeFor(status));
    expect(new Set(types).size).toBe(ORDER_STATUSES.length);
    for (const type of types) {
      expect(ORDER_EVENT_TYPES).toContain(type);
    }
  });

  it("refuses an unknown status (RangeError)", () => {
    expect(() => orderEventTypeFor("shipped" as never)).toThrow(RangeError);
  });
});

describe("orderEventTypeForTransition (ADR 0063 §2)", () => {
  const EXPECTED: Readonly<Record<string, string>> = {
    "(new)>awaiting_payment": "order.placed",
    "awaiting_payment>paid": "order.paid",
    "awaiting_payment>fulfilled_unpaid": "order.cod_dispatched",
    "fulfilled_unpaid>fulfilled": "order.cod_settled",
    "awaiting_payment>cancelled": "order.cancelled",
    "awaiting_payment>expired": "order.expired",
    "paid>fulfilled": "order.fulfilled",
    "paid>cancelled": "order.cancelled",
    "fulfilled_unpaid>cancelled": "order.cancelled",
  };

  it("gives every transition of the table its event, typed out from the ADR", () => {
    const actual = Object.fromEntries(
      ORDER_TRANSITIONS.map((rule) => [
        `${rule.from ?? "(new)"}>${rule.to}`,
        orderEventTypeForTransition(rule.from, rule.to, rule.method === "cod" ? "cod" : null),
      ]),
    );
    expect(actual).toEqual(EXPECTED);
  });

  it("a COD settlement is order.cod_settled, an online fulfilment stays order.fulfilled", () => {
    expect(orderEventTypeForTransition("fulfilled_unpaid", "fulfilled", "cod")).toBe(
      "order.cod_settled",
    );
    expect(orderEventTypeForTransition("paid", "fulfilled", "monobank")).toBe("order.fulfilled");
    expect(orderEventTypeForTransition("paid", "fulfilled", null)).toBe("order.fulfilled");
    expect(orderEventTypeForTransition("awaiting_payment", "fulfilled_unpaid", "cod")).toBe(
      "order.cod_dispatched",
    );
  });

  it("the shared steps of a COD order keep their events", () => {
    expect(orderEventTypeForTransition(null, "awaiting_payment", "cod")).toBe("order.placed");
    expect(orderEventTypeForTransition("awaiting_payment", "cancelled", "cod")).toBe(
      "order.cancelled",
    );
    expect(orderEventTypeForTransition("awaiting_payment", "expired", "cod")).toBe("order.expired");
    expect(orderEventTypeForTransition("fulfilled_unpaid", "cancelled", "cod")).toBe(
      "order.cancelled",
    );
  });

  it("the one-argument orderEventTypeFor stays: the event of the status entered", () => {
    expect(orderEventTypeFor("fulfilled_unpaid")).toBe("order.cod_dispatched");
    expect(orderEventTypeFor("fulfilled")).toBe("order.fulfilled");
  });

  it("a COD status on an order that is not COD, or an unknown status, is a bug (RangeError)", () => {
    expect(() => orderEventTypeForTransition("fulfilled_unpaid", "fulfilled", null)).toThrow(
      RangeError,
    );
    expect(() =>
      orderEventTypeForTransition("awaiting_payment", "fulfilled_unpaid", "monobank"),
    ).toThrow(RangeError);
    expect(() => orderEventTypeForTransition("shipped" as never, "fulfilled", null)).toThrow(
      RangeError,
    );
    expect(() => orderEventTypeForTransition("paid", "shipped" as never, null)).toThrow(RangeError);
    expect(() =>
      orderEventTypeForTransition("paid", "fulfilled", undefined as unknown as null),
    ).toThrow(RangeError);
  });

  it("a COD order never enters or leaves paid (RangeError): COD has no order.paid", () => {
    expect(() => orderEventTypeForTransition("awaiting_payment", "paid", "cod")).toThrow(
      RangeError,
    );
    expect(() => orderEventTypeForTransition("paid", "fulfilled", "cod")).toThrow(RangeError);
    expect(() => orderEventTypeForTransition("paid", "cancelled", "cod")).toThrow(RangeError);
    expect(orderEventTypeForTransition("awaiting_payment", "paid", "monobank")).toBe("order.paid");
    expect(orderEventTypeForTransition("paid", "cancelled", null)).toBe("order.cancelled");
  });

  it("a creation (from null) only enters awaiting_payment, whatever the method (RangeError)", () => {
    for (const method of [null, "monobank", "cod"]) {
      for (const to of ORDER_STATUSES.filter((status) => status !== "awaiting_payment")) {
        expect(() => orderEventTypeForTransition(null, to, method), `${method} ${to}`).toThrow(
          RangeError,
        );
      }
      expect(orderEventTypeForTransition(null, "awaiting_payment", method)).toBe("order.placed");
    }
  });
});

describe("buildOrderEventPayload", () => {
  const ids = {
    orderId: "5b1f2f0e-6a43-4a89-8f0e-1d2c3b4a5f60",
    orderNumber: "7K3M-9QX2",
    status: "paid" as const,
  };

  it("carries the order id, the number and the status, and nothing else (no personal data)", () => {
    const payload = buildOrderEventPayload(ids);
    expect(payload).toEqual({ orderId: ids.orderId, orderNumber: "7K3M-9QX2", status: "paid" });
    expect(Object.isFrozen(payload)).toBe(true);
  });

  it("drops anything extra a caller smuggles in", () => {
    const payload = buildOrderEventPayload({
      ...ids,
      email: "someone@example.com",
      phone: "380501234567",
    } as never);
    expect(Object.keys(payload).sort()).toEqual(["orderId", "orderNumber", "status"]);
  });

  it("carries the COD statuses the same way, nothing more", () => {
    const payload = buildOrderEventPayload({ ...ids, status: "fulfilled_unpaid" });
    expect(payload).toEqual({
      orderId: ids.orderId,
      orderNumber: "7K3M-9QX2",
      status: "fulfilled_unpaid",
    });
  });

  it("refuses a malformed id, number or status (RangeError)", () => {
    expect(() => buildOrderEventPayload({ ...ids, orderId: "not-a-uuid" })).toThrow(RangeError);
    expect(() => buildOrderEventPayload({ ...ids, orderNumber: "someone@example.com" })).toThrow(
      RangeError,
    );
    expect(() => buildOrderEventPayload({ ...ids, status: "shipped" as never })).toThrow(
      RangeError,
    );
  });
});

describe("domainEventHandlerMetadata", () => {
  it("lists the event types a handler receives, once each, frozen", () => {
    const metadata = domainEventHandlerMetadata(["order.paid", "order.paid", "order.expired"]);
    expect([...metadata.eventTypes]).toEqual(["order.paid", "order.expired"]);
    expect(Object.isFrozen(metadata)).toBe(true);
    expect(Object.isFrozen(metadata.eventTypes)).toBe(true);
  });

  it("refuses an empty list and a name the outbox could never hold (RangeError)", () => {
    expect(() => domainEventHandlerMetadata([])).toThrow(RangeError);
    expect(() => domainEventHandlerMetadata(["Order.Paid"])).toThrow(RangeError);
    expect(() => domainEventHandlerMetadata(["paid"])).toThrow(RangeError);
    expect(() => domainEventHandlerMetadata(["order.paid", 7 as never])).toThrow(RangeError);
  });

  it("the type pattern accepts every event of the contract", () => {
    for (const type of [...ORDER_EVENT_TYPES, ...CUSTOMER_EVENT_TYPES]) {
      expect(DOMAIN_EVENT_TYPE_PATTERN.test(type)).toBe(true);
    }
  });
});
