import { Inject, Injectable } from "@nestjs/common";
import type { DiscountDecision } from "@fluxkit/core";
import { isTransaction, type Transaction } from "../common/transaction.js";
import {
  DiscountSnapshotRefused,
  snapshotValuesOf,
  type DiscountSnapshotInput,
  type DiscountSnapshotValues,
} from "./discount-snapshot.input.js";
import { OrderDiscountsRepository, type OrderDiscountFacts } from "./order-discounts.repository.js";

export {
  DiscountSnapshotRefused,
  type DiscountSnapshotInput,
  type DiscountSnapshotRefusal,
} from "./discount-snapshot.input.js";

export interface WrittenDiscountSnapshot {
  readonly snapshotId: string;
  readonly adjustmentId: string;
}

/** The savings core allocated to `variantId` (0 when none): what the checkout writes to that line's `discount_amount`. */
export function allocationOf(decision: DiscountDecision, variantId: string): number {
  return decision.allocations.find((entry) => entry.variantId === variantId)?.discountAmount ?? 0;
}

function reconcile(
  facts: OrderDiscountFacts,
  decision: DiscountDecision,
  values: DiscountSnapshotValues,
): void {
  if (
    facts.currency !== values.currency ||
    facts.items.some((item) => item.currency !== values.currency) ||
    (facts.shipping !== null && facts.shipping.currency !== values.currency)
  ) {
    throw new DiscountSnapshotRefused("currency_mismatch");
  }
  if (facts.discountAdjustments > 0) {
    throw new DiscountSnapshotRefused("discount_adjustment_exists");
  }
  const itemsMatch = facts.items.every(
    (item) =>
      item.discountAmount ===
      (item.variantId === null ? 0 : allocationOf(decision, item.variantId)),
  );
  const itemSum = facts.items.reduce((sum, item) => sum + item.discountAmount, 0);
  // The sum also catches an allocation to a variant the order does not contain.
  if (!itemsMatch || itemSum !== values.merchandiseAmount) {
    throw new DiscountSnapshotRefused("item_allocation_mismatch");
  }
  if ((facts.shipping?.discountAmount ?? 0) !== values.shippingAmount) {
    throw new DiscountSnapshotRefused("shipping_allocation_mismatch");
  }
  if (!headerAddsUp(facts, values)) {
    throw new DiscountSnapshotRefused("header_mismatch");
  }
}

/**
 * The header is what the shopper pays: gross subtotal and shipping from the stored rows, minus the savings, plus tax. A
 * header computed from gross amounts alone (the discount recorded but not taken off the total) fails here.
 */
function headerAddsUp(facts: OrderDiscountFacts, values: DiscountSnapshotValues): boolean {
  const lineTotals = facts.items.reduce((sum, item) => sum + item.lineTotal, 0);
  // No other discount adjustment exists (checked before), so after the insert the header equals the discount adjustments.
  return (
    facts.discountTotal === -(values.merchandiseAmount + values.shippingAmount) &&
    facts.subtotalAmount === lineTotals &&
    facts.shippingTotal === (facts.shipping?.amount ?? 0) &&
    facts.totalAmount ===
      facts.subtotalAmount + facts.shippingTotal + facts.discountTotal + facts.taxTotal
  );
}

/**
 * THE writer of an order's discount snapshot (discounts plan 6.1 step 6 and section 7). Call it inside the placement
 * transaction after the order header, its items (each with `allocationOf(decision, variantId)` as `discount_amount`) and
 * its shipping row (with `decision.shippingDiscount` as `discount_amount`) are inserted, and only for a positive benefit.
 * It reconciles, in that transaction, before writing anything:
 * - every item allocation equals core's allocation for its variant, and they sum to the snapshot's merchandise savings;
 * - the shipping allocation equals the snapshot's shipping savings (no shipping row: zero);
 * - currencies of header, items and shipping equal the decision's; the order has no discount adjustment yet;
 * - the header `discount_total` equals the one negative discount adjustment it then inserts (`-(merchandise + shipping)`);
 * - the header adds up: `subtotal_amount` = the sum of the items' `line_total`, `shipping_total` = the shipping row's
 *   `amount` (0 without one), and `total_amount` = `subtotal_amount + shipping_total + discount_total + tax_total`;
 * then inserts that adjustment and the immutable `order_discount` row pointing at it (same order: composite foreign key),
 * with `created_at` = `placedAt`, the order's placement time (not the database's `now()`, which is the transaction start,
 * before the definition lock was waited for). `placedAt` must equal the order's stored `placed_at` (`placed_at_mismatch`
 * otherwise): the writer never trusts a time the caller could get wrong. It runs only inside the placement transaction
 * (`Transaction`, checked at run time too): on the pool each statement would commit on its own.
 * Any mismatch throws `DiscountSnapshotRefused` and the caller's transaction rolls back. No deferred trigger does this:
 * a direct SQL writer is responsible for the same reconciliation.
 */
@Injectable()
export class DiscountSnapshotWriter {
  constructor(
    @Inject(OrderDiscountsRepository) private readonly repository: OrderDiscountsRepository,
  ) {}

  async write(
    db: Transaction,
    input: DiscountSnapshotInput,
    placedAt: Date,
  ): Promise<WrittenDiscountSnapshot> {
    if (!isTransaction(db)) {
      throw new Error("The discount snapshot must be written inside the placement transaction");
    }
    const values = snapshotValuesOf(input);
    if (!(placedAt instanceof Date) || Number.isNaN(placedAt.getTime())) {
      throw new DiscountSnapshotRefused("invalid_placed_at");
    }
    const facts = await this.repository.facts(db, input.orderId);
    if (facts === undefined) {
      throw new DiscountSnapshotRefused("order_not_found");
    }
    if (facts.placedAt.getTime() !== placedAt.getTime()) {
      throw new DiscountSnapshotRefused("placed_at_mismatch");
    }
    reconcile(facts, input.decision, values);
    const adjustmentId = await this.repository.insertDiscountAdjustment(db, {
      orderId: input.orderId,
      code: values.code,
      label: input.label,
      amount: -(values.merchandiseAmount + values.shippingAmount),
      source: values.source,
    });
    const snapshotId = await this.repository.insertSnapshot(
      db,
      { orderId: input.orderId, adjustmentId, placedAt },
      values,
    );
    return Object.freeze({ snapshotId, adjustmentId });
  }
}
