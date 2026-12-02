import { describe, expect, it } from "vitest";
import type { ShipmentRow } from "../orders.repository.js";
import { decideCodDispatch } from "./cod-dispatch.js";

const ORDER = { totalAmount: 5_000, currency: "UAH" };

function shipment(overrides: Partial<ShipmentRow> = {}): ShipmentRow {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    orderId: "00000000-0000-4000-8000-0000000000aa",
    providerCode: "carrier",
    integrationCredentialVersionId: null,
    providerService: null,
    status: "created",
    origin: "api",
    carrierStatusCode: null,
    carrierStatusAt: null,
    trackingNumber: "TN1",
    providerRef: null,
    clientReference: "AAAA-BBBB",
    declaredValueAmount: 0,
    currency: "UAH",
    carrierCostAmount: null,
    payer: "sender",
    weightGrams: 1,
    lengthMm: 1,
    widthMm: 1,
    heightMm: 1,
    seats: 1,
    createdBy: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    cancelledAt: null,
    deliveredAt: null,
    nextTrackAt: null,
    trackingAttempts: 0,
    operation: null,
    operationToken: null,
    operationClaimedAt: null,
    codAmount: 5_000,
    codCurrency: "UAH",
    codBankProfileVersionId: null,
    codConfirmedAmount: 5_000,
    codConfirmedCurrency: "UAH",
    ...overrides,
  };
}

describe("decideCodDispatch (ADR 0063 §3)", () => {
  it("admits the one active, carrier-held, confirmed waybill and names it", () => {
    for (const status of ["created", "in_transit", "arrived", "delivered"]) {
      expect(decideCodDispatch(ORDER, [shipment({ status })])).toEqual({
        ok: true,
        shipmentId: "00000000-0000-4000-8000-000000000001",
      });
    }
  });

  it("ignores cancelled and failed shipments: none left is cod_waybill_required", () => {
    expect(decideCodDispatch(ORDER, [])).toEqual({ ok: false, reason: "cod_waybill_required" });
    expect(
      decideCodDispatch(ORDER, [shipment({ status: "cancelled" }), shipment({ status: "failed" })]),
    ).toEqual({ ok: false, reason: "cod_waybill_required" });
    expect(
      decideCodDispatch(ORDER, [
        shipment({ status: "failed", id: "00000000-0000-4000-8000-000000000009" }),
        shipment(),
      ]),
    ).toMatchObject({ ok: true, shipmentId: "00000000-0000-4000-8000-000000000001" });
  });

  it("a parcel coming back is never dispatched (cod_waybill_required)", () => {
    for (const status of ["returning", "returned"]) {
      expect(decideCodDispatch(ORDER, [shipment({ status })])).toEqual({
        ok: false,
        reason: "cod_waybill_required",
      });
    }
  });

  it("an open claim or an uncertain waybill is cod_waybill_pending", () => {
    expect(decideCodDispatch(ORDER, [shipment({ status: "pending" })])).toEqual({
      ok: false,
      reason: "cod_waybill_pending",
    });
    expect(decideCodDispatch(ORDER, [shipment({ status: "unknown" })])).toEqual({
      ok: false,
      reason: "cod_waybill_pending",
    });
    const claim = {
      operation: "cancel",
      operationToken: "00000000-0000-4000-8000-0000000000cc",
      operationClaimedAt: new Date(0),
    };
    expect(decideCodDispatch(ORDER, [shipment(claim)])).toEqual({
      ok: false,
      reason: "cod_waybill_pending",
    });
  });

  it("a requested amount other than the total is a mismatch with nothing for the carrier to confirm", () => {
    for (const overrides of [
      { codAmount: 4_999 },
      { codCurrency: "EUR" },
      { codAmount: null, codCurrency: null, codConfirmedAmount: null, codConfirmedCurrency: null },
    ]) {
      expect(decideCodDispatch(ORDER, [shipment(overrides)])).toEqual({
        ok: false,
        reason: "cod_amount_mismatch",
      });
    }
  });

  it("a missing or different carrier echo is a mismatch that names the shipment for attention", () => {
    for (const overrides of [
      { codConfirmedAmount: null, codConfirmedCurrency: null },
      { codConfirmedAmount: 4_000 },
      { codConfirmedCurrency: "EUR" },
    ]) {
      expect(decideCodDispatch(ORDER, [shipment(overrides)])).toEqual({
        ok: false,
        reason: "cod_amount_mismatch",
        unconfirmedShipmentId: "00000000-0000-4000-8000-000000000001",
      });
    }
  });

  it("two active shipments are damaged data (the partial unique index forbids them)", () => {
    expect(() =>
      decideCodDispatch(ORDER, [
        shipment(),
        shipment({ id: "00000000-0000-4000-8000-000000000002" }),
      ]),
    ).toThrow(/more than one active shipment/);
  });
});
