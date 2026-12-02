import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  createMoney,
  PROVIDER_CODE_NOT_SENT,
  type Money,
  type ShipmentStatus,
} from "@fluxkit/core";
import { CLOCK, type Clock } from "../../auth/clock.js";
import { retryOnDeadlock } from "../../common/deadlock-retry.js";
import { isUniqueViolation } from "../../common/postgres-errors.js";
import { notFound } from "../../common/problem.js";
import { withTransaction, type Transaction } from "../../common/transaction.js";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { ReservationsService } from "../../inventory/reservations/reservations.service.js";
import { COD_CLAIM_OVERDUE_AFTER_MS } from "../../orders/cod/cod-attention.service.js";
import {
  OrdersRepository,
  type OrderRow,
  type ShipmentRow,
} from "../../orders/orders.repository.js";
import { OrdersService } from "../../orders/orders.service.js";
import { AdminAuditWriter } from "../../privacy/audit/admin-audit.writer.js";
import {
  SHIPMENT_CALL_TIMEOUTS,
  type ShipmentCallTimeouts,
} from "../registry/provider-timeouts.js";
import {
  raiseCodShipmentAttention,
  raiseCodShipmentAttentionOnce,
} from "./cod-shipment-attention.js";
import { ShippingProviders } from "../registry/shipping-providers.js";
import type { ProviderCallOutcome } from "./provider-call.js";
import { ShipmentChanges, type ShipmentActorRef } from "./shipment-changes.js";
import {
  activeShipmentExists,
  codClaimTooRecent,
  codOutcomeUnknown,
  codRefusal,
  invalidShipmentTransition,
  providerProblem,
  trackingNumberConflict,
} from "./shipment-problems.js";
import { shipmentStatusOf } from "./shipment-view.js";
import type { CheckedWaybill } from "./shipment-waybill.js";
import type { RecordManualShipmentBody } from "./shipments.schemas.js";
import { ShipmentsRepository, type ShipmentUpdate } from "./shipments.repository.js";
import { nextPollAfterAnswer, nextTrackAtOf } from "./tracking-schedule.js";

/** The claim columns of a COD shipment's create, written with its `pending` row (ADR 0063 §6). */
export interface CodCreateClaim {
  readonly columns: {
    readonly operation: "create";
    readonly operationToken: string;
    readonly operationClaimedAt: Date;
    readonly codAmount: number;
    readonly codCurrency: string;
  };
  /** What the carrier is asked to collect: the order total in the order currency, never the declared value. */
  readonly cod: Money;
}

/** A create or reconcile answer to apply to a COD shipment, fenced by the claim token read before the carrier call. */
export interface CodCreateResult {
  readonly row: ShipmentRow;
  readonly expected: readonly ShipmentStatus[];
  readonly to: "created" | "failed" | "unknown";
  readonly waybill: CheckedWaybill | undefined;
  readonly actor: ShipmentActorRef;
}

/** What a carrier-reported status did to a COD shipment in tracking. */
export type CodTrackingOutcome =
  | { readonly kind: "changed"; readonly row: ShipmentRow }
  | { readonly kind: "ignored" }
  /** Not a COD concern: apply the status as for any shipment. */
  | { readonly kind: "default" };

/**
 * Applies the carrier-reported status to the locked shipment with extra columns (tracking's journal, event and poll
 * schedule); `undefined` when the machine refuses it. `via` first moves the shipment through a status the carrier skipped
 * between two polls (`created -> returning -> returned`), in the same transaction.
 */
export type CarrierStatusApply = (
  columns: ShipmentUpdate,
  options?: { readonly via?: ShipmentStatus },
) => Promise<ShipmentRow | undefined>;

const NO_CLAIM = Object.freeze({
  operation: null,
  operationToken: null,
  operationClaimedAt: null,
}) satisfies ShipmentUpdate;

const DISPATCHED_STATUSES: ReadonlySet<string> = new Set(["fulfilled_unpaid", "fulfilled"]);

