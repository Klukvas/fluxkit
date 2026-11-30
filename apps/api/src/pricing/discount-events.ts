import { Inject, Injectable } from "@nestjs/common";
import { buildDiscountEventPayload, type DiscountEventType } from "@fluxkit/core";
import { isTransaction, type Transaction } from "../common/transaction.js";
import { OrderDiscountsRepository } from "./order-discounts.repository.js";

/** The order facts a release decision needs, as the transition wrote them. */
export interface ReleasedOrderFacts {
  readonly id: string;
  readonly status: string;
  readonly paidAt: Date | null;
}

/** The snapshot an event names: its order, its `order_discount` row, the definition and the feature that owns it. */
export interface DiscountEventSnapshot {
  readonly orderId: string;
  readonly snapshotId: string;
  readonly discountId: string;
  readonly source: string;
}

/**
 * The discount outbox events (discounts plan 9, owner answer 1A), written in the transaction of the change:
 * - `discount.redeemed` by the checkout, right after the snapshot of a positive benefit;
 * - `discount.released` by an order transition to `cancelled` or `expired` of an UNPAID order that has a snapshot (its use
 *   no longer counts: the same predicate as the use count). A paid cancellation keeps its use and emits nothing.
 * Payload `{orderId, discountSnapshotId, discountId, source}` (`source`: the feature, e.g. `coupons`), aggregate = the
 * order id; never a discount code, an amount or contact data.
 */
@Injectable()
export class DiscountEvents {
  constructor(
    @Inject(OrderDiscountsRepository) private readonly repository: OrderDiscountsRepository,
  ) {}

  async redeemed(tx: Transaction, snapshot: DiscountEventSnapshot): Promise<void> {
    await this.write(tx, "discount.redeemed", snapshot);
  }

  /** After the order row was updated to its new status, in the same transaction. Does nothing for any other change. */
  async releaseIfUnpaidEnd(tx: Transaction, order: ReleasedOrderFacts): Promise<void> {
    if ((order.status !== "cancelled" && order.status !== "expired") || order.paidAt !== null) {
      return;
    }
    const snapshot = await this.repository.snapshotOfOrder(tx, order.id);
    if (snapshot === undefined) {
      return;
    }
    await this.write(tx, "discount.released", {
      orderId: order.id,
      snapshotId: snapshot.id,
      discountId: snapshot.sourceId,
      source: snapshot.source,
    });
  }

  private async write(
    tx: Transaction,
    type: DiscountEventType,
    snapshot: DiscountEventSnapshot,
  ): Promise<void> {
    if (!isTransaction(tx)) {
      throw new Error("A discount event is written only in the transaction of its change");
    }
    await this.repository.insertEvent(tx, {
      type,
      aggregateId: snapshot.orderId,
      payload: {
        ...buildDiscountEventPayload({
          orderId: snapshot.orderId,
          discountSnapshotId: snapshot.snapshotId,
          discountId: snapshot.discountId,
          source: snapshot.source,
        }),
      },
    });
  }
}
