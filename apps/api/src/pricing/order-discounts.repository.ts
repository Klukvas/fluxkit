import { Injectable } from "@nestjs/common";
import { and, eq } from "drizzle-orm";
import type { DbExecutor } from "../common/transaction.js";
import {
  domainEvent,
  orderAdjustment,
  orderDiscount,
  orderItem,
  orderShipping,
  salesOrder,
} from "../database/schema/index.js";
import type { DiscountSnapshotValues } from "./discount-snapshot.input.js";

export interface OrderDiscountFacts {
  readonly currency: string;
  readonly placedAt: Date;
  readonly subtotalAmount: number;
  readonly shippingTotal: number;
  readonly discountTotal: number;
  readonly taxTotal: number;
  readonly totalAmount: number;
  readonly items: readonly {
    readonly variantId: string | null;
    readonly lineTotal: number;
    readonly discountAmount: number;
    readonly currency: string;
  }[];
  readonly shipping: {
    readonly amount: number;
    readonly discountAmount: number;
    readonly currency: string;
  } | null;
  readonly discountAdjustments: number;
}

/**
 * Queries of the discount snapshot (Drizzle query builder, parameterized). Knows tables, not rules: the reconciliation
 * is `DiscountSnapshotWriter`. Every query runs on the executor the caller passes, so inside the placement transaction.
 */
@Injectable()
export class OrderDiscountsRepository {
  /** What the writer reconciles against, read in the caller's transaction; `undefined` when the order does not exist. */
  async facts(db: DbExecutor, orderId: string): Promise<OrderDiscountFacts | undefined> {
    const [order] = await db
      .select({
        currency: salesOrder.currency,
        placedAt: salesOrder.placedAt,
        subtotalAmount: salesOrder.subtotalAmount,
        shippingTotal: salesOrder.shippingTotal,
        discountTotal: salesOrder.discountTotal,
        taxTotal: salesOrder.taxTotal,
        totalAmount: salesOrder.totalAmount,
      })
      .from(salesOrder)
      .where(eq(salesOrder.id, orderId));
    if (order === undefined) {
      return undefined;
    }
    const items = await db
      .select({
        variantId: orderItem.variantId,
        lineTotal: orderItem.lineTotal,
        discountAmount: orderItem.discountAmount,
        currency: orderItem.currency,
      })
      .from(orderItem)
      .where(eq(orderItem.orderId, orderId));
    const [shipping] = await db
      .select({
        amount: orderShipping.amount,
        discountAmount: orderShipping.discountAmount,
        currency: orderShipping.currency,
      })
      .from(orderShipping)
      .where(eq(orderShipping.orderId, orderId));
    const discountAdjustments = await db
      .select({ id: orderAdjustment.id })
      .from(orderAdjustment)
      .where(and(eq(orderAdjustment.orderId, orderId), eq(orderAdjustment.kind, "discount")));
    return {
      ...order,
      items,
      shipping: shipping ?? null,
      discountAdjustments: discountAdjustments.length,
    };
  }

  async insertDiscountAdjustment(
    db: DbExecutor,
    values: {
      orderId: string;
      code: string;
      label: Readonly<Record<string, string>>;
      amount: number;
      source: string;
    },
  ): Promise<string> {
    const [row] = await db
      .insert(orderAdjustment)
      .values({
        orderId: values.orderId,
        kind: "discount",
        code: values.code,
        label: { ...values.label },
        amount: values.amount,
        includedInPrice: false,
        source: values.source,
      })
      .returning({ id: orderAdjustment.id });
    if (row === undefined) {
      throw new Error("The database returned no row for an insert that must return one.");
    }
    return row.id;
  }

  async insertSnapshot(
    db: DbExecutor,
    snapshot: { orderId: string; adjustmentId: string; placedAt: Date },
    values: DiscountSnapshotValues,
  ): Promise<string> {
    const [row] = await db
      .insert(orderDiscount)
      .values({
        orderId: snapshot.orderId,
        adjustmentId: snapshot.adjustmentId,
        createdAt: snapshot.placedAt,
        ...values,
      })
      .returning({ id: orderDiscount.id });
    if (row === undefined) {
      throw new Error("The database returned no row for an insert that must return one.");
    }
    return row.id;
  }

  /** The snapshot of an order (at most one: UNIQUE order_id), ids only; `undefined` for an order without one. */
  async snapshotOfOrder(
    db: DbExecutor,
    orderId: string,
  ): Promise<
    { readonly id: string; readonly source: string; readonly sourceId: string } | undefined
  > {
    const [row] = await db
      .select({
        id: orderDiscount.id,
        source: orderDiscount.source,
        sourceId: orderDiscount.sourceId,
      })
      .from(orderDiscount)
      .where(eq(orderDiscount.orderId, orderId));
    return row;
  }

  /** One outbox row (`domain_event`) in the caller's transaction; the payload is built by core. */
  async insertEvent(
    db: DbExecutor,
    values: { type: string; aggregateId: string; payload: Readonly<Record<string, unknown>> },
  ): Promise<void> {
    await db.insert(domainEvent).values({
      type: values.type,
      aggregateId: values.aggregateId,
      payload: { ...values.payload },
    });
  }
}