/**
 * Carrier statuses that prove a parcel moved: reported while a cancel claim is open, they prove the cancel did not happen
 * (orchestrator decision 2026-12-01, step 3 review). `returned` proves it too; it is handled on its own
 * (`returnedDuringCancel`) because a cancel claim is only taken on a `created` shipment and the machine has no
 * `created -> returned`.
 */
const MOVEMENT_STATUSES: ReadonlySet<ShipmentStatus> = new Set([
  "in_transit",
  "arrived",
  "delivered",
  "returning",
]);

/**
 * Statuses from which a carrier's `returned` is reached through an implied `returning` step: the carrier skipped it between
 * two polls, and core's machine only has `returning -> returned` (step 5 review). COD shipments only.
 */
const RETURNING_SKIPPABLE_FROM: ReadonlySet<ShipmentStatus> = new Set([
  "created",
  "in_transit",
  "arrived",
]);

/** The implied step before `returned`, or none when the shipment already reads `returning` (or cannot return). */
function impliedReturningStep(row: ShipmentRow): { readonly via?: ShipmentStatus } {
  return RETURNING_SKIPPABLE_FROM.has(shipmentStatusOf(row.status)) ? { via: "returning" } : {};
}

/**
 * The cash-on-delivery side of shipments (ADR 0063 §5, §6, §8); non-COD shipments never come here (ADR 0029 unchanged).
 *
 * - Lock order everywhere: `sales_order -> shipment -> inventory`. Carrier I/O stays outside transactions (the callers in
 *   `ShipmentsService` and `ShipmentTrackingService` make the calls).
 * - A create or cancel is claimed (`operation`, a fresh `operation_token`, `operation_claimed_at`) in the transaction before
 *   the carrier call; its result applies only for the same shipment, token and expected status (fencing). A stale answer
 *   never clears a newer claim or hold; when it proves a waybill exists it raises `stale_carrier_answer`.
 * - The claim clears on `created`, a definitive failure, a confirmed cancellation or an operator's confirmed absence; an
 *   unknown result keeps it. The stock holds (`expiry_held`) clear on a definitive failure, a confirmed cancellation or a
 *   confirmed absence, and the order then expires in the same transaction when its deadline has passed.
 * - Logs and events carry ids and codes only.
 */
@Injectable()
export class CodShipmentsService {
  private readonly logger = new Logger("CodShipments");

