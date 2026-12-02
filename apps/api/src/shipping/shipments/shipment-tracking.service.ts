import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  CARRIER_CODE_PATTERN,
  CARRIER_REPORTED_SHIPMENT_STATUSES,
  isTrackedShipmentStatus,
  SHIPPING_LIMITS,
  type CarrierReportedShipmentStatus,
  type ShipmentStatus,
  type ShippingProviderPort,
  type TrackingUpdate,
} from "@fluxkit/core";
import { withJobTransaction, type JobLimits } from "../../common/job-limits.js";
import { withTransaction, type Transaction } from "../../common/transaction.js";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { isFinishedManualCodShipment } from "../../orders/cod/closed-shipment.js";
import {
  OrdersRepository,
  type OrderRow,
  type ShipmentRow,
} from "../../orders/orders.repository.js";
import { ShippingProviders } from "../registry/shipping-providers.js";
import {
  SHIPMENT_CALL_TIMEOUTS,
  type ShipmentCallTimeouts,
} from "../registry/provider-timeouts.js";
import { CodShipmentsService, type CarrierStatusApply } from "./cod-shipments.service.js";
import { callProvider, type ProviderCallOutcome } from "./provider-call.js";
import { ShipmentChanges, type ShipmentActorRef } from "./shipment-changes.js";
import { shipmentStatusOf } from "./shipment-view.js";
import {
  ShipmentsRepository,
  type DueShipment,
  type ShipmentUpdate,
  type TrackingCursor,
} from "./shipments.repository.js";
import {
  nextPollAfterAnswer,
  nextPollAfterFailure,
  nextTrackAtOf,
  type NextPoll,
} from "./tracking-schedule.js";

/** What one answered (or failed) poll did to one shipment. */
export type TrackingApplied =
  /** A new status, journalled with an event. */
  | "changed"
  /** The same status (maybe a new carrier code), or the carrier had nothing for this number. */
  | "unchanged"
  /** The carrier reported a status the machine does not allow from here: logged, not applied. */
  | "ignored"
  /** The poll failed: the try count went up and the next poll moved out. */
  | "retry"
  /** No longer polled when the row was locked (cancelled meanwhile, or deleted). Nothing written. */
  | "gone";

export interface TrackingApplyResult {
  readonly applied: TrackingApplied;
  /** The shipment as it is now (`undefined` for `gone` without a row). */
  readonly row: ShipmentRow | undefined;
  /** Still not terminal after 30 days: no next poll is set (the job logs it). */
  readonly gaveUp: boolean;
}

/** The carrier code and time of an answer, stored whatever the status does; nothing when the carrier had no entry. */
function carrierColumnsOf(update: TrackingUpdate | undefined): {
  carrierStatusCode?: string;
  carrierStatusAt?: Date | null;
} {
  return update === undefined
    ? {}
    : { carrierStatusCode: update.carrierStatusCode, carrierStatusAt: update.carrierStatusAt };
}

function isUpdate(value: unknown, requested: ReadonlySet<string>): value is TrackingUpdate {
  const update = value as Partial<TrackingUpdate> | null;
  return (
    typeof update === "object" &&
    update !== null &&
    typeof update.trackingNumber === "string" &&
    requested.has(update.trackingNumber) &&
    (update.status === null ||
      CARRIER_REPORTED_SHIPMENT_STATUSES.includes(
        update.status as CarrierReportedShipmentStatus,
      )) &&
    typeof update.carrierStatusCode === "string" &&
    CARRIER_CODE_PATTERN.test(update.carrierStatusCode) &&
    (update.carrierStatusAt === null ||
      (update.carrierStatusAt instanceof Date && !Number.isNaN(update.carrierStatusAt.getTime())))
  );
}

/**
 * Polling a carrier for shipment statuses (ADR 0029 decision 10), shared by the tracking job (actor `system`) and the
 * admin refresh (actor `admin`). The carrier is asked OUTSIDE any transaction (`poll`); each answer is then applied to one
 * shipment in its own short transaction (`applyAnswer`, `applyFailure`) that locks only that shipment row, except for a
 * COD shipment (ADR 0063 §6): its order is locked first, then the shipment, both re-read (`CodShipmentsService`
 * decides what a carrier cancellation, a movement during an open cancel and a return mean for it; a COD `returned` that
 * skipped `returning` passes through an implied `returning`, a non-COD one is ignored as ADR 0029 says).
 * Tracking never fulfils an order: dispatch stays an admin action.
 */
@Injectable()
export class ShipmentTrackingService {
  private readonly logger = new Logger("ShipmentTracking");

