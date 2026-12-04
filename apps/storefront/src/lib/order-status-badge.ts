import type { OrderStatus } from "@fluxkit/api-client";
import type { BadgeVariant } from "@fluxkit/ui";

export const STATUS_BADGE: Readonly<Record<OrderStatus, BadgeVariant>> = {
  awaiting_payment: "warning",
  paid: "success",
  fulfilled: "success",
  cancelled: "neutral",
  expired: "neutral",
  // A dispatched cash-on-delivery order: the payment is still due (to the carrier).
  fulfilled_unpaid: "warning",
};
