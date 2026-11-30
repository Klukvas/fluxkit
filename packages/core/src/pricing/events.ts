/*
 * Discount domain events (discounts plan 9, owner answer 1A). Names and the payload builder only: the API writes them
 * into the `domain_event` outbox in the transaction of the change. `discount.redeemed`: a placement with a positive
 * benefit committed (its `order_discount` snapshot). `discount.released`: an unpaid order with such a snapshot was
 * cancelled or expired, so its use counts no more. Payloads carry ids only: never a code, an amount or contact data.
 */

export const DISCOUNT_EVENT_TYPES = Object.freeze([
  "discount.redeemed",
  "discount.released",
] as const);

export type DiscountEventType = (typeof DISCOUNT_EVENT_TYPES)[number];

export interface DiscountEventPayload {
  readonly orderId: string;
  /** The `order_discount` row. */
  readonly discountSnapshotId: string;
  /** The definition in its feature (`order_discount.source_id`). */
  readonly discountId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireUuid(value: unknown, name: string): string {
  if (typeof value !== "string" || !UUID.test(value)) {
    throw new RangeError(`A discount event needs the ${name} (uuid)`);
  }
  return value;
}

/** The stored payload of a discount event, built field by field; a malformed id is a bug (RangeError). */
export function buildDiscountEventPayload(input: DiscountEventPayload): DiscountEventPayload {
  return Object.freeze({
    orderId: requireUuid(input.orderId, "order id"),
    discountSnapshotId: requireUuid(input.discountSnapshotId, "discount snapshot id"),
    discountId: requireUuid(input.discountId, "discount id"),
  });
}
