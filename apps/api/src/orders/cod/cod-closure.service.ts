import { Inject, Injectable, Logger } from "@nestjs/common";
import { isCodPaymentMethod } from "@fluxkit/core";
import { CLOCK, type Clock } from "../../auth/clock.js";
import { retryOnDeadlock } from "../../common/deadlock-retry.js";
import { withTransaction, type Transaction } from "../../common/transaction.js";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { OrdersRepository, type OrderRow } from "../orders.repository.js";
import { OrdersService } from "../orders.service.js";
import { CodRepository } from "./cod.repository.js";

/** The parcel is coming or came back to the shop: a `returned` closure needs no other evidence. */
const RETURN_SHIPMENT_STATUSES: readonly string[] = Object.freeze(["returning", "returned"]);

export const COD_CLOSURE_DISPOSITIONS = Object.freeze(["returned", "lost"] as const);

export type CodClosureDisposition = (typeof COD_CLOSURE_DISPOSITIONS)[number];

/** `POST /admin/orders/{id}/cod-closure` (reason and evidence already trimmed and validated by the route). */
export interface CodClosureRequest {
  readonly disposition: CodClosureDisposition;
  readonly reason: string;
  readonly evidenceReference: string | null;
}

/** `cod_evidence_required`: `lost` always, and `returned` unless the carrier shows the parcel coming back (ADR 0063 §3). */
export type CodClosureRefusal = "not_found" | "invalid_transition" | "cod_evidence_required";

export type CodClosureResult =
  | { readonly ok: true; readonly order: OrderRow }
  | { readonly ok: false; readonly reason: CodClosureRefusal };

/**
 * Closes a dispatched COD order that will not be paid (ADR 0063 §3, owner decision 2): `fulfilled_unpaid -> cancelled`
 * with the operation `cod_closure`, the disposition (`returned` or `lost`), the reason and the optional evidence
 * reference, under `sales_order -> shipment` locks. The stock effect is `release_unsold`: every reservation was committed
 * at dispatch, so nothing is released and nothing is restocked (the physical return is the manual inventory adjustment).
 * Emits `order.cancelled`; the unpaid end releases the discount code (owner decision 3).
 */
@Injectable()
export class CodClosureService {
  private readonly logger = new Logger("CodClosure");

  constructor(
    @Inject(DRIZZLE) private readonly database: Database,
    @Inject(OrdersRepository) private readonly orders: OrdersRepository,
    @Inject(OrdersService) private readonly service: OrdersService,
    @Inject(CodRepository) private readonly cod: CodRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async close(
    orderId: string,
    adminId: string | null,
    request: CodClosureRequest,
  ): Promise<CodClosureResult> {
    const now = this.clock.now();
    return retryOnDeadlock(
      () =>
        withTransaction(this.database, (tx) => this.closeIn(tx, orderId, adminId, request, now)),
      (message) => this.logger.warn(message),
    );
  }

  private async closeIn(
    tx: Transaction,
    orderId: string,
    adminId: string | null,
    request: CodClosureRequest,
    now: Date,
  ): Promise<CodClosureResult> {
    const order = await this.orders.lockById(tx, orderId);
    if (order === undefined) {
      return { ok: false, reason: "not_found" };
    }
    if (!isCodPaymentMethod(order.paymentMethod) || order.status !== "fulfilled_unpaid") {
      return { ok: false, reason: "invalid_transition" };
    }
    // The pinned shipment is locked after the order (COD lock order, ADR 0063 §6), so tracking cannot move it meanwhile.
    const pinned =
      order.codShipmentId === null
        ? undefined
        : await this.cod.lockShipmentOfOrder(tx, order.id, order.codShipmentId);
    if (!hasEvidence(request, pinned?.status)) {
      return { ok: false, reason: "cod_evidence_required" };
    }
    const result = await this.service.transition(
      tx,
      order,
      "cancelled",
      { type: "admin", adminId },
      {
        now,
        reason: request.reason,
        operation: "cod_closure",
        codClosure: { disposition: request.disposition, evidence: request.evidenceReference },
      },
    );
    if (!result.ok) {
      throw new Error(`Closing dispatched COD order ${order.number} was refused: ${result.reason}`);
    }
    if (pinned?.origin === "manual") await this.cod.stopManualTracking(tx, pinned.id);
    return { ok: true, order: result.order };
  }
}

function hasEvidence(request: CodClosureRequest, shipmentStatus: string | undefined): boolean {
  if (request.evidenceReference !== null) {
    return true;
  }
  return (
    request.disposition === "returned" &&
    shipmentStatus !== undefined &&
    RETURN_SHIPMENT_STATUSES.includes(shipmentStatus)
  );
}
