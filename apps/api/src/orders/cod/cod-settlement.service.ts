import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  canonicalPayoutReference,
  createMoney,
  decideCodSettlement,
  isCodPaymentMethod,
  type CodPayoutLine,
  type CodSettlementDecision,
  type Money,
} from "@fluxkit/core";
import { CLOCK, type Clock } from "../../auth/clock.js";
import { retryOnDeadlock } from "../../common/deadlock-retry.js";
import { withTransaction, type Transaction } from "../../common/transaction.js";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { OrdersRepository, type OrderRow } from "../orders.repository.js";
import { OrdersService } from "../orders.service.js";
import type { NewCodAttention } from "./cod-attention.repository.js";
import { CodAttentionService } from "./cod-attention.service.js";
import { CodRepository, type CodPayoutRow } from "./cod.repository.js";

/** `POST /admin/orders/{id}/cod-settlement`: the payout the carrier sent, as the admin entered it. */
export interface CodSettlementRequest {
  readonly payoutReference: string;
  readonly gross: Money;
  readonly net?: Money | null;
}

/**
 * Why a payout does not settle the order (409 `rule_violation`, ADR 0063 §3, §4). `amount_mismatch` covers both a
 * partial payout (recorded as `partial_payout` attention) and a surplus.
 */
export type CodSettlementRefusal =
  | "not_found"
  | "invalid_transition"
  | "cod_order_closed"
  | "cod_payout_conflict"
  | "amount_mismatch"
  | "currency_mismatch"
  | "invalid_payout_reference"
  | "invalid_amount"
  | "invalid_net_amount";

export type CodSettlementResult =
  | { readonly ok: true; readonly order: OrderRow; readonly replay: boolean }
  | { readonly ok: false; readonly reason: CodSettlementRefusal };

interface SettlementOutcome {
  readonly result: CodSettlementResult;
  /** Recorded in its own transaction after this one, so the refusal cannot lose it. */
  readonly attention?: NewCodAttention;
}

function refused(reason: CodSettlementRefusal, attention?: NewCodAttention): SettlementOutcome {
  return { result: { ok: false, reason }, attention };
}

/** A core refusal as the route reports it: both amount reasons are `amount_mismatch` (ADR 0063, Refinements). */
function refusalOf(decision: Extract<CodSettlementDecision, { ok: false }>): CodSettlementRefusal {
  return decision.reason === "amount_below_total" || decision.reason === "amount_above_total"
    ? "amount_mismatch"
    : decision.reason;
}

function lineOf(row: CodPayoutRow): CodPayoutLine {
  return {
    payoutReference: row.payoutReference,
    gross: storedMoney(row.grossAmount, row.currency),
    net: row.netAmount === null ? null : storedMoney(row.netAmount, row.currency),
  };
}

function totalOf(order: OrderRow): Money {
  return storedMoney(order.totalAmount, order.currency);
}

/** Money read from a row; anything core rejects is corrupt data (the CHECKs make it impossible). */
function storedMoney(amount: number, currency: string): Money {
  const money = createMoney(amount, currency);
  if (!money.ok) {
    throw new RangeError(`A stored COD amount is rejected by core: ${money.reason}`);
  }
  return money.money;
}

/**
 * Confirms the carrier's payout of a dispatched COD order (ADR 0063 §3, §4): `fulfilled_unpaid -> fulfilled` with the
 * operation `cod_settlement` (stock effect `none`; `paid_at` and the canonical payout reference set, `fulfilled_at`
 * untouched), one `cod_payout` line (carrier and waybill copied from the order's pinned shipment) and `order.cod_settled`,
 * all in one transaction under `sales_order -> shipment` locks. Core `decideCodSettlement` decides. The same request
 * again answers the settled order (replay); a different one is `cod_payout_conflict`. A partial payout and a payout for
 * a closed order raise attention in their own transaction. References and amounts never reach logs or events.
 */
@Injectable()
export class CodSettlementService {
  private readonly logger = new Logger("CodSettlement");

