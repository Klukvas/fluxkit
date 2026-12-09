import { effectiveLineLimit } from "../cart/limits.js";
import { decideReserve } from "./decisions.js";
import { assertValidFlags, assertValidLevel } from "./types.js";
import type { StockFlags, StockLevel } from "./types.js";

export interface CartLineStockHint {
  /** The checkout, run now, would refuse this quantity with `insufficient_stock`. */
  readonly insufficientStock: boolean;
  /**
   * The units that can be ordered now (`onHand - reserved` of the level, at least 0, and never above the variant's order
   * limit, ADR 0072), given whenever the line is short, whatever the count (owner's decision 2026-12-08); `null` exactly
   * when `insufficientStock` is false.
   */
  readonly maxQuantity: number | null;
}

/**
 * What the checkout would say about a cart line's quantity at this moment (plan 2026-11-02-api-matched-variant-and-stock
 * -hints). The answer is core `decideReserve` itself on the level the checkout reserves from (the default location;
 * `null` when there is no level row, which holds nothing), so the hint and the checkout cannot disagree on the same
 * facts. A hint, not a hold: nothing is reserved and stock can change before the order.
 * `maxOrderQuantity` is the variant's order limit (`null` = none): it only caps the count a short line is told to go to;
 * the limit alone never makes a line short (`insufficientStock` stays about stock, ADR 0072).
 * Throws RangeError for corrupt levels, flags or limit, or a quantity that is not a whole number from 1.
 */
export function cartLineStockHint(
  flags: StockFlags,
  level: StockLevel | null,
  quantity: number,
  maxOrderQuantity: number | null = null,
): CartLineStockHint {
  const current = level ?? { onHand: 0, reserved: 0 };
  assertValidLevel(current);
  const limit = effectiveLineLimit(maxOrderQuantity);
  const decision = decideReserve(current, flags, quantity);
  if (!decision.ok && decision.reason === "invalid_quantity") {
    throw new RangeError("A cart line quantity must be a whole number from 1");
  }
  if (decision.ok || decision.reason !== "insufficient_stock") {
    // Enough, untracked (`not_tracked`), or a refusal that is not about the quantity on hand.
    return { insufficientStock: false, maxQuantity: null };
  }
  return { insufficientStock: true, maxQuantity: orderableNow(current, limit) };
}

/**
 * The count a product page may offer of one variant (UX plan 2026-12-09, owner's answer Q3): the units that can be ordered
 * now, by the same rule as a short cart line's `maxQuantity` (`onHand - reserved` of the default location's level, at
 * least 0, capped by the variant's order limit), but only when that stock is low or gone (at most `lowStockThreshold`),
 * where a shopper could otherwise ask for more than there is. `null` above the threshold, and for untracked and backorder
 * variants (never short). The limit alone gives no count: it is policy, already public as `maxOrderQuantity`.
 * A hint like the cart's: nothing is reserved, and the checkout stays the judge.
 * Throws RangeError for corrupt flags, levels or limit, or a threshold that is not a non-negative integer.
 */
export function orderableQuantityHint(
  flags: StockFlags,
  level: StockLevel | null,
  maxOrderQuantity: number | null,
  lowStockThreshold: number,
): number | null {
  assertValidFlags(flags);
  const current = level ?? { onHand: 0, reserved: 0 };
  assertValidLevel(current);
  const limit = effectiveLineLimit(maxOrderQuantity);
  if (!Number.isSafeInteger(lowStockThreshold) || lowStockThreshold < 0) {
    throw new RangeError("The low stock threshold must be a non-negative integer");
  }
  if (!flags.trackInventory || flags.allowBackorder) {
    return null;
  }
  const reservable = Math.max(0, current.onHand - current.reserved);
  return reservable <= lowStockThreshold ? orderableNow(current, limit) : null;
}

/**
 * The most units a short line can be lowered to: the reservable stock, capped by the variant's order limit (ADR 0072),
 * so the hint and the checkout keep one answer.
 */
function orderableNow(level: StockLevel, limit: number): number {
  return Math.min(Math.max(0, level.onHand - level.reserved), limit);
}

/**
 * Whether `quantity` of a variant is covered by the units on hand that nobody holds yet (`onHand - reserved` of the level
 * the checkout reserves from; `null` when there is no level row), so holding it needs no backorder. An untracked variant
 * holds nothing and is always covered. ADR 0063 §7: a cash-on-delivery order commits every line at dispatch, so each line
 * must be covered when the order is placed. It is `decideReserve` without the backorder allowance, so the preview and the
 * placement (which asks again under the level lock) agree on the same facts.
 * Throws RangeError for corrupt levels or flags, or a quantity that is not a whole number from 1.
 */
export function isLineOnHand(
  flags: StockFlags,
  level: StockLevel | null,
  quantity: number,
): boolean {
  const current = level ?? { onHand: 0, reserved: 0 };
  assertValidLevel(current);
  const decision = decideReserve(current, { ...flags, allowBackorder: false }, quantity);
  if (!decision.ok && decision.reason === "invalid_quantity") {
    throw new RangeError("A line quantity must be a whole number from 1");
  }
  return decision.ok || decision.reason === "not_tracked";
}
