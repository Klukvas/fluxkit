import type {
  AdminOperationName,
  AdminOrder,
  AdminShipment,
  Money,
  OrderStatus,
  ShipmentStatus,
} from "@fluxkit/api-client";
import { canRun } from "../../permissions";
import { activeShipment } from "./shipment-view";

/**
 * The status actions of the order detail and when the screen offers them. These are HINTS only: the API decides under
 * its row lock (another admin, the expiry job or the customer may have changed the order since it was read), and its
 * refusal is shown. The tables mirror core's `ORDER_TRANSITIONS` for the actor `admin` and the order's payment method, plus
 * the shipment rules of a COD dispatch and cancel (compared in the spec); each
 * action needs the permission of its own operation (`ADMIN_OPERATIONS`), so a viewer is offered nothing.
 */

/**
 * The actions in display order. `dispatchCod`, `settleCod` and `closeCod` are the cash-on-delivery path (ADR 0063 §3):
 * dispatch reuses `mark-fulfilled` (a COD order leaves `awaiting_payment` for `fulfilled_unpaid`), the payout and the
 * closure are routes of their own.
 */
export const ORDER_ACTIONS = [
  "markPaid",
  "markFulfilled",
  "dispatchCod",
  "settleCod",
  "closeCod",
  "cancel",
] as const;
export type OrderAction = (typeof ORDER_ACTIONS)[number];

export const ORDER_ACTION_OPERATIONS: Record<OrderAction, AdminOperationName> = {
  markPaid: "markOrderPaid",
  markFulfilled: "markOrderFulfilled",
  dispatchCod: "markOrderFulfilled",
  settleCod: "settleCodOrder",
  closeCod: "closeCodOrder",
  cancel: "cancelOrder",
};

/** The status each action leads to. */
export const ORDER_ACTION_TARGETS: Record<OrderAction, OrderStatus> = {
  markPaid: "paid",
  markFulfilled: "fulfilled",
  dispatchCod: "fulfilled_unpaid",
  settleCod: "fulfilled",
  closeCod: "cancelled",
  cancel: "cancelled",
};

/** The order facts the hints read: the status, the payment method, the total and the waybills. */
export type OrderActionFacts = Pick<AdminOrder, "status" | "paymentMethod" | "total" | "shipments">;

/** core's `COD_PAYMENT_METHOD` (copied: the SPA does not bundle core). */
export const COD_METHOD = "cod";

export function isCodOrder(order: Pick<AdminOrder, "paymentMethod">): boolean {
  return order.paymentMethod === COD_METHOD;
}

/** The statuses an admin may start each action from: core's table for the actor `admin`, per payment method. */
const FROM: Record<OrderAction, readonly OrderStatus[]> = {
  markPaid: ["awaiting_payment"],
  markFulfilled: ["paid"],
  dispatchCod: [],
  settleCod: [],
  closeCod: [],
  cancel: ["awaiting_payment", "paid"],
};
/** A COD order is never marked paid by hand (`cod_not_payable`) and a dispatched one is never cancelled (`cod_dispatched`). */
const COD_FROM: Record<OrderAction, readonly OrderStatus[]> = {
  markPaid: [],
  markFulfilled: [],
  dispatchCod: ["awaiting_payment"],
  settleCod: ["fulfilled_unpaid"],
  closeCod: ["fulfilled_unpaid"],
  cancel: ["awaiting_payment"],
};

/** The waybill statuses a COD dispatch accepts (the carrier holds the parcel; never one that is coming back). */
const DISPATCHABLE: readonly ShipmentStatus[] = ["created", "in_transit", "arrived", "delivered"];

function sameMoney(a: Money | null, b: Money | null): boolean {
  return a !== null && b !== null && a.amount === b.amount && a.currency === b.currency;
}

/**
 * The shipment a COD dispatch would pin, as the API checks it: the active one, in a dispatchable status, with no open
 * carrier operation, asked to collect the order total and confirmed by the carrier with that amount. `null` otherwise.
 */
export function dispatchableCodShipment(
  order: Pick<AdminOrder, "total" | "shipments">,
): AdminShipment | null {
  const shipment = activeShipment(order.shipments);
  if (shipment === null || !DISPATCHABLE.includes(shipment.status) || shipment.operation !== null)
    return null;
  return sameMoney(shipment.cod, order.total) && sameMoney(shipment.codConfirmed, shipment.cod)
    ? shipment
    : null;
}

/** The shipment facts a COD action also needs (the API refuses otherwise: `cod_waybill_*`). */
function codAdmits(action: OrderAction, order: OrderActionFacts): boolean {
  if (action === "dispatchCod") return dispatchableCodShipment(order) !== null;
  // A live, pending or uncertain waybill blocks the cancel (`cod_waybill_pending`): cancel the waybill first.
  if (action === "cancel") return activeShipment(order.shipments) === null;
  return true;
}

/** The actions to offer for `order` to an admin with `permissions`, in display order. */
export function offeredActions(
  order: OrderActionFacts,
  permissions: readonly string[] | null,
): OrderAction[] {
  const cod = isCodOrder(order);
  return ORDER_ACTIONS.filter(
    (action) =>
      (cod ? COD_FROM : FROM)[action].includes(order.status) &&
      (!cod || codAdmits(action, order)) &&
      canRun(permissions, ORDER_ACTION_OPERATIONS[action]),
  );
}

/**
 * Whether an order dialog may close now (Escape, Cancel, or a close in the same task as the submit): never while its write
 * runs, counted from the moment the write starts (`writing`, the page's single flight, before React renders the busy
 * state) to its answer. A dialog closed under a running write would hide the answer and the admin's input (step 13
 * review, G15).
 */
export function canCloseOrderDialog(state: { busy: boolean; writing: boolean }): boolean {
  return !state.busy && !state.writing;
}
