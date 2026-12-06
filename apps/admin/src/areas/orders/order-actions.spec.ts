import { ADMIN_OPERATIONS, type AdminShipment } from "@fluxkit/api-client";
import {
  ORDER_STATUSES,
  ROLE_PERMISSIONS,
  decideTransition,
  type OrderOperation,
  type OrderStatus,
} from "@fluxkit/core";
import { describe, expect, it } from "vitest";
import {
  canCloseOrderDialog,
  dispatchableCodShipment,
  isCodOrder,
  ORDER_ACTIONS,
  ORDER_ACTION_OPERATIONS,
  ORDER_ACTION_TARGETS,
  offeredActions,
  type OrderAction,
  type OrderActionFacts,
} from "./order-actions";

const OWNER = [...ROLE_PERMISSIONS.owner];
const MANAGER = [...ROLE_PERMISSIONS.manager];
const VIEWER = [...ROLE_PERMISSIONS.viewer];

const UAH = (amount: number) => ({ amount, currency: "UAH" });
const TOTAL = UAH(3998);

function waybill(overrides: Partial<AdminShipment> = {}): AdminShipment {
  return {
    id: "s1",
    origin: "api",
    status: "created",
    providerCode: "fake",
    providerService: null,
    trackingNumber: "FAKE000001",
    carrierStatusCode: null,
    carrierStatusAt: null,
    clientReference: "7K3M-9QX2",
    declaredValue: TOTAL,
    carrierCost: null,
    cod: TOTAL,
    codConfirmed: TOTAL,
    operation: null,
    payer: "recipient",
    weightGrams: 1500,
    lengthMm: 300,
    widthMm: 200,
    heightMm: 100,
    seats: 1,
    createdBy: null,
    createdAt: "2026-10-25T11:00:00.000Z",
    updatedAt: "2026-10-25T11:00:00.000Z",
    cancelledAt: null,
    deliveredAt: null,
    nextTrackAt: null,
    history: [],
    ...overrides,
  };
}

function facts(
  status: OrderStatus,
  paymentMethod: string | null = null,
  shipments: AdminShipment[] = [],
): OrderActionFacts {
  return { status, paymentMethod, total: TOTAL, shipments };
}

/** core's operation of each COD action (settlement and closure are not generic transitions, ADR 0063 §2). */
const OPERATION: Partial<Record<OrderAction, OrderOperation>> = {
  settleCod: "cod_settlement",
  closeCod: "cod_closure",
};

const coreAllows = (status: OrderStatus, method: string | null) =>
  ORDER_ACTIONS.filter(
    (action) =>
      decideTransition(status, ORDER_ACTION_TARGETS[action], "admin", method, OPERATION[action]).ok,
  );

describe("order actions offered per status (hints: the server decides)", () => {
  it("names the API operation of each action, all of them orders.write", () => {
    expect(ORDER_ACTION_OPERATIONS).toEqual({
      markPaid: "markOrderPaid",
      markFulfilled: "markOrderFulfilled",
      dispatchCod: "markOrderFulfilled",
      settleCod: "settleCodOrder",
      closeCod: "closeCodOrder",
      cancel: "cancelOrder",
    });
    for (const action of ORDER_ACTIONS) {
      expect(ADMIN_OPERATIONS[ORDER_ACTION_OPERATIONS[action]].permission, action).toBe(
        "orders.write",
      );
    }
  });

  it("offers exactly what core's status table lets an admin do for an order not paid on delivery", () => {
    for (const method of [null, "monobank", "manual"]) {
      for (const status of ORDER_STATUSES) {
        expect(offeredActions(facts(status, method), OWNER), `${method} ${status}`).toEqual(
          coreAllows(status, method),
        );
      }
    }
  });

  it("offers per status, spelled out", () => {
    const table: Record<OrderStatus, string[]> = {
      awaiting_payment: ["markPaid", "cancel"],
      paid: ["markFulfilled", "cancel"],
      fulfilled: [],
      cancelled: [],
      expired: [],
      fulfilled_unpaid: [],
    };
    for (const status of ORDER_STATUSES) {
      expect(offeredActions(facts(status), MANAGER), status).toEqual(table[status]);
    }
  });

  it("offers nothing without orders.write (viewer, signed out, read-only)", () => {
    for (const status of ORDER_STATUSES) {
      for (const method of [null, "cod"]) {
        expect(offeredActions(facts(status, method), VIEWER), status).toEqual([]);
        expect(offeredActions(facts(status, method), null), status).toEqual([]);
        expect(offeredActions(facts(status, method), ["orders.read"]), status).toEqual([]);
      }
    }
    expect(offeredActions(facts("awaiting_payment"), ["orders.write"])).toEqual([
      "markPaid",
      "cancel",
    ]);
  });
});

