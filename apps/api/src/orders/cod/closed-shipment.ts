import { sql } from "drizzle-orm";
import { isCodPaymentMethod } from "@fluxkit/core";
import { shipment } from "../../database/schema/index.js";

/**
 * When a shipment stops holding its order (ADR 0029 owner answer 9; ADR 0063, step 3 review): `cancelled` and `failed`
 * for every shipment, and `returned` for a COD one (the parcel came back, so the carrier work of an undispatched COD
 * order is over and it may be cancelled, expire or get a new label). A non-COD `returned` shipment stays the order's
 * active one, as before. The same rule as the partial unique index `shipment_order_id_active_key` (migration 0029);
 * every "active shipment" and "live waybill work" read of the API uses this module, so they cannot drift apart.
 */
export function isClosedShipment(row: {
  readonly status: string;
  readonly codAmount: number | null;
}): boolean {
  return (
    row.status === "cancelled" ||
    row.status === "failed" ||
    (row.status === "returned" && row.codAmount !== null)
  );
}

/** `isClosedShipment` as a SQL condition on the `shipment` table (also inside a correlated subquery). */
export const CLOSED_SHIPMENT_SQL = sql`(${shipment.status} in ('cancelled', 'failed') or (${shipment.status} = 'returned' and ${shipment.codAmount} is not null))`;

/** Settlement or an evidenced closure ends cabinet-waybill work, not the carrier's reported status. */
export function isFinishedManualCodShipment(
  order:
    | {
        readonly paymentMethod: string | null;
        readonly status: string;
        readonly codShipmentId: string | null;
        readonly codClosureDisposition: string | null;
      }
    | undefined,
  row: { readonly id: string; readonly origin: string },
): boolean {
  return (
    row.origin === "manual" &&
    order?.codShipmentId === row.id &&
    isCodPaymentMethod(order.paymentMethod) &&
    (order.status === "fulfilled" ||
      (order.status === "cancelled" && order.codClosureDisposition !== null))
  );
}