  constructor(
    @Inject(DRIZZLE) private readonly database: Database,
    @Inject(OrdersRepository) private readonly orders: OrdersRepository,
    @Inject(OrdersService) private readonly service: OrdersService,
    @Inject(CodRepository) private readonly cod: CodRepository,
    @Inject(CodAttentionService) private readonly attention: CodAttentionService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async settle(
    orderId: string,
    adminId: string | null,
    request: CodSettlementRequest,
  ): Promise<CodSettlementResult> {
    const now = this.clock.now();
    const outcome = await retryOnDeadlock(
      () =>
        withTransaction(this.database, (tx) => this.settleIn(tx, orderId, adminId, request, now)),
      (message) => this.logger.warn(message),
    );
    if (outcome.attention !== undefined) {
      await this.attention.record(outcome.attention);
    }
    return outcome.result;
  }

  private async settleIn(
    tx: Transaction,
    orderId: string,
    adminId: string | null,
    request: CodSettlementRequest,
    now: Date,
  ): Promise<SettlementOutcome> {
    const order = await this.orders.lockById(tx, orderId);
    if (order === undefined) {
      return refused("not_found");
    }
    if (!isCodPaymentMethod(order.paymentMethod)) {
      return refused("invalid_transition");
    }
    if (order.status === "cancelled" && order.codClosureDisposition !== null) {
      return this.afterClosure(order, request);
    }
    if (order.status === "fulfilled") {
      return this.replay(tx, order, request);
    }
    if (order.status !== "fulfilled_unpaid") {
      return refused("invalid_transition");
    }
    return this.settleDispatched(tx, order, adminId, request, now);
  }

  /** Owner decision 4: no payout line, no order change, no event; accounting handles the money by hand. */
  private afterClosure(order: OrderRow, request: CodSettlementRequest): SettlementOutcome {
    const reference = canonicalPayoutReference(request.payoutReference);
    if (!reference.ok) {
      return refused("invalid_payout_reference");
    }
    return refused("cod_order_closed", {
      orderId: order.id,
      code: "payout_after_closure",
      shipmentId: order.codShipmentId,
      payoutReference: reference.reference,
      amount: request.gross.amount,
      currency: request.gross.currency,
    });
  }

  private async replay(
    tx: Transaction,
    order: OrderRow,
    request: CodSettlementRequest,
  ): Promise<SettlementOutcome> {
    const stored = await this.cod.findPayout(tx, order.id);
    if (stored === undefined) {
      throw new Error(`Settled COD order ${order.number} has no payout line (corrupt data)`);
    }
    const decision = decideCodSettlement({
      ...this.inputOf(order, request),
      existing: lineOf(stored),
    });
    return decision.ok
      ? { result: { ok: true, order, replay: true } }
      : refused(refusalOf(decision));
  }

  private async settleDispatched(
    tx: Transaction,
    order: OrderRow,
    adminId: string | null,
    request: CodSettlementRequest,
    now: Date,
  ): Promise<SettlementOutcome> {
    const waybill = await this.lockPinnedShipment(tx, order);
    const decision = decideCodSettlement(this.inputOf(order, request));
    if (!decision.ok) {
      return refused(refusalOf(decision), this.partialPayout(order, request, decision));
    }
    // The order row is already locked FOR UPDATE (settleIn): the payout trigger's FOR SHARE read of it then takes no new
    // lock, where a SHARE taken first and upgraded later would deadlock two settlements.
    await this.cod.insertPayout(
      tx,
      {
        orderId: order.id,
        shipmentId: waybill.id,
        carrier: waybill.carrier,
        waybill: waybill.trackingNumber,
        payoutReference: decision.line.payoutReference,
        grossAmount: decision.line.gross.amount,
        netAmount: decision.line.net?.amount ?? null,
        currency: decision.line.gross.currency,
      },
      adminId,
    );
    const result = await this.service.transition(
      tx,
      order,
      "fulfilled",
      { type: "admin", adminId },
      {
        now,
        operation: "cod_settlement",
        paymentReference: decision.line.payoutReference,
      },
    );
    if (!result.ok) {
      throw new Error(
        `Settling dispatched COD order ${order.number} was refused: ${result.reason}`,
      );
    }
    if (waybill.origin === "manual") await this.cod.stopManualTracking(tx, waybill.id);
    return { result: { ok: true, order: result.order, replay: false } };
  }

  /** A gross above zero but below the total is a partial payout: kept as attention, never settlement or closure. */
  private partialPayout(
    order: OrderRow,
    request: CodSettlementRequest,
    decision: Extract<CodSettlementDecision, { ok: false }>,
  ): NewCodAttention | undefined {
    const reference = canonicalPayoutReference(request.payoutReference);
    if (decision.reason !== "amount_below_total" || !reference.ok) {
      return undefined;
    }
    return {
      orderId: order.id,
      code: "partial_payout",
      shipmentId: order.codShipmentId,
      payoutReference: reference.reference,
      amount: request.gross.amount,
      currency: request.gross.currency,
    };
  }

  /** The order's pinned shipment, locked after the order (COD lock order, ADR 0063 §6), with its carrier and waybill. */
  private async lockPinnedShipment(tx: Transaction, order: OrderRow) {
    const pinned =
      order.codShipmentId === null
        ? undefined
        : await this.cod.lockShipmentOfOrder(tx, order.id, order.codShipmentId);
    if (pinned === undefined || pinned.trackingNumber === null) {
      throw new Error(`Dispatched COD order ${order.number} has no pinned waybill (corrupt data)`);
    }
    return {
      id: pinned.id,
      carrier: pinned.providerCode,
      trackingNumber: pinned.trackingNumber,
      origin: pinned.origin,
    };
  }

  private inputOf(order: OrderRow, request: CodSettlementRequest) {
    return {
      orderTotal: totalOf(order),
      payoutReference: request.payoutReference,
      gross: request.gross,
      net: request.net ?? null,
    };
  }
}
