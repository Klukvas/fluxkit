import type { ShipmentRow } from "../orders.repository.js";
import { CLOSED_SHIPMENT_STATUSES } from "./cod.repository.js";

/** The waybill statuses a COD order may be dispatched on: the carrier holds the parcel and it is not coming back. */
const DISPATCHABLE_SHIPMENT_STATUSES: readonly string[] = Object.freeze([
  "created",
  "in_transit",
  "arrived",
  "delivered",
]);

/** The carrier's answer is not in yet, or was lost: the waybill may or may not exist. */
const UNCERTAIN_SHIPMENT_STATUSES: readonly string[] = Object.freeze(["pending", "unknown"]);

/** Why a COD order can not be dispatched now (409 `rule_violation`, ADR 0063 §3). */
export type CodDispatchRefusal =
  "cod_waybill_required" | "cod_waybill_pending" | "cod_amount_mismatch";

export type CodDispatchAdmission =
  | { readonly ok: true; readonly shipmentId: string }
  | {
      readonly ok: false;
      readonly reason: CodDispatchRefusal;
      /** Set when the carrier did not echo the requested COD amount: the shipment of the `cod_amount_unconfirmed` item. */
      readonly unconfirmedShipmentId?: string;
    };

/**
 * Whether a COD order in `awaiting_payment` may be dispatched on its shipments (ADR 0063 §3), read under the order and
 * shipment locks. Exactly one active shipment (the partial unique index allows no more) whose waybill the carrier holds
 * (`created`, `in_transit`, `arrived`, `delivered`; never `returning`/`returned`), with no open operation claim, whose
 * requested COD amount equals the order total and whose carrier-confirmed amount equals the requested one. The stock
 * side (`reservation_not_active`, `awaiting_stock`) is the transition's `commit_all`.
 */
export function decideCodDispatch(
  order: { readonly totalAmount: number; readonly currency: string },
  shipments: readonly ShipmentRow[],
): CodDispatchAdmission {
  const active = shipments.filter(
    (row) => !(CLOSED_SHIPMENT_STATUSES as readonly string[]).includes(row.status),
  );
  const [waybill] = active;
  if (waybill === undefined) {
    return { ok: false, reason: "cod_waybill_required" };
  }
  if (active.length > 1) {
    throw new Error(
      "An order has more than one active shipment (the partial unique index forbids it)",
    );
  }
  if (waybill.operation !== null || UNCERTAIN_SHIPMENT_STATUSES.includes(waybill.status)) {
    return { ok: false, reason: "cod_waybill_pending" };
  }
  if (!DISPATCHABLE_SHIPMENT_STATUSES.includes(waybill.status)) {
    return { ok: false, reason: "cod_waybill_required" };
  }
  if (waybill.codAmount !== order.totalAmount || waybill.codCurrency !== order.currency) {
    // Not a COD waybill for this total (or none at all): a new label is needed, nothing for the carrier to confirm.
    return { ok: false, reason: "cod_amount_mismatch" };
  }
  if (
    waybill.codConfirmedAmount !== waybill.codAmount ||
    waybill.codConfirmedCurrency !== waybill.codCurrency
  ) {
    return { ok: false, reason: "cod_amount_mismatch", unconfirmedShipmentId: waybill.id };
  }
  return { ok: true, shipmentId: waybill.id };
}
