import type { OrderOperation, OrderStatus } from "@fluxkit/core";
import type { OrderStatusUpdate } from "./orders.repository.js";

/*
 * What a status transition writes on the order row besides the status (ADR 0017; cash on delivery ADR 0063 §2): the
 * columns are chosen per (from, to), not per target, because `fulfilled` and `cancelled` are also reached by the COD
 * settlement and closure. Used only by `OrdersService.transition`.
 */

export interface TransitionOptions {
  readonly now: Date;
  /** Written to the journal and, for a cancellation, to the order (1 to 500 characters). */
  readonly reason?: string | null;
  /** `markPaid`: the payment reference; a COD settlement: the canonical payout reference. Stored on the order. */
  readonly paymentReference?: string;
  /** The dedicated action a COD settlement or closure names (ADR 0063 §2); a generic transition passes none. */
  readonly operation?: OrderOperation;
  /** A COD dispatch: the shipment the order is pinned to (`sales_order.cod_shipment_id`). */
  readonly codShipmentId?: string;
  /** A COD closure: the disposition and the optional evidence reference (ADR 0063 §3). */
  readonly codClosure?: {
    readonly disposition: "returned" | "lost";
    readonly evidence: string | null;
  };
}

/** The columns a transition writes; per (from, to), because `fulfilled` and `cancelled` are reached by COD actions too. */
export function statusColumnsFor(
  from: OrderStatus,
  to: OrderStatus,
  options: TransitionOptions,
): Omit<OrderStatusUpdate, "status"> {
  switch (to) {
    case "paid":
      return { paidAt: options.now, paymentReference: options.paymentReference ?? null };
    case "fulfilled":
      // A COD settlement (ADR 0063) records the payout; `fulfilled_at` was set at dispatch and stays.
      return from === "fulfilled_unpaid"
        ? { paidAt: options.now, paymentReference: required(options.paymentReference, "payout") }
        : { fulfilledAt: options.now };
    case "fulfilled_unpaid":
      return {
        fulfilledAt: options.now,
        codShipmentId: required(options.codShipmentId, "dispatch"),
      };
    case "cancelled":
      return {
        cancelledAt: options.now,
        cancellationReason: options.reason ?? null,
        ...closureOf(from, options),
      };
    case "expired":
      return { expiredAt: options.now };
    case "awaiting_payment":
      throw new RangeError("An order enters awaiting_payment only at placement");
  }
}

/** The closure columns of a dispatched COD order that is cancelled (ADR 0063 §3); nothing for any other cancel. */
function closureOf(from: OrderStatus, options: TransitionOptions): Partial<OrderStatusUpdate> {
  if (from !== "fulfilled_unpaid") {
    return {};
  }
  const closure = required(options.codClosure, "closure");
  return { codClosureDisposition: closure.disposition, codClosureEvidence: closure.evidence };
}

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) {
    throw new RangeError(`A COD ${what} transition is missing its ${what} data`);
  }
  return value;
}
