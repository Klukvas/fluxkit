/** Most lines one cart holds (plan 2026-10-17, Cart). Protects the API against huge carts; not a public contract. */
export const MAX_CART_LINES = 100;

/**
 * Largest quantity of one cart line. Far below `MAX_QUANTITY` of the pricing module, so a line total of
 * 999 x `MAX_AMOUNT` is the largest product any cart can ask for (and it is refused, not clamped).
 */
export const MAX_LINE_QUANTITY = 999;

/**
 * The most units one cart line of a variant may hold (ADR 0072): the variant's own `maxOrderQuantity` when it has one,
 * else `MAX_LINE_QUANTITY`. A stored limit outside 1 to `MAX_LINE_QUANTITY`, or not an integer, is corrupt data (the
 * database check forbids it) and throws a RangeError.
 */
export function effectiveLineLimit(maxOrderQuantity: number | null): number {
  if (maxOrderQuantity === null) {
    return MAX_LINE_QUANTITY;
  }
  if (
    typeof maxOrderQuantity !== "number" ||
    !Number.isInteger(maxOrderQuantity) ||
    maxOrderQuantity < 1 ||
    maxOrderQuantity > MAX_LINE_QUANTITY
  ) {
    throw new RangeError(
      `A variant's maximum order quantity must be an integer from 1 to ${String(MAX_LINE_QUANTITY)} or null`,
    );
  }
  return maxOrderQuantity;
}

/**
 * Whether a stored line holds more than its variant allows per order (ADR 0072). The cart read and the checkout both
 * ask this, so they cannot disagree. A stored line above a limit is valid data: the limit may have been lowered after.
 */
export function exceedsOrderLimit(quantity: number, maxOrderQuantity: number | null): boolean {
  return quantity > effectiveLineLimit(maxOrderQuantity);
}
