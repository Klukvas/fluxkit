import { Inject, Injectable } from "@nestjs/common";
import { backorderHoldUntil, type OrderStatus, type StockEffect } from "@fluxkit/core";
import type { Transaction } from "../common/transaction.js";
import { ReservationsService } from "../inventory/reservations/reservations.service.js";
import { CodRepository } from "./cod/cod.repository.js";
import { OrdersRepository, type OrderReservationRow, type OrderRow } from "./orders.repository.js";

export type TransitionRefusal =
  | "invalid_transition"
  | "not_allowed_for_actor"
  /** A reservation of the order is gone (swept or released): the stock is no longer held, so it can not be paid. */
  | "order_not_payable"
  /** Fulfilment needs a backordered line's stock, which has not arrived yet. */
  | "awaiting_stock"
  /** A COD dispatch (`commit_all`) found a reservation that is no longer active (ADR 0063 §2). */
  | "reservation_not_active";

/** Thrown inside the savepoint of a transition to undo its stock effect; never leaves `OrdersService`. */
export class TransitionRefused extends Error {
  constructor(readonly reason: TransitionRefusal) {
    super(reason);
  }
}

/** Who changes the stock: an admin is recorded on the `sale` movements. */
export interface StockEffectActor {
  readonly adminId: string | null;
}

/**
 * The stock effect of an order transition (ADR 0017, ADR 0022, ADR 0063 §2), applied to the order's reservations through
 * the sorted batch helpers of `ReservationsService`, in the savepoint `OrdersService.transition` opened. A refusal
 * throws `TransitionRefused` so the savepoint rolls back whatever was done; a reservation in a state that can only
 * come from damaged data throws a plain error.
 */
@Injectable()
export class OrderStockEffects {
  constructor(
    @Inject(OrdersRepository) private readonly orders: OrdersRepository,
    @Inject(ReservationsService) private readonly reservations: ReservationsService,
    @Inject(CodRepository) private readonly cod: CodRepository,
  ) {}

  async apply(
    tx: Transaction,
    order: OrderRow,
    move: { readonly from: OrderStatus; readonly to: OrderStatus; readonly effect: StockEffect },
    actor: StockEffectActor,
    now: Date,
  ): Promise<void> {
    switch (move.effect) {
      case "reserve":
        throw new RangeError("Reservations are created by the checkout, not by a transition");
      case "none":
        // COD settlement: money arrived for goods already sold at dispatch; the stock is never committed twice.
        return;
      case "commit_all":
        return this.commitAll(tx, order, actor);
      case "release":
      case "release_unsold":
        return this.release(tx, order, move.effect);
      case "commit":
        return this.commit(tx, order, move, actor, now);
    }
  }

  private async release(
    tx: Transaction,
    order: OrderRow,
    effect: "release" | "release_unsold",
  ): Promise<void> {
    const held = await this.orders.listReservationsOfOrder(tx, order.id);
    // `release_unsold` (a paid order, ADR 0022; a COD closure, ADR 0063) leaves the committed ones alone: no restock.
    if (effect === "release" && held.some((entry) => entry.status === "committed")) {
      throw new Error(
        `Order ${order.number} is awaiting payment but holds a committed reservation.`,
      );
    }
    // A reservation the generic sweep already expired (or released) has nothing left to give back.
    const active = held.filter((entry) => entry.status === "active");
    const results = await this.reservations.releaseManyIn(
      tx,
      active.map((entry) => entry.reservationId),
    );
    for (const entry of results) {
      if (!entry.result.ok) {
        throw new Error(
          `Releasing a reservation of order ${order.number} failed: ${entry.result.reason}`,
        );
      }
    }
  }

