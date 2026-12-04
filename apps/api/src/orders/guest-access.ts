import { sql } from "drizzle-orm";
import { salesOrder } from "../database/schema/index.js";

type GuestAccessFacts = Pick<
  typeof salesOrder.$inferSelect,
  "accessTokenHash" | "customerId" | "customerAttachedAt"
>;

/** Whether guest access exists, separately from checking the token and its expiry. */
export function hasGuestAccess(order: GuestAccessFacts): boolean {
  return (
    order.accessTokenHash !== null &&
    (order.customerId === null || order.customerAttachedAt !== null)
  );
}

/** SQL equivalent of hasGuestAccess, evaluated on the row being updated. */
export const hasGuestAccessSql = sql`${salesOrder.accessTokenHash} IS NOT NULL AND
  (${salesOrder.customerId} IS NULL OR ${salesOrder.customerAttachedAt} IS NOT NULL)`;