describe("cash-on-delivery actions (ADR 0063 §3; hints: the server decides)", () => {
  it("offers what core allows for a COD order, narrowed by the shipment rules of dispatch and cancel", () => {
    for (const status of ORDER_STATUSES) {
      const core = coreAllows(status, "cod");
      // A dispatchable waybill: dispatch is offered, cancel is not (`cod_waybill_pending`).
      expect(offeredActions(facts(status, "cod", [waybill()]), OWNER), status).toEqual(
        core.filter((action) => action !== "cancel"),
      );
      // No waybill: cancel is offered, dispatch is not (`cod_waybill_required`).
      expect(offeredActions(facts(status, "cod"), OWNER), status).toEqual(
        core.filter((action) => action !== "dispatchCod"),
      );
    }
  });

  it("offers per status, spelled out: never mark-paid, dispatch instead of fulfil, payout and closure once dispatched", () => {
    expect(offeredActions(facts("awaiting_payment", "cod"), MANAGER)).toEqual(["cancel"]);
    expect(offeredActions(facts("awaiting_payment", "cod", [waybill()]), MANAGER)).toEqual([
      "dispatchCod",
    ]);
    expect(offeredActions(facts("fulfilled_unpaid", "cod", [waybill()]), MANAGER)).toEqual([
      "settleCod",
      "closeCod",
    ]);
    for (const status of ["fulfilled", "cancelled", "expired"] as const) {
      expect(offeredActions(facts(status, "cod", [waybill()]), MANAGER), status).toEqual([]);
    }
  });

  it("offers the dispatch only for a waybill the carrier holds with the confirmed order total and no open operation", () => {
    const offered = (shipment: AdminShipment) =>
      offeredActions(facts("awaiting_payment", "cod", [shipment]), MANAGER);
    for (const status of ["created", "in_transit", "arrived", "delivered"] as const) {
      expect(offered(waybill({ status })), status).toEqual(["dispatchCod"]);
    }
    // A live waybill that cannot be dispatched still blocks the cancel: nothing is offered.
    for (const status of ["pending", "unknown", "returning"] as const) {
      expect(offered(waybill({ status })), status).toEqual([]);
    }
    expect(offered(waybill({ codConfirmed: null }))).toEqual([]);
    expect(offered(waybill({ codConfirmed: UAH(3000) }))).toEqual([]);
    expect(offered(waybill({ cod: UAH(3000), codConfirmed: UAH(3000) }))).toEqual([]);
    expect(
      offered(waybill({ operation: { kind: "cancel", claimedAt: "2026-10-25T11:00:00.000Z" } })),
    ).toEqual([]);
    // A COD waybill that came back is not active: the order may be cancelled or get a new label.
    expect(offered(waybill({ status: "returned" }))).toEqual(["cancel"]);
    expect(offered(waybill({ status: "failed" }))).toEqual(["cancel"]);
  });

  it("names the waybill a dispatch would pin", () => {
    const pinned = waybill({ id: "live" });
    expect(
      dispatchableCodShipment({
        total: TOTAL,
        shipments: [waybill({ id: "old", status: "failed" }), pinned],
      }),
    ).toBe(pinned);
    expect(dispatchableCodShipment({ total: TOTAL, shipments: [] })).toBeNull();
  });

  it("recognises a COD order by its stored method only", () => {
    expect(isCodOrder({ paymentMethod: "cod" })).toBe(true);
    for (const method of [null, undefined, "monobank", "COD"]) {
      expect(isCodOrder({ paymentMethod: method }), String(method)).toBe(false);
    }
  });
});

describe("canCloseOrderDialog (step 13 review, G15)", () => {
  it("keeps a dialog open while its write runs, from the start of the write to its answer", () => {
    expect(canCloseOrderDialog({ busy: true, writing: false })).toBe(false);
    expect(canCloseOrderDialog({ busy: false, writing: true })).toBe(false);
    expect(canCloseOrderDialog({ busy: true, writing: true })).toBe(false);
    expect(canCloseOrderDialog({ busy: false, writing: false })).toBe(true);
  });
});
