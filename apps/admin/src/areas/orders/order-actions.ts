import type { AdminOperationName, OrderStatus } from "@fluxkit/api-client";
import { canRun } from "../../permissions";

/**
 * The status actions of the order detail and when the screen offers them. These are HINTS only: the API decides under
 * its row lock (another admin, the expiry job or the customer may have changed the order since it was read), and its
 * refusal is shown. The table mirrors core's `ORDER_TRANSITIONS` for the actor `admin` (compared in the spec); each
 * action needs the permission of its own operation (`ADMIN_OPERATIONS`), so a viewer is offered nothing.
 */

export const ORDER_ACTIONS = ["markPaid", "markFulfilled", "cancel"] as const;
export type OrderAction = (typeof ORDER_ACTIONS)[number];

export const ORDER_ACTION_OPERATIONS: Record<OrderAction, AdminOperationName> = {
  markPaid: "markOrderPaid",
  markFulfilled: "markOrderFulfilled",
  cancel: "cancelOrder",
};

/** The status each action leads to. */
export const ORDER_ACTION_TARGETS: Record<OrderAction, OrderStatus> = {
  markPaid: "paid",
  markFulfilled: "fulfilled",
  cancel: "cancelled",
};

/** The statuses an admin may start each action from (core: `awaiting_payment -> paid`, `paid -> fulfilled`, cancel both). */
// TODO(fluxkit): ADR 0063 step 6: the hints ignore the payment method, so a COD order in `awaiting_payment` is offered
// mark-paid (the API refuses it, `cod_not_payable`) and not its dispatch; settlement and closure are not offered yet.
const FROM: Record<OrderAction, readonly OrderStatus[]> = {
  markPaid: ["awaiting_payment"],
  markFulfilled: ["paid"],
  cancel: ["awaiting_payment", "paid"],
};

/** The actions to offer for an order in `status` to an admin with `permissions`, in display order. */
export function offeredActions(
  status: OrderStatus,
  permissions: readonly string[] | null,
): OrderAction[] {
  return ORDER_ACTIONS.filter(
    (action) =>
      FROM[action].includes(status) && canRun(permissions, ORDER_ACTION_OPERATIONS[action]),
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