  /** Payment (awaiting_payment -> paid) or fulfilment (paid -> fulfilled). */
  private async commit(
    tx: Transaction,
    order: OrderRow,
    move: { readonly from: OrderStatus; readonly to: OrderStatus },
    actor: StockEffectActor,
    now: Date,
  ): Promise<void> {
    const held = await this.orders.listReservationsOfOrder(tx, order.id);
    const commitFor = move.to === "paid" ? "payment" : "fulfilment";
    if (move.to === "paid" && held.some((entry) => entry.status !== "active")) {
      // The stock is no longer held (swept or released): the order can not be paid. Committed ones are damaged data.
      assertNoCommitted(order, held);
      throw new TransitionRefused("order_not_payable");
    }
    if (
      move.to === "fulfilled" &&
      held.some((entry) => entry.status === "expired" || entry.status === "released")
    ) {
      throw new Error(`Paid order ${order.number} lost a reservation before fulfilment.`);
    }
    const deferred = await this.commitActive(tx, order, held, actor, commitFor);
    if (deferred.length === 0) {
      return;
    }
    if (move.from === "paid") {
      // Fulfilment needs every unit on hand; the commits above roll back with the savepoint.
      throw new TransitionRefused("awaiting_stock");
    }
    // Payment: what is on hand is sold, the backordered rest is held until the stock arrives and fulfilment commits it.
    const extended = await this.reservations.extendManyIn(tx, deferred, backorderHoldUntil(now));
    for (const entry of extended) {
      if (!entry.result.ok) {
        throw new Error(
          `Extending a backordered reservation of order ${order.number} failed: ${entry.result.reason}`,
        );
      }
    }
  }

  /**
   * COD dispatch (ADR 0063 §2): every reservation of the order is committed, or the whole dispatch is refused
   * (`reservation_not_active`, `awaiting_stock`); there is no backorder deferral. The expiry holds are cleared first,
   * under the same level -> reservation locks, because a committed reservation can not stay held (CHECK).
   */
  private async commitAll(
    tx: Transaction,
    order: OrderRow,
    actor: StockEffectActor,
  ): Promise<void> {
    const held = await this.orders.listReservationsOfOrder(tx, order.id);
    if (held.some((entry) => entry.status !== "active")) {
      assertNoCommitted(order, held);
      throw new TransitionRefused("reservation_not_active");
    }
    await this.cod.clearExpiryHolds(tx, held);
    const results = await this.reservations.commitManyIn(
      tx,
      held.map((entry) => entry.reservationId),
      { actorId: actor.adminId, reference: order.number },
    );
    for (const entry of results) {
      if (entry.result.ok) {
        continue;
      }
      if (entry.result.reason === "insufficient_stock") {
        throw new TransitionRefused("awaiting_stock");
      }
      if (entry.result.reason === "not_active") {
        // The sweep expired it between the read above and the level lock.
        throw new TransitionRefused("reservation_not_active");
      }
      throw new Error(
        `Committing a reservation of order ${order.number} for dispatch failed: ${entry.result.reason}`,
      );
    }
  }

  /** Commits the active reservations; answers the ids whose stock is not on hand (still active). */
  private async commitActive(
    tx: Transaction,
    order: OrderRow,
    held: readonly OrderReservationRow[],
    actor: StockEffectActor,
    commitFor: string,
  ): Promise<string[]> {
    const active = held.filter((entry) => entry.status === "active");
    const results = await this.reservations.commitManyIn(
      tx,
      active.map((entry) => entry.reservationId),
      { actorId: actor.adminId, reference: order.number },
    );
    const deferred: string[] = [];
    for (const entry of results) {
      if (entry.result.ok) {
        continue;
      }
      if (entry.result.reason !== "insufficient_stock") {
        throw new Error(
          `Committing a reservation of order ${order.number} for ${commitFor} failed: ${entry.result.reason}`,
        );
      }
      deferred.push(entry.reservationId);
    }
    return deferred;
  }
}

function assertNoCommitted(order: OrderRow, held: readonly OrderReservationRow[]): void {
  if (held.some((entry) => entry.status === "committed")) {
    throw new Error(`Order ${order.number} is awaiting payment but holds a committed reservation.`);
  }
}
