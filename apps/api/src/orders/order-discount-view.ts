import type {
  OrderDiscountRow,
  OrderItemRow,
  OrderRow,
  OrderShippingRow,
} from "./orders.repository.js";
import {
  ORDER_DISCOUNT_TYPES,
  type AdminOrderDiscount,
  type StoreOrderDiscount,
} from "./orders.schemas.js";

/*
 * The discount members of every order view (discounts plan 9 "Checkout/order" and 11, the one display rule). They are
 * read from core tables only (`order_discount`, the item and shipping allocations), so order history renders the same
 * with the discount feature on, off or deleted. The lines and the shipping stay gross and `discountTotal` stays the one
 * signed discount line of the totals: everything here is informational detail that a reader never adds up again.
 *
 * Legacy rule: an order placed before migration 0027 may have a nonzero `discount_total` but no snapshot. Its stored
 * allocations are the column defaults (zero), not facts, so they are shown as unavailable (`null`) and never inferred.
 */

type Money = { readonly amount: number; readonly currency: string };

function money(amount: number, currency: string): Money {
  return { amount, currency };
}

/** True for a legacy order: a discount without a snapshot, so its allocation is unknown. */
export function isDiscountAllocationUnavailable(
  order: Pick<OrderRow, "discountTotal">,
  snapshot: OrderDiscountRow | undefined,
): boolean {
  return snapshot === undefined && order.discountTotal !== 0;
}

/** The snapshot of each order of a page, by order id (at most one each: UNIQUE order_id). */
export function snapshotsByOrder(
  rows: readonly OrderDiscountRow[],
): ReadonlyMap<string, OrderDiscountRow> {
  return new Map(rows.map((row) => [row.orderId, row]));
}

export function itemDiscountView(
  row: Pick<OrderItemRow, "lineTotal" | "discountAmount" | "currency">,
  isUnavailable: boolean,
): { discountAmount: Money | null; paidLineTotal: Money | null } {
  if (isUnavailable) {
    return { discountAmount: null, paidLineTotal: null };
  }
  return {
    discountAmount: money(row.discountAmount, row.currency),
    paidLineTotal: money(row.lineTotal - row.discountAmount, row.currency),
  };
}

export function shippingDiscountView(
  row: Pick<OrderShippingRow, "amount" | "discountAmount" | "currency">,
  isUnavailable: boolean,
): { discountAmount: Money | null; shippingPayableTotal: Money | null } {
  if (isUnavailable) {
    return { discountAmount: null, shippingPayableTotal: null };
  }
  return {
    discountAmount: money(row.discountAmount, row.currency),
    shippingPayableTotal: money(row.amount - row.discountAmount, row.currency),
  };
}

function checkedSnapshot(
  order: Pick<OrderRow, "currency">,
  snapshot: OrderDiscountRow,
): OrderDiscountRow & { type: StoreOrderDiscount["type"] } {
  // Written by the one snapshot writer under the table's CHECKs: anything else is damaged data (loud).
  if (!ORDER_DISCOUNT_TYPES.includes(snapshot.type as StoreOrderDiscount["type"])) {
    throw new RangeError("The discount snapshot has an unknown type");
  }
  if (snapshot.currency !== order.currency) {
    throw new RangeError("The discount snapshot is not in the order currency");
  }
  return { ...snapshot, type: snapshot.type as StoreOrderDiscount["type"] };
}

/** The order's discounts as the shopper sees them: zero or one entry, no ids. */
export function storeDiscountsView(
  order: Pick<OrderRow, "currency">,
  snapshot: OrderDiscountRow | undefined,
): StoreOrderDiscount[] {
  if (snapshot === undefined) {
    return [];
  }
  const checked = checkedSnapshot(order, snapshot);
  return [
    {
      source: checked.source,
      code: checked.code,
      type: checked.type,
      merchandiseAmount: money(checked.merchandiseAmount, order.currency),
      shippingAmount: money(checked.shippingAmount, order.currency),
      totalAmount: money(checked.merchandiseAmount + checked.shippingAmount, order.currency),
    },
  ];
}

/** The order's discounts as an admin (and a plugin through `OrderReadPort`) sees them: plus definition id and revision. */
export function adminDiscountsView(
  order: Pick<OrderRow, "currency">,
  snapshot: OrderDiscountRow | undefined,
): AdminOrderDiscount[] {
  if (snapshot === undefined) {
    return [];
  }
  return storeDiscountsView(order, snapshot).map((entry) => ({
    ...entry,
    sourceId: snapshot.sourceId,
    revision: snapshot.revision,
  }));
}

/** The positive merchandise and shipping savings of the order: zero without a discount, `null` for a legacy order. */
export function discountTotalsView(
  order: Pick<OrderRow, "currency" | "discountTotal">,
  snapshot: OrderDiscountRow | undefined,
): { merchandiseDiscountTotal: Money | null; shippingDiscountTotal: Money | null } {
  if (isDiscountAllocationUnavailable(order, snapshot)) {
    return { merchandiseDiscountTotal: null, shippingDiscountTotal: null };
  }
  return {
    merchandiseDiscountTotal: money(snapshot?.merchandiseAmount ?? 0, order.currency),
    shippingDiscountTotal: money(snapshot?.shippingAmount ?? 0, order.currency),
  };
}