  constructor(
    @Inject(DRIZZLE) private readonly database: Database,
    @Inject(OrdersRepository) private readonly orders: OrdersRepository,
    @Inject(OrdersService) private readonly orderService: OrdersService,
    @Inject(ShipmentsRepository) private readonly shipments: ShipmentsRepository,
    @Inject(ShipmentChanges) private readonly changes: ShipmentChanges,
    @Inject(ReservationsService) private readonly reservations: ReservationsService,
    @Inject(AdminAuditWriter) private readonly audit: AdminAuditWriter,
    @Inject(ShippingProviders) private readonly providers: ShippingProviders,
    @Inject(SHIPMENT_CALL_TIMEOUTS) private readonly timeouts: ShipmentCallTimeouts,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Before reading the carrier or profile, refuse COD orders that can no longer enter dispatch. */
  assertCreateWindow(order: OrderRow, now: Date): void {
    assertAwaitingDispatch(order);
    if (order.expiresAt.getTime() <= now.getTime()) {
      throw codRefusal("cod_dispatch_deadline_passed");
    }
  }

  /** Build a claim only after the locked order and carrier profile have passed admission. */
  createClaim(order: OrderRow, now: Date): CodCreateClaim {
    const total = createMoney(order.totalAmount, order.currency);
    if (!total.ok) {
      throw new RangeError(`Order ${order.number} has a total core rejects: ${total.reason}`);
    }
    if (total.money.amount <= 0) {
      throw codRefusal("zero_total");
    }
    return {
      columns: {
        operation: "create",
        operationToken: randomUUID(),
        operationClaimedAt: now,
        codAmount: total.money.amount,
        codCurrency: total.money.currency,
      },
      cod: total.money,
    };
  }

  /**
   * After the claimed `pending` row (same transaction, inventory locks last): a dry run of `commit_all` over every
   * reservation of the order, then the expiry holds. A reservation the sweep expired first refuses
   * `reservation_not_active` and the whole transaction rolls back, so no carrier call happens.
   */
  async holdStock(tx: Transaction, order: OrderRow): Promise<void> {
    const ids = (await this.orders.listReservationsOfOrder(tx, order.id)).map(
      (entry) => entry.reservationId,
    );
    for (const entry of await this.reservations.checkCommitManyIn(tx, ids)) {
      if (entry.result.ok) continue;
      if (entry.result.reason === "insufficient_stock") throw codRefusal("awaiting_stock");
      if (entry.result.reason === "not_active") throw codRefusal("reservation_not_active");
      throw new Error(
        `Order ${order.number}: a reservation cannot be committed: ${entry.result.reason}`,
      );
    }
    for (const entry of await this.reservations.holdExpiryManyIn(tx, ids)) {
      if (!entry.result.ok) throw codRefusal("reservation_not_active");
    }
  }

  /** Record an external waybill, its first journal entry, stock holds and audit event atomically. */
  async recordManual(
    orderId: string,
    adminId: string,
    body: RecordManualShipmentBody,
  ): Promise<ShipmentRow> {
    try {
      return await this.inTransaction(async (tx) => {
        const order = await this.orders.lockById(tx, orderId);
        if (order === undefined) throw notFound("Order");
        if (order.paymentMethod !== "cod" || order.codCollection !== "manual") {
          throw codRefusal("not_cod_manual");
        }
        if (order.status !== "awaiting_payment") throw codRefusal("cod_order_not_open");
        const now = this.clock.now();
        this.assertCreateWindow(order, now);
        if ((await this.shipments.findActive(tx, orderId)) !== undefined) {
          throw activeShipmentExists();
        }
        if (
          body.codAmount.amount !== order.totalAmount ||
          body.codAmount.currency !== order.currency
        ) {
          throw codRefusal("cod_amount_mismatch");
        }
        const row = await this.insertManual(tx, order, adminId, body.trackingNumber, now);
        await this.holdStock(tx, order);
        await this.audit.record(tx, adminId, {
          action: "shipment.manual_recorded",
          targetKind: "order",
          targetId: orderId,
          detail: { shipmentId: row.id },
        });
        return row;
      });
    } catch (error) {
      if (isUniqueViolation(error, "shipment_order_id_active_key")) throw activeShipmentExists();
      if (isUniqueViolation(error, "shipment_provider_code_tracking_number_key")) {
        throw trackingNumberConflict();
      }
      throw error;
    }
  }

  private async insertManual(
    tx: Transaction,
    order: OrderRow,
    adminId: string,
    trackingNumber: string,
    now: Date,
  ): Promise<ShipmentRow> {
    const [snapshot] = await this.orders.listShipping(tx, [order.id]);
    if (snapshot === undefined || snapshot.providerCode === null) {
      throw new Error(`Manual COD order ${order.id} is missing its carrier snapshot`);
    }
    const actor = { type: "admin", adminId } as const;
    await this.changes.lockActor(tx, actor);
    const versionId = await this.providers.manualTrackingBinding(tx, snapshot.providerCode);
    return this.changes.create(
      tx,
      {
        orderId: order.id,
        origin: "manual",
        providerCode: snapshot.providerCode,
        providerService: snapshot.providerService,
        integrationCredentialVersionId: versionId,
        trackingNumber,
        clientReference: order.number,
        currency: order.currency,
        payer: snapshot.payer === "recipient_on_delivery" ? "recipient" : "sender",
        codAmount: order.totalAmount,
        codCurrency: order.currency,
        codConfirmedAmount: order.totalAmount,
        codConfirmedCurrency: order.currency,
        createdBy: adminId,
        createdAt: now,
        updatedAt: now,
        nextTrackAt: nextTrackAtOf(nextPollAfterAnswer("created", now, now)),
      },
      actor,
    );
  }

  /** Applies a create or reconcile answer (see `CodCreateResult`) in its own transaction. */
  async settleCreate(result: CodCreateResult): Promise<ShipmentRow> {
    return this.inTransaction(async (tx) => {
      const { order, locked } = await this.lockPair(tx, result.row.orderId, result.row.id);
      const now = this.clock.now();
      if (!isFenced(locked, "create", result.row.operationToken, result.expected)) {
        await this.staleAnswer(tx, locked, result.to === "created", "create");
        return locked;
      }
      if (result.to === "unknown") {
        return this.move(tx, locked, "unknown", result.actor, { now });
      }
      if (result.to === "failed") {
        const failed = await this.move(tx, locked, "failed", result.actor, {
          now,
          columns: NO_CLAIM,
        });
        await this.releaseHolds(tx, order, now);
        return failed;
      }
      if (result.waybill === undefined) {
        throw new Error(`Shipment ${locked.id}: created without a waybill`);
      }
      return this.created(tx, locked, result.waybill, result.actor, now);
    });
  }

  /**
   * The cancel claim of a COD shipment, before the carrier call (order -> shipment locks): only while the order awaits
   * dispatch (`cod_dispatched` after, even when the shipment still reads `created`), with no open operation, from a
   * cancellable status. Returns the claimed row with its token.
   */
  async claimCancel(orderId: string, shipmentId: string): Promise<ShipmentRow> {
    return this.inTransaction(async (tx) => {
      const { order, locked } = await this.lockPair(tx, orderId, shipmentId);
      assertCanCancel(order, locked);
      if (locked.origin !== "api" || locked.providerRef === null) {
        throw invalidShipmentTransition();
      }
      const now = this.clock.now();
      return this.shipments.update(tx, locked.id, {
        operation: "cancel",
        operationToken: randomUUID(),
        operationClaimedAt: now,
        updatedAt: now,
      });
    });
  }

  /** Staff already cancelled this waybill at the carrier. No claim or carrier call is needed. */
  async cancelManual(
    orderId: string,
    shipmentId: string,
    actor: ShipmentActorRef,
  ): Promise<ShipmentRow> {
    return this.inTransaction(async (tx) => {
      const { order, locked } = await this.lockPair(tx, orderId, shipmentId);
      assertCanCancel(order, locked);
      if (locked.origin !== "manual") throw invalidShipmentTransition();
      const now = this.clock.now();
      const cancelled = await this.move(tx, locked, "cancelled", actor, {
        now,
        columns: { nextTrackAt: null },
      });
      await this.releaseHolds(tx, order, now);
      return cancelled;
    });
  }

  /**
   * Applies the carrier's answer to a cancel claim. Success: `cancelled`, claim and holds clear (the order expires if its
   * deadline passed). A definitive refusal (or proof it was never sent): the claim clears, nothing else changed, the
   * carrier problem is thrown. An uncertain answer keeps the claim and throws 503. A stale answer changes nothing.
   */
  async settleCancel(
    claimed: ShipmentRow,
    outcome: ProviderCallOutcome<void>,
    actor: ShipmentActorRef,
  ): Promise<ShipmentRow> {
    const definitive = outcome.kind === "ok" || isDefinitiveFailure(outcome);
    const settled = await this.inTransaction(async (tx) => {
      const { order, locked } = await this.lockPair(tx, claimed.orderId, claimed.id);
      if (!isFenced(locked, "cancel", claimed.operationToken, ["created"])) {
        await this.staleAnswer(
          tx,
          locked,
          outcome.kind === "ok" && locked.status !== "cancelled",
          "cancel",
        );
        return undefined;
      }
      if (outcome.kind !== "ok") {
        return definitive
          ? this.shipments.update(tx, locked.id, { ...NO_CLAIM, updatedAt: this.clock.now() })
          : locked;
      }
      const now = this.clock.now();
      const cancelled = await this.move(tx, locked, "cancelled", actor, {
        now,
        columns: { ...NO_CLAIM, nextTrackAt: null },
      });
      await this.releaseHolds(tx, order, now);
      return cancelled;
    });
    if (outcome.kind !== "ok") {
      throw definitive ? providerProblem(outcome) : codOutcomeUnknown();
    }
    if (settled === undefined) {
      throw invalidShipmentTransition();
    }
    return settled;
  }

  /**
   * Operator-confirmed absence (ADR 0063 §6, owner decision 1): for a COD shipment of an awaiting order with an open claim,
   * fenced by the current token under order -> shipment -> inventory locks. A create claim settles `failed`, a cancel claim
   * `cancelled`; the claim and the holds clear as for a definitive failure or a confirmed cancellation. The reason goes to
   * the shipment journal with the acting admin; the admin audit log records `shipment.confirmed_absent` with ids and codes
   * only (never the reason) in the same transaction; events carry ids only. A claim younger than the carrier call timeout
   * and the overdue threshold (`COD_CLAIM_OVERDUE_AFTER_MS`) is refused `claim_too_recent`: its answer may still arrive.
   */
  async confirmAbsent(
    orderId: string,
    shipmentId: string,
    adminId: string,
    reason: string,
  ): Promise<ShipmentRow> {
    return this.inTransaction(async (tx) => {
      const { order, locked } = await this.lockPair(tx, orderId, shipmentId);
      if (locked.codAmount === null) {
        throw codRefusal("not_cod_shipment");
      }
      if (locked.origin === "manual") throw codRefusal("no_open_operation");
      assertAwaitingDispatch(order);
      if (locked.operation === null) {
        throw codRefusal("no_open_operation");
      }
      const now = this.clock.now();
      this.assertClaimOldEnough(locked, now);
      const to: ShipmentStatus = locked.operation === "create" ? "failed" : "cancelled";
      const columns: ShipmentUpdate =
        to === "cancelled" ? { ...NO_CLAIM, nextTrackAt: null } : NO_CLAIM;
      const settled = await this.move(
        tx,
        locked,
        to,
        { type: "admin", adminId },
        {
          now,
          columns,
          reason,
        },
      );
      await this.releaseHolds(tx, order, now);
      await this.audit.record(tx, adminId, {
        action: "shipment.confirmed_absent",
        targetKind: "order",
        targetId: order.id,
        detail: { shipmentId: locked.id, operation: locked.operation, toStatus: to },
      });
      this.logger.log(`Shipment ${locked.id}: absence confirmed by admin ${adminId}; now ${to}`);
      return settled;
    });
  }

  /**
   * A carrier-reported status of a COD shipment in tracking, under order -> shipment locks (step 3 review decisions):
   * - `cancelled` before dispatch is a confirmed cancellation (claim and holds clear); after dispatch it never changes
   *   anything but raises `waybill_cancelled_after_dispatch`, once per order and shipment (`carrierCancelled`).
   * - A movement status while a cancel claim is open proves the cancel did not happen: the claim clears (as for a
   *   definitive refusal), the status applies and `stale_carrier_answer` is raised. `returned` proves it too: likewise,
   *   through `returning` (see `returnedDuringCancel`), and before dispatch it then closes the carrier work as below.
   * - `returned` before dispatch closes the carrier work of the order: the holds clear (the order expires when its
   *   deadline passed) and `waybill_returned_before_dispatch` is raised; the order may be cancelled or get a new label.
   * - `returned` from `created`, `in_transit` or `arrived` (the carrier skipped `returning` between two polls) passes
   *   through an implied `returning`, before and after dispatch alike; after dispatch the order is untouched and its
   *   closure can then use `returned` (step 5 review).
   * Everything else is applied as for any shipment (`default`); a status the machine refuses is `ignored`.
   */
  async applyCarrierStatus(
    tx: Transaction,
    order: OrderRow,
    row: ShipmentRow,
    to: ShipmentStatus,
    apply: CarrierStatusApply,
  ): Promise<CodTrackingOutcome> {
    if (to === "cancelled") {
      return this.carrierCancelled(tx, order, row, apply);
    }
    if (row.operation === "cancel") {
      if (to === "returned") {
        return this.returnedDuringCancel(tx, order, row, apply);
      }
      return MOVEMENT_STATUSES.has(to)
        ? this.movedDuringCancel(tx, row, to, apply)
        : this.ignoredDuringCancel(row, to);
    }
    if (to === "returned") {
      return order.status === "awaiting_payment"
        ? this.returnedBeforeDispatch(tx, order, row, apply)
        : this.returnedAfterDispatch(apply, row);
    }
    return { kind: "default" };
  }

  private async carrierCancelled(
    tx: Transaction,
    order: OrderRow,
    row: ShipmentRow,
    apply: CarrierStatusApply,
  ): Promise<CodTrackingOutcome> {
    if (order.fulfilledAt !== null) {
      await raiseCodShipmentAttentionOnce(tx, {
        orderId: order.id,
        shipmentId: row.id,
        code: "waybill_cancelled_after_dispatch",
      });
      this.logger.warn(`Shipment ${row.id}: the carrier cancelled a dispatched COD waybill`);
      return { kind: "ignored" };
    }
    const cancelled = await apply(NO_CLAIM);
    if (cancelled === undefined) return { kind: "ignored" };
    await this.releaseHolds(tx, order, this.clock.now());
    return { kind: "changed", row: cancelled };
  }

  private async movedDuringCancel(
    tx: Transaction,
    row: ShipmentRow,
    to: ShipmentStatus,
    apply: CarrierStatusApply,
    via?: ShipmentStatus,
  ): Promise<CodTrackingOutcome> {
    const moved = await apply(NO_CLAIM, via === undefined ? {} : { via });
    if (moved === undefined) return { kind: "ignored" };
    await raiseCodShipmentAttention(tx, {
      orderId: row.orderId,
      shipmentId: row.id,
      code: "stale_carrier_answer",
    });
    this.logger.warn(
      `Shipment ${row.id}: the carrier reported ${to} while a cancel was open; the cancel did not happen, claim cleared`,
    );
    return { kind: "changed", row: moved };
  }

  /**
   * `returned` during an open cancel claim (review finding): the parcel went out and came back, so the cancel did not
   * happen and confirm-absent must not record `cancelled`. As for a movement status, plus, before dispatch, the
   * returned-before-dispatch closing, all in this one transaction. The claim's shipment is `created`, so it passes through
   * `returning` (the carrier skipped it between two polls).
   */
  private async returnedDuringCancel(
    tx: Transaction,
    order: OrderRow,
    row: ShipmentRow,
    apply: CarrierStatusApply,
  ): Promise<CodTrackingOutcome> {
    const outcome = await this.movedDuringCancel(
      tx,
      row,
      "returned",
      apply,
      impliedReturningStep(row).via,
    );
    if (outcome.kind === "changed" && order.status === "awaiting_payment") {
      await this.closeReturnedBeforeDispatch(tx, order, row.id);
    }
    return outcome;
  }

  private ignoredDuringCancel(row: ShipmentRow, to: ShipmentStatus): CodTrackingOutcome {
    this.logger.warn(`Shipment ${row.id}: carrier status ${to} not applied while a cancel is open`);
    return { kind: "ignored" };
  }

  private async returnedBeforeDispatch(
    tx: Transaction,
    order: OrderRow,
    row: ShipmentRow,
    apply: CarrierStatusApply,
  ): Promise<CodTrackingOutcome> {
    const returned = await apply({}, impliedReturningStep(row));
    if (returned === undefined) return { kind: "ignored" };
    await this.closeReturnedBeforeDispatch(tx, order, row.id);
    return { kind: "changed", row: returned };
  }

  /** `returned` after dispatch: only the shipment moves (through `returning` when skipped); the order is not touched. */
  private async returnedAfterDispatch(
    apply: CarrierStatusApply,
    row: ShipmentRow,
  ): Promise<CodTrackingOutcome> {
    const returned = await apply({}, impliedReturningStep(row));
    return returned === undefined ? { kind: "ignored" } : { kind: "changed", row: returned };
  }

  /** A returned waybill of an undispatched order: its holds clear (the order may expire) and staff are told. */
  private async closeReturnedBeforeDispatch(
    tx: Transaction,
    order: OrderRow,
    shipmentId: string,
  ): Promise<void> {
    await this.releaseHolds(tx, order, this.clock.now());
    await raiseCodShipmentAttention(tx, {
      orderId: order.id,
      shipmentId,
      code: "waybill_returned_before_dispatch",
    });
    this.logger.warn(`Shipment ${shipmentId}: a COD waybill came back before dispatch`);
  }

  /** The order row, then the shipment row, both locked; the shipment must be one of THAT order. */
  async lockPair(
    tx: Transaction,
    orderId: string,
    shipmentId: string,
  ): Promise<{ order: OrderRow; locked: ShipmentRow }> {
    const order = await this.orders.lockById(tx, orderId);
    if (order === undefined) {
      throw notFound("Order");
    }
    const locked = await this.shipments.lock(tx, shipmentId);
    if (locked === undefined || locked.orderId !== order.id) {
      throw notFound("Shipment");
    }
    return { order, locked };
  }

  private async created(
    tx: Transaction,
    locked: ShipmentRow,
    waybill: CheckedWaybill,
    actor: ShipmentActorRef,
    now: Date,
  ): Promise<ShipmentRow> {
    const confirmed = waybill.cod?.confirmed ?? null;
    const row = await this.move(tx, locked, "created", actor, {
      now,
      columns: {
        ...NO_CLAIM,
        providerRef: waybill.providerRef,
        trackingNumber: waybill.trackingNumber,
        carrierCostAmount: waybill.carrierCostAmount,
        codConfirmedAmount: confirmed?.amount ?? null,
        codConfirmedCurrency: confirmed?.currency ?? null,
        trackingAttempts: 0,
        nextTrackAt: nextTrackAtOf(nextPollAfterAnswer("created", locked.createdAt, now)),
      },
    });
    if (waybill.cod?.matches !== true) {
      await raiseCodShipmentAttention(tx, {
        orderId: locked.orderId,
        shipmentId: locked.id,
        code: "cod_amount_unconfirmed",
      });
      this.logger.warn(`Shipment ${locked.id}: the carrier did not confirm the COD amount`);
    }
    return row;
  }

  private async move(
    tx: Transaction,
    locked: ShipmentRow,
    to: ShipmentStatus,
    actor: ShipmentActorRef,
    options: { readonly now: Date; readonly columns?: ShipmentUpdate; readonly reason?: string },
  ): Promise<ShipmentRow> {
    const result = await this.changes.transition(tx, locked, to, actor, options);
    if (!result.ok) {
      if (actor.type === "admin" && options.reason !== undefined) {
        throw invalidShipmentTransition();
      }
      throw new Error(`Shipment ${locked.id}: ${locked.status} -> ${to} refused: ${result.reason}`);
    }
    return result.row;
  }

  /**
   * Confirm-absent waits until the claim's own answer can no longer arrive: past the carrier call timeout and the
   * overdue threshold of the attention list, whichever is longer.
   */
  private assertClaimOldEnough(locked: ShipmentRow, now: Date): void {
    if (locked.operationClaimedAt === null) {
      // CHECK shipment_operation_claim_check: an operation always has its claim time.
      throw new Error(`Shipment ${locked.id} has an operation without a claim time`);
    }
    const minimumAgeMs = Math.max(this.timeouts.waybillMs, COD_CLAIM_OVERDUE_AFTER_MS);
    const remainingMs = locked.operationClaimedAt.getTime() + minimumAgeMs - now.getTime();
    if (remainingMs > 0) {
      throw codClaimTooRecent(remainingMs);
    }
  }

  /**
   * The order's reservations go back to their own expiry (inventory locks, after the order and shipment locks). When the
   * dispatch deadline already passed, the order expires here (its active reservations are released by that transition).
   */
  private async releaseHolds(tx: Transaction, order: OrderRow, now: Date): Promise<void> {
    const ids = (await this.orders.listReservationsOfOrder(tx, order.id)).map(
      (entry) => entry.reservationId,
    );
    for (const entry of await this.reservations.clearExpiryHoldManyIn(tx, ids)) {
      if (!entry.result.ok) {
        throw new Error(
          `Order ${order.number}: a held reservation vanished: ${entry.result.reason}`,
        );
      }
    }
    if (order.status !== "awaiting_payment" || order.expiresAt.getTime() > now.getTime()) {
      return;
    }
    const expired = await this.orderService.transition(
      tx,
      order,
      "expired",
      { type: "system" },
      { now },
    );
    if (!expired.ok) {
      throw new Error(
        `Order ${order.number}: expiring after the carrier operation was refused: ${expired.reason}`,
      );
    }
  }

  private async staleAnswer(
    tx: Transaction,
    row: ShipmentRow,
    provesWaybill: boolean,
    operation: "create" | "cancel",
  ): Promise<void> {
    this.logger.warn(
      `Shipment ${row.id} ${operation}: the carrier answer does not match the open claim (now ${row.status}); not applied`,
    );
    if (provesWaybill) {
      await raiseCodShipmentAttention(tx, {
        orderId: row.orderId,
        shipmentId: row.id,
        code: "stale_carrier_answer",
      });
    }
  }

  private inTransaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
    return retryOnDeadlock(
      () => withTransaction(this.database, work),
      (message) => this.logger.warn(message),
    );
  }
}