  constructor(
    @Inject(DRIZZLE) private readonly database: Database,
    @Inject(ShipmentsRepository) private readonly shipments: ShipmentsRepository,
    @Inject(OrdersRepository) private readonly orders: OrdersRepository,
    @Inject(ShipmentChanges) private readonly changes: ShipmentChanges,
    @Inject(CodShipmentsService) private readonly cod: CodShipmentsService,
    @Inject(ShippingProviders) private readonly registry: ShippingProviders,
    @Inject(SHIPMENT_CALL_TIMEOUTS) private readonly timeouts: ShipmentCallTimeouts,
  ) {}

  async providerFor(row: DueShipment): Promise<ShippingProviderPort | undefined> {
    return this.registry.forShipment(row);
  }
  listDue(now: Date, after: TrackingCursor | undefined, limit: number): Promise<DueShipment[]> {
    // Scan retained/disabled/revoked work too. Unavailable groups get their own backoff.
    return this.shipments.listDue(this.database, {
      now,
      after,
      limit,
      providerCodes: this.registry.legacyTrackingCodes(),
    });
  }

  /**
   * One `track` call for at most `SHIPPING_LIMITS.maxTrackingNumbersPerCall` numbers, with the API's time limit. The
   * answer is keyed by tracking number; an entry that breaks the port (a number we did not ask for, a code that is not a
   * code, a status that is not a carrier status) is dropped and counted in a warning, never stored.
   */
  async poll(
    provider: ShippingProviderPort,
    trackingNumbers: readonly string[],
    phones: readonly string[],
  ): Promise<ProviderCallOutcome<ReadonlyMap<string, TrackingUpdate>>> {
    if (
      trackingNumbers.length === 0 ||
      trackingNumbers.length > SHIPPING_LIMITS.maxTrackingNumbersPerCall
    ) {
      throw new RangeError("A track call takes 1 to maxTrackingNumbersPerCall numbers");
    }
    const outcome = await callProvider(this.timeouts.trackingMs, (signal) =>
      provider.track({ trackingNumbers, phones: [...new Set(phones)] }, signal),
    );
    if (outcome.kind !== "ok") {
      return outcome;
    }
    if (!Array.isArray(outcome.value)) {
      return { kind: "threw", errorName: "MalformedProviderResult" };
    }
    const requested = new Set(trackingNumbers);
    const updates = new Map<string, TrackingUpdate>();
    let dropped = 0;
    for (const entry of outcome.value as unknown[]) {
      if (isUpdate(entry, requested)) {
        updates.set(entry.trackingNumber, entry);
      } else {
        dropped += 1;
      }
    }
    if (dropped > 0) {
      this.logger.warn(
        `Provider ${provider.code} track: ${String(dropped)} answer entries break the port and were dropped`,
      );
    }
    return { kind: "ok", value: updates };
  }

  /**
   * Applies what the carrier answered for one shipment (`update` undefined: it had nothing for that number). A new status
   * goes through `ShipmentChanges` (journal row with the carrier code, event); the same status only refreshes the carrier
   * code. Either way the try count goes back to 0 and the next poll is set by the status (`TRACKING_INTERVAL_MS`).
   */
  applyAnswer(
    shipmentId: string,
    update: TrackingUpdate | undefined,
    actor: ShipmentActorRef,
    now: Date,
    limits?: JobLimits,
  ): Promise<TrackingApplyResult> {
    return this.inTransaction(limits, async (tx) => {
      const { order, row } = await this.lockForTracking(tx, shipmentId);
      if (
        row === undefined ||
        !isTrackedShipmentStatus(shipmentStatusOf(row.status)) ||
        isFinishedManualCodShipment(order, row)
      ) {
        return { applied: "gone", row, gaveUp: false };
      }
      const status = shipmentStatusOf(row.status);
      const keep = nextPollAfterAnswer(status, row.createdAt, now);
      if (update?.status === undefined || update.status === null || update.status === status) {
        return this.reschedule(tx, row, carrierColumnsOf(update), keep, now, "unchanged");
      }
      const reported = { ...update, status: update.status };
      const poll = nextPollAfterAnswer(reported.status, row.createdAt, now);
      const changed = await this.applyStatus(tx, { order, row, reported, actor, now, poll });
      if (changed !== undefined) {
        return { applied: "changed", row: changed, gaveUp: poll.kind === "given_up" };
      }
      // A COD shipment keeps what the carrier said even when it is not applied (a cancel after dispatch): staff see it
      // as evidence (step 3 review). A non-COD one keeps the ADR 0029 behaviour.
      const ignoredColumns = order === undefined ? {} : carrierColumnsOf(update);
      return this.reschedule(tx, row, ignoredColumns, keep, now, "ignored");
    });
  }