function assertCanCancel(order: OrderRow, shipment: ShipmentRow): void {
  if (DISPATCHED_STATUSES.has(order.status) || order.codShipmentId !== null) {
    throw codRefusal("cod_dispatched");
  }
  if (order.status !== "awaiting_payment") throw invalidShipmentTransition();
  if (shipment.operation !== null) throw codRefusal("operation_in_progress");
  if (shipment.status !== "created") throw invalidShipmentTransition();
}

function assertAwaitingDispatch(order: OrderRow): void {
  if (DISPATCHED_STATUSES.has(order.status)) {
    throw codRefusal("cod_dispatched");
  }
  if (order.status !== "awaiting_payment") {
    throw codRefusal("cod_order_not_open");
  }
}

/** The answer belongs to the open claim: same operation, same token, and the shipment is still where it was. */
function isFenced(
  locked: ShipmentRow,
  operation: "create" | "cancel",
  token: string | null,
  expected: readonly ShipmentStatus[],
): boolean {
  return (
    token !== null &&
    locked.operation === operation &&
    locked.operationToken === token &&
    expected.includes(shipmentStatusOf(locked.status))
  );
}

/** A carrier refusal, or `unavailable` with the provider's proof that nothing was sent: nothing happened there. */
function isDefinitiveFailure(outcome: Exclude<ProviderCallOutcome<void>, { kind: "ok" }>): boolean {
  return (
    outcome.kind === "failed" &&
    (outcome.reason !== "unavailable" || outcome.providerCodes.includes(PROVIDER_CODE_NOT_SENT))
  );
}

export function isCodShipment(row: ShipmentRow): boolean {
  return row.codAmount !== null;
}