  /**
   * A new carrier status through `ShipmentChanges` (journal row with the carrier code, event); `undefined` when it is not
   * applied (the machine refuses it, or the COD rules of `CodShipmentsService.applyCarrierStatus` say so).
   */
  private async applyStatus(
    tx: Transaction,
    input: {
      readonly order: OrderRow | undefined;
      readonly row: ShipmentRow;
      readonly reported: TrackingUpdate & { readonly status: CarrierReportedShipmentStatus };
      readonly actor: ShipmentActorRef;
      readonly now: Date;
      readonly poll: NextPoll;
    },
  ): Promise<ShipmentRow | undefined> {
    const { order, row, reported, actor, now, poll } = input;
    const step = async (
      current: ShipmentRow,
      to: ShipmentStatus,
      options: { readonly carrierStatusCode: string | null; readonly columns: ShipmentUpdate },
    ): Promise<ShipmentRow | undefined> => {
      const changed = await this.changes.transition(tx, current, to, actor, { now, ...options });
      if (changed.ok) return changed.row;
      this.logger.warn(
        `Shipment ${row.id}: the carrier reported ${reported.status} (code ${reported.carrierStatusCode}); ${current.status} -> ${to} is not allowed (${changed.reason}); ignored`,
      );
      return undefined;
    };
    const transition: CarrierStatusApply = async (extra, options = {}) => {
      // The intermediate status is implied, not reported: its journal row carries no carrier code.
      const current =
        options.via === undefined
          ? row
          : await step(row, options.via, { carrierStatusCode: null, columns: {} });
      if (current === undefined) return undefined;
      const reached = await step(current, reported.status, {
        carrierStatusCode: reported.carrierStatusCode,
        columns: {
          ...carrierColumnsOf(reported),
          ...extra,
          trackingAttempts: 0,
          nextTrackAt: nextTrackAtOf(poll),
        },
      });
      if (reached === undefined && options.via !== undefined) {
        // The intermediate step is already written: never leave it half applied (the transaction rolls back).
        throw new Error(
          `Shipment ${row.id}: ${options.via} -> ${reported.status} refused after the intermediate step`,
        );
      }
      return reached;
    };
    if (order === undefined) {
      return transition({});
    }
    const cod = await this.cod.applyCarrierStatus(tx, order, row, reported.status, transition);
    if (cod.kind === "default") {
      return transition({});
    }
    return cod.kind === "changed" ? cod.row : undefined;
  }

  /** A failed poll of one shipment: one more try counted, the next poll by the growing delay. Never a status change. */
  applyFailure(shipmentId: string, now: Date, limits?: JobLimits): Promise<TrackingApplyResult> {
    return this.inTransaction(limits, async (tx) => {
      const { order, row } = await this.lockForTracking(tx, shipmentId);
      if (
        row === undefined ||
        !isTrackedShipmentStatus(shipmentStatusOf(row.status)) ||
        isFinishedManualCodShipment(order, row)
      ) {
        return { applied: "gone", row, gaveUp: false };
      }
      const attempts = row.trackingAttempts + 1;
      const poll = nextPollAfterFailure(attempts, row.createdAt, now);
      const updated = await this.shipments.update(tx, row.id, {
        trackingAttempts: attempts,
        nextTrackAt: nextTrackAtOf(poll),
        updatedAt: now,
      });
      return { applied: "retry", row: updated, gaveUp: poll.kind === "given_up" };
    });
  }

  /**
   * The shipment locked for one tracking write. A COD shipment (ADR 0063 §6) has its order locked FIRST
   * (`sales_order -> shipment`): its order id is read without a lock, which is safe because it never changes.
   */
  private async lockForTracking(
    tx: Transaction,
    shipmentId: string,
  ): Promise<{ order: OrderRow | undefined; row: ShipmentRow | undefined }> {
    const probe = await this.shipments.findById(tx, shipmentId);
    if (probe === undefined) {
      return { order: undefined, row: undefined };
    }
    if (probe.codAmount === null) {
      return { order: undefined, row: await this.shipments.lock(tx, shipmentId) };
    }
    const order = await this.orders.lockById(tx, probe.orderId);
    return { order, row: await this.shipments.lock(tx, shipmentId) };
  }

  private async reschedule(
    tx: Transaction,
    row: ShipmentRow,
    carrierColumns: { carrierStatusCode?: string; carrierStatusAt?: Date | null },
    poll: NextPoll,
    now: Date,
    applied: "unchanged" | "ignored",
  ): Promise<TrackingApplyResult> {
    const updated = await this.shipments.update(tx, row.id, {
      ...carrierColumns,
      trackingAttempts: 0,
      nextTrackAt: nextTrackAtOf(poll),
      updatedAt: now,
    });
    return { applied, row: updated, gaveUp: poll.kind === "given_up" };
  }

  private inTransaction<T>(
    limits: JobLimits | undefined,
    work: (tx: Transaction) => Promise<T>,
  ): Promise<T> {
    return limits === undefined
      ? withTransaction(this.database, work)
      : withJobTransaction(this.database, work, limits);
  }
}
