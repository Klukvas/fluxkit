import { hasPinnedCodBankProfile } from "../../integrations/cod-bank-profile-metadata.js";
import { resolvePinnedCodBankProfile } from "../../integrations/cod-bank-profile-runtime.js";
import { COD_BANK_PROFILE_CARRIER, CodCarrierPolicy } from "../registry/cod-carrier-policy.js";
import { IntegrationUnavailableError } from "../../integrations/installed-integrations.js";
import { lockShippingProfile } from "../registry/shipping-profile-lock.js";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  createMoney,
  decideShipmentTransition,
  isCodPaymentMethod,
  isTrackedShipmentStatus,
  PROVIDER_CODE_NOT_SENT,
  SHIPPING_LIMITS,
  type CodBankProfile,
  type Money,
  type ShipmentPayer,
  type ShipmentStatus,
  type ShippingCapability,
  type ShippingDestination,
  type ShippingProviderPort,
  type WaybillLookup,
  type WaybillRequest,
} from "@fluxkit/core";
import { CLOCK, type Clock } from "../../auth/clock.js";
import { retryOnDeadlock } from "../../common/deadlock-retry.js";
import { isUniqueViolation } from "../../common/postgres-errors.js";
import { notFound, ruleViolation, validationFailed } from "../../common/problem.js";
import { withTransaction, type DbExecutor, type Transaction } from "../../common/transaction.js";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { isFinishedManualCodShipment } from "../../orders/cod/closed-shipment.js";
import { parseAddress } from "../../orders/order-view.js";
import {
  OrdersRepository,
  type OrderRow,
  type OrderShippingRow,
  type ShipmentRow,
} from "../../orders/orders.repository.js";
import { orderPickupPointSchema } from "../../orders/orders.schemas.js";
import { OrdersService } from "../../orders/orders.service.js";
import { ShippingProviders } from "../registry/shipping-providers.js";
import {
  SHIPMENT_CALL_TIMEOUTS,
  type ShipmentCallTimeouts,
} from "../registry/provider-timeouts.js";
import { CodShipmentsService, type CodCreateClaim } from "./cod-shipments.service.js";
import { callProvider, describeOutcome } from "./provider-call.js";
import { ShipmentChanges, type ShipmentActorRef } from "./shipment-changes.js";
import {
  activeShipmentExists,
  codRefusal,
  invalidShipmentTransition,
  orderNotPaid,
  providerProblem,
  reconcileTooEarly,
  shipmentProviderUnavailable,
} from "./shipment-problems.js";
import { ShipmentTrackingService } from "./shipment-tracking.service.js";
import { shipmentStatusOf, toAdminShipment, type AdminShipmentView } from "./shipment-view.js";
import { checkWaybill, codAmountOf, type CheckedWaybill } from "./shipment-waybill.js";
import type {
  CreateShipmentBody,
  CreateShipmentResult,
  RecordManualShipmentBody,
  ShipmentList,
} from "./shipments.schemas.js";
import { ShipmentsRepository } from "./shipments.repository.js";
import { nextPollAfterAnswer, nextTrackAtOf } from "./tracking-schedule.js";

export { SHIPMENT_RETRY_AFTER_SECONDS } from "./shipment-problems.js";

/** A `pending` row older than this was left by a crash between the two transactions of a create: reconcile may settle it. */
export const STALE_PENDING_MS = 2 * 60_000;

/**
 * How far `findWaybill`'s window reaches past our own times on both sides (review M-2): before the shipment row's
 * `created_at` (clock skew between us and the carrier) and after the lookup (a save the carrier finished late).
 */
export const FIND_WAYBILL_MARGIN_MS = 5 * 60_000;

/**
 * The youngest an `unknown` or `pending` shipment may be for a "not found" of `reconcile` to make it `failed` (review M-2).
 * A carrier's list may lag right after a timed-out save; `failed` re-allows a create, so settling a young one on a negative
 * answer risks a duplicate waybill. A younger one answers `409 reconcile_too_early` and stays as it is; a FOUND waybill
 * settles at any age.
 */
export const RECONCILE_NOT_FOUND_MIN_AGE_MS = 5 * 60_000;

/** The largest label the API passes on (a carrier label is a page or two). */
export const LABEL_MAX_BYTES = 10 * 1024 * 1024;

/** Statuses whose waybill has a printable label. */
const LABEL_STATUSES: ReadonlySet<ShipmentStatus> = new Set([
  "created",
  "in_transit",
  "arrived",
  "delivered",
  "returning",
  "returned",
]);

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

export interface ShipmentLabel {
  readonly bytes: Uint8Array;
  readonly filename: string;
}

/** What the first transaction of a create hands to the carrier call. */
interface PreparedCreate {
  readonly row: ShipmentRow;
  readonly request: WaybillRequest;
  readonly provider: ShippingProviderPort;
}

/** A cash-on-delivery shipment (ADR 0063 §6): its results go through `CodShipmentsService`. */
function isCod(row: ShipmentRow): boolean {
  return codAmountOf(row) !== null;
}

/**
 * The shipment routes of an order (ADR 0029 decision 10, plan step 8): create, reconcile, cancel, refresh, label, list.
 *
 * - Every carrier call runs OUTSIDE any database transaction and lock, with the API's time limit
 *   (`SHIPMENT_CALL_TIMEOUTS`). A create first commits the `pending` row (under the order lock, after the checks), then
 *   asks the carrier, then records the answer in a second short transaction that locks the shipment row only.
 * - A lost answer (timeout, network failure, a thrown error, an answer that breaks the port, `unavailable` without the
 *   provider's proof `not_sent`) makes the shipment `unknown`;
 *   the admin settles it with `reconcile`, which asks the carrier for the waybill by our order number (`findWaybill`).
 *   Nothing here retries a carrier write.
 * - Status changes go through `ShipmentChanges` only. The order itself never changes here: fulfilment stays manual.
 * - Logs carry ids, the operation, the outcome kind, the typed reason and carrier codes only: never a name, a phone, a
 *   key or a carrier's message.
 */
@Injectable()
export class ShipmentsService {
  private readonly logger = new Logger("Shipments");

  constructor(
    @Inject(DRIZZLE) private readonly database: Database,
    @Inject(OrdersRepository) private readonly orders: OrdersRepository,
    @Inject(OrdersService) private readonly orderService: OrdersService,
    @Inject(ShipmentsRepository) private readonly shipments: ShipmentsRepository,
    @Inject(ShipmentChanges) private readonly changes: ShipmentChanges,
    @Inject(ShipmentTrackingService) private readonly tracking: ShipmentTrackingService,
    @Inject(CodShipmentsService) private readonly cod: CodShipmentsService,
    @Inject(ShippingProviders) private readonly registry: ShippingProviders,
    @Inject(CodCarrierPolicy) private readonly codCarrier: CodCarrierPolicy,
    @Inject(SHIPMENT_CALL_TIMEOUTS) private readonly timeouts: ShipmentCallTimeouts,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async list(orderId: string): Promise<ShipmentList> {
    if ((await this.orders.findById(this.database, orderId)) === undefined) {
      throw notFound("Order");
    }
    const rows = await this.orders.listShipments(this.database, [orderId]);
    const changes = await this.orders.listShipmentStatusChanges(
      this.database,
      rows.map((row) => row.id),
    );
    return { items: rows.map((row) => toAdminShipment(row, changes)) };
  }

  async create(
    orderId: string,
    adminId: string,
    body: CreateShipmentBody,
  ): Promise<CreateShipmentResult> {
    const actor: ShipmentActorRef = { type: "admin", adminId };
    const now = this.clock.now();
    let prepared: PreparedCreate;
    try {
      prepared = await this.inTransaction((tx) => this.prepare(tx, orderId, actor, body, now));
    } catch (error) {
      if (error instanceof IntegrationUnavailableError)
        throw ruleViolation(
          "The carrier is not available for new shipments.",
          "provider_not_enabled",
        );
      if (isUniqueViolation(error, "shipment_order_id_active_key")) {
        throw activeShipmentExists();
      }
      throw error;
    }
    const { row, request, provider } = prepared;

    // The pending row is committed: from here on nothing is locked while the carrier is asked.
    const outcome = await callProvider(this.timeouts.waybillMs, (signal) =>
      provider.createWaybill(request, signal),
    );
    const waybill =
      outcome.kind === "ok"
        ? checkWaybill(row, outcome.value, "createWaybill", this.logger)
        : undefined;
    let to: ShipmentStatus;
    let failure: CreateShipmentResult["failure"] = null;
    if (waybill !== undefined) {
      to = "created";
    } else if (
      outcome.kind === "failed" &&
      (outcome.reason !== "unavailable" || outcome.providerCodes.includes(PROVIDER_CODE_NOT_SENT))
    ) {
      // The carrier refused, or the provider proves the request never left (`not_sent`): no waybill exists.
      to = "failed";
      failure = { reason: outcome.reason, providerCodes: [...outcome.providerCodes] };
    } else {
      // Timeout, network failure, a thrown error, or an answer that breaks the port: a waybill may exist.
      to = "unknown";
    }
    if (outcome.kind !== "ok" || waybill === undefined) {
      this.logger.warn(
        `Shipment ${row.id} createWaybill: ${outcome.kind === "ok" ? "answer breaks the port" : describeOutcome(outcome)}; now ${to}`,
      );
    }
    const settled = isCod(row)
      ? await this.cod.settleCreate({ row, expected: ["pending"], to, waybill, actor })
      : await this.settle(row.id, ["pending"], to, actor, waybill, now);
    return { shipment: await this.view(this.database, settled), failure };
  }

  async recordManual(
    orderId: string,
    adminId: string,
    body: RecordManualShipmentBody,
  ): Promise<AdminShipmentView> {
    return this.view(this.database, await this.cod.recordManual(orderId, adminId, body));
  }

  async reconcile(
    orderId: string,
    shipmentId: string,
    adminId: string,
  ): Promise<AdminShipmentView> {
    const actor: ShipmentActorRef = { type: "admin", adminId };
    const now = this.clock.now();
    const row = await this.requireShipment(orderId, shipmentId);
    const status = shipmentStatusOf(row.status);
    const stalePending =
      status === "pending" && now.getTime() - row.createdAt.getTime() >= STALE_PENDING_MS;
    if (row.origin === "manual" || (status !== "unknown" && !stalePending)) {
      throw ruleViolation(
        "Only a shipment whose result is unknown can be checked with the carrier.",
        "shipment_not_unknown",
      );
    }
    const waybill = await this.lookUp(row, now);
    if (isCod(row)) {
      // COD (ADR 0063 §6): a missing waybill is never conclusive, however old; only a person confirms absence.
      if (waybill === undefined) {
        this.logger.warn(`Shipment ${row.id} findWaybill: not found; a COD claim stays open`);
        throw codRefusal("waybill_not_found");
      }
      const settled = await this.cod.settleCreate({
        row,
        expected: [status],
        to: "created",
        waybill,
        actor,
      });
      return this.view(this.database, settled);
    }
    const age = now.getTime() - row.createdAt.getTime();
    if (waybill === undefined && age < RECONCILE_NOT_FOUND_MIN_AGE_MS) {
      this.logger.warn(
        `Shipment ${row.id} findWaybill: not found yet; too young to settle as failed`,
      );
      throw reconcileTooEarly(RECONCILE_NOT_FOUND_MIN_AGE_MS - age);
    }
    const settled = await this.settle(
      row.id,
      [status],
      waybill === undefined ? "failed" : "created",
      actor,
      waybill,
      now,
    );
    return this.view(this.database, settled);
  }

  /** `findWaybill` for a shipment: the stored part of the waybill, `undefined` when the carrier has none; throws on failure. */
  private async lookUp(row: ShipmentRow, now: Date): Promise<CheckedWaybill | undefined> {
    const provider = await this.requireBoundProvider(row, "waybills");
    const lookup: WaybillLookup = {
      clientReference: row.clientReference,
      createdAfter: new Date(row.createdAt.getTime() - FIND_WAYBILL_MARGIN_MS).toISOString(),
      createdBefore: new Date(now.getTime() + FIND_WAYBILL_MARGIN_MS).toISOString(),
    };
    const outcome = await callProvider(this.timeouts.waybillMs, (signal) =>
      provider.findWaybill(lookup, signal),
    );
    if (outcome.kind !== "ok") {
      this.logger.warn(`Shipment ${row.id} findWaybill: ${describeOutcome(outcome)}`);
      throw providerProblem(outcome);
    }
    if (outcome.value === null) {
      return undefined;
    }
    const waybill = checkWaybill(row, outcome.value, "findWaybill", this.logger);
    if (waybill === undefined) {
      this.logger.warn(`Shipment ${row.id} findWaybill: answer breaks the port`);
      throw shipmentProviderUnavailable();
    }
    return waybill;
  }

  async cancel(orderId: string, shipmentId: string, adminId: string): Promise<AdminShipmentView> {
    const actor: ShipmentActorRef = { type: "admin", adminId };
    const row = await this.requireShipment(orderId, shipmentId);
    if (row.origin === "manual") {
      return this.view(this.database, await this.cod.cancelManual(orderId, shipmentId, actor));
    }
    if (isCod(row)) {
      return this.view(this.database, await this.cancelCod(row, actor));
    }
    if (!decideShipmentTransition(shipmentStatusOf(row.status), "cancelled", "admin").ok) {
      throw invalidShipmentTransition();
    }
    const provider = await this.requireBoundProvider(row, "cancelWaybill");
    if (row.providerRef === null) {
      throw new Error(`Shipment ${row.id} is ${row.status} without a provider ref`);
    }
    const providerRef = row.providerRef;
    const outcome = await callProvider(this.timeouts.waybillMs, (signal) =>
      provider.cancelWaybill({ providerRef }, signal),
    );
    if (outcome.kind !== "ok") {
      this.logger.warn(`Shipment ${row.id} cancelWaybill: ${describeOutcome(outcome)}`);
      throw providerProblem(outcome);
    }
    const now = this.clock.now();
    const cancelled = await this.inTransaction(async (tx) => {
      const locked = await this.shipments.lock(tx, row.id);
      if (locked === undefined) {
        throw notFound("Shipment");
      }
      const result = await this.changes.transition(tx, locked, "cancelled", actor, {
        now,
        columns: { nextTrackAt: null },
      });
      if (!result.ok) {
        // The carrier cancelled the waybill, but tracking moved the shipment on meanwhile: say so loudly.
        this.logger.warn(
          `Shipment ${row.id}: the carrier cancelled the waybill but the shipment is now ${locked.status}`,
        );
        throw invalidShipmentTransition();
      }
      return result.row;
    });
    return this.view(this.database, cancelled);
  }

  /**
   * `POST .../confirm-absent` (ADR 0063 §6, owner decision 1): an operator confirms that the waybill of an open COD claim
   * does not exist at the carrier. No carrier call; see `CodShipmentsService.confirmAbsent`.
   */
  async confirmAbsent(
    orderId: string,
    shipmentId: string,
    adminId: string,
    reason: string,
  ): Promise<AdminShipmentView> {
    const settled = await this.cod.confirmAbsent(orderId, shipmentId, adminId, reason);
    return this.view(this.database, settled);
  }

  /** A COD cancel: the claim is committed before the carrier call; the answer is applied fenced by its token. */
  private async cancelCod(row: ShipmentRow, actor: ShipmentActorRef): Promise<ShipmentRow> {
    const provider = await this.requireBoundProvider(row, "cancelWaybill");
    const claimed = await this.cod.claimCancel(row.orderId, row.id);
    const providerRef = claimed.providerRef;
    if (providerRef === null) {
      throw new Error(`Shipment ${row.id} is ${row.status} without a provider ref`);
    }
    const outcome = await callProvider(this.timeouts.waybillMs, (signal) =>
      provider.cancelWaybill({ providerRef }, signal),
    );
    if (outcome.kind !== "ok") {
      this.logger.warn(`Shipment ${row.id} cancelWaybill: ${describeOutcome(outcome)}`);
    }
    return this.cod.settleCancel(claimed, outcome, actor);
  }

  async refresh(orderId: string, shipmentId: string, adminId: string): Promise<AdminShipmentView> {
    const row = await this.requireShipment(orderId, shipmentId);
    if (!isTrackedShipmentStatus(shipmentStatusOf(row.status)) || row.trackingNumber === null) {
      throw ruleViolation(
        "Only a shipment with a waybill that is still on its way can be refreshed.",
        "shipment_not_tracked",
      );
    }
    const order = await this.orders.findById(this.database, orderId);
    if (order === undefined) {
      throw notFound("Order");
    }
    if (isFinishedManualCodShipment(order, row)) {
      throw ruleViolation("This cabinet waybill is no longer tracked.", "shipment_not_tracked");
    }
    const provider = await this.requireBoundProvider(row, "tracking");
    if (order.contactErasedAt !== null) {
      throw ruleViolation(
        "The order's contact data was erased; it cannot be tracked.",
        "contact_erased",
      );
    }
    const trackingNumber = row.trackingNumber;
    const outcome = await this.tracking.poll(provider, [trackingNumber], [recipientPhoneOf(order)]);
    if (outcome.kind !== "ok") {
      this.logger.warn(`Shipment ${row.id} track: ${describeOutcome(outcome)}`);
      throw providerProblem(outcome);
    }
    const applied = await this.tracking.applyAnswer(
      row.id,
      outcome.value.get(trackingNumber),
      { type: "admin", adminId },
      this.clock.now(),
    );
    return this.view(this.database, applied.row ?? row);
  }

  async label(orderId: string, shipmentId: string): Promise<ShipmentLabel> {
    const row = await this.requireShipment(orderId, shipmentId);
    if (row.origin === "manual") {
      throw ruleViolation("Print this waybill in the carrier cabinet.", "label_not_available");
    }
    if (
      row.providerRef === null ||
      row.trackingNumber === null ||
      !LABEL_STATUSES.has(shipmentStatusOf(row.status))
    ) {
      throw ruleViolation(
        "This shipment has no waybill to print (not created, failed or cancelled).",
        "label_not_available",
      );
    }
    const provider = await this.requireBoundProvider(row, "labels");
    // The carrier is told the waybill both ways: Nova Post prints by number, others by their own id (plan step 7b).
    const { providerRef, trackingNumber } = row;
    const outcome = await callProvider(this.timeouts.labelMs, (signal) =>
      provider.fetchLabel({ providerRef, trackingNumber, format: "pdf" }, signal),
    );
    if (outcome.kind !== "ok") {
      this.logger.warn(`Shipment ${row.id} fetchLabel: ${describeOutcome(outcome)}`);
      throw providerProblem(outcome);
    }
    const problem = labelProblem(outcome.value);
    if (problem !== undefined) {
      this.logger.warn(
        `Shipment ${row.id} fetchLabel: the answer is not a usable PDF (${problem})`,
      );
      throw shipmentProviderUnavailable();
    }
    return { bytes: outcome.value.bytes, filename: `label-${row.clientReference}.pdf` };
  }

  /**
   * The first transaction of a create, under the order lock: a carrier that makes waybills, no active shipment, and the
   * order's admission. A non-COD order is `paid` and passes the mark-fulfilled rule (no line awaiting stock; a rolled-back
   * dry run). A COD order (ADR 0063 §6) awaits dispatch before its deadline, its carrier collects COD, and the `pending`
   * row carries the create claim; then a dry run of `commit_all` and the stock holds. Commits before any carrier call.
   */
  private async prepare(
    tx: Transaction,
    orderId: string,
    actor: ShipmentActorRef & { type: "admin" },
    body: CreateShipmentBody,
    now: Date,
  ): Promise<PreparedCreate> {
    const order = await this.orders.lockById(tx, orderId);
    if (order === undefined) {
      throw notFound("Order");
    }
    if (order.codCollection === "manual") throw codRefusal("cod_manual_waybill");
    const codOrder = isCodPaymentMethod(order.paymentMethod);
    if (!codOrder && order.status !== "paid") {
      throw orderNotPaid();
    }
    if (order.contactErasedAt !== null) {
      // An erased order has no recipient (ADR 0033 decision 5); erasure refuses open orders, so only a manual change gets here.
      throw ruleViolation(
        "The order's contact data was erased; it cannot be shipped.",
        "contact_erased",
      );
    }
    const [snapshot] = await this.orders.listShipping(tx, [order.id]);
    if (snapshot === undefined || snapshot.providerCode === null) {
      if (codOrder && snapshot !== undefined && order.codBankProfileVersionId !== null) {
        throw codRefusal("cod_profile_unavailable");
      }
      throw ruleViolation(
        "The order's shipping method has no carrier, so there is no waybill to create.",
        "no_carrier",
      );
    }
    if (codOrder) {
      this.cod.assertCreateWindow(order, now);
      await this.requireNoActiveShipment(tx, order.id);
      await this.requireCodProfileIdentity(tx, order, snapshot.providerCode);
      if (this.codCarrier.isStubOnly(snapshot.providerCode)) throw codRefusal("carrier_no_cod");
    }
    await this.changes.lockActor(tx, actor);
    await lockShippingProfile(tx, snapshot.providerCode);
    const versionId = await this.registry.admit(tx, snapshot.providerCode);
    const provider = await this.requireBoundProvider(
      { providerCode: snapshot.providerCode, integrationCredentialVersionId: versionId },
      "waybills",
      tx,
    );
    if (body.declaredValue !== undefined && body.declaredValue.currency !== order.currency) {
      throw validationFailed([
        {
          path: "declaredValue.currency",
          code: "currency_mismatch",
          message: "The declared value must be in the order currency.",
        },
      ]);
    }
    if (codOrder) {
      this.requireCodCarrier(order, snapshot, provider);
    } else {
      await this.requireNoActiveShipment(tx, order.id);
      await this.assertFulfillable(tx, order, actor, now);
    }
    const pin = order.codBankProfileVersionId;
    const bankProfile =
      codOrder && pin !== null
        ? await this.pinnedProfile(tx, order, pin, provider.code)
        : undefined;
    const claim = codOrder ? this.cod.createClaim(order, now) : undefined;
    const prepared = await this.writePending(tx, {
      order,
      snapshot,
      provider,
      versionId,
      body,
      actor,
      now,
      claim,
      bankProfile,
    });
    if (claim !== undefined) {
      await this.cod.holdStock(tx, order);
    }
    return prepared;
  }

  private async requireNoActiveShipment(tx: Transaction, orderId: string): Promise<void> {
    if ((await this.shipments.findActive(tx, orderId)) !== undefined) throw activeShipmentExists();
  }

  private async requireCodProfileIdentity(tx: Transaction, order: OrderRow, providerCode: string) {
    const pin = order.codBankProfileVersionId;
    if (
      pin === null
        ? providerCode === COD_BANK_PROFILE_CARRIER
        : !(await hasPinnedCodBankProfile(tx, pin, providerCode))
    ) {
      throw codRefusal("cod_profile_unavailable");
    }
  }

  private async pinnedProfile(tx: Transaction, order: OrderRow, pin: string, providerCode: string) {
    const read = await resolvePinnedCodBankProfile(tx, pin, providerCode, order.currency);
    if (read === undefined) throw codRefusal("cod_profile_unavailable");
    return read;
  }

  private requireCodCarrier(
    order: OrderRow,
    snapshot: OrderShippingRow,
    provider: ShippingProviderPort,
  ): void {
    const capability = this.codCarrier.capability(provider);
    if (
      provider.code !== snapshot.providerCode ||
      capability?.currencies.includes(order.currency) !== true ||
      (order.codBankProfileVersionId !== null) !== (capability.requiresBankProfile === true) ||
      (capability.maxAmountMinor !== undefined && order.totalAmount > capability.maxAmountMinor)
    ) {
      throw codRefusal("carrier_no_cod");
    }
    const acceptsRoute = capability.acceptsRoute;
    if (acceptsRoute === undefined) return;
    const point = orderPickupPointSchema.safeParse(snapshot.destination);
    const address = parseAddress(order.shippingAddress);
    if (
      snapshot.kind !== "pickup_point" ||
      !point.success ||
      address === null ||
      !acceptsRoute({
        methodKind: snapshot.kind,
        countryCode: address.countryCode,
        pointKind: point.data.kind,
        pickupPointRef: point.data.providerRef,
        service: snapshot.providerService,
      })
    ) {
      throw codRefusal("carrier_no_cod");
    }
  }

  /** The mark-fulfilled rule of a paid order, read without committing anything (a rolled-back dry run). */
  private async assertFulfillable(
    tx: Transaction,
    order: OrderRow,
    actor: ShipmentActorRef & { type: "admin" },
    now: Date,
  ): Promise<void> {
    const fulfilment = await this.orderService.checkFulfilment(
      tx,
      order,
      { type: "admin", adminId: actor.adminId },
      now,
    );
    if (!fulfilment.ok) {
      throw fulfilment.reason === "awaiting_stock"
        ? ruleViolation("A backordered line is not on hand yet.", "awaiting_stock")
        : orderNotPaid();
    }
  }

  /** Writes the `pending` row (with the COD claim, if any) and builds the carrier request. */
  private async writePending(
    tx: Transaction,
    input: {
      readonly order: OrderRow;
      readonly snapshot: OrderShippingRow;
      readonly provider: ShippingProviderPort;
      readonly versionId: string | null;
      readonly body: CreateShipmentBody;
      readonly actor: ShipmentActorRef & { type: "admin" };
      readonly now: Date;
      readonly claim: CodCreateClaim | undefined;
      readonly bankProfile: (() => CodBankProfile) | undefined;
    },
  ): Promise<PreparedCreate> {
    const { order, snapshot, provider, body, claim } = input;
    const payer: ShipmentPayer =
      body.payer ?? (snapshot.payer === "recipient_on_delivery" ? "recipient" : "sender");
    const declaredValue = body.declaredValue ?? subtotalOf(order);
    const parcel = {
      weightGrams: body.weightGrams,
      lengthMm: body.lengthMm,
      widthMm: body.widthMm,
      heightMm: body.heightMm,
      seats: SHIPPING_LIMITS.seatsPerShipment,
    };
    const row = await this.changes.create(
      tx,
      {
        orderId: order.id,
        providerCode: provider.code,
        integrationCredentialVersionId: input.versionId,
        providerService: snapshot.providerService,
        clientReference: order.number,
        declaredValueAmount: declaredValue.amount,
        currency: declaredValue.currency,
        payer,
        ...parcel,
        ...claim?.columns,
        codBankProfileVersionId: order.codBankProfileVersionId,
        createdBy: input.actor.adminId,
        createdAt: input.now,
        updatedAt: input.now,
      },
      input.actor,
    );
    const request: WaybillRequest = {
      clientReference: order.number,
      service: snapshot.providerService,
      payer,
      declaredValue,
      parcel,
      description: body.description,
      recipient: recipientOf(order),
      destination: destinationOf(order, snapshot.kind, snapshot.destination),
      settings: await this.shipments.providerSettings(tx, provider.code),
      ...(claim === undefined
        ? {}
        : {
            cod:
              input.bankProfile === undefined
                ? claim.cod
                : {
                    ...claim.cod,
                    readBankProfile: input.bankProfile,
                  },
          }),
    };
    return { row, request, provider };
  }

  /**
   * The second transaction: locks the shipment and moves it from one of `expected` to `to` (with the waybill's columns for
   * `created`). When something else settled it first (a reconcile racing a slow create), it is left as it is and logged.
   */
  private async settle(
    shipmentId: string,
    expected: readonly ShipmentStatus[],
    to: ShipmentStatus,
    actor: ShipmentActorRef,
    waybill: CheckedWaybill | undefined,
    now: Date,
  ): Promise<ShipmentRow> {
    return this.inTransaction(async (tx) => {
      const locked = await this.shipments.lock(tx, shipmentId);
      if (locked === undefined) {
        throw notFound("Shipment");
      }
      if (!expected.includes(shipmentStatusOf(locked.status))) {
        this.logger.warn(
          `Shipment ${shipmentId}: settled as ${locked.status} meanwhile; the answer for ${to} is not applied`,
        );
        return locked;
      }
      const columns =
        to === "created" && waybill !== undefined
          ? {
              providerRef: waybill.providerRef,
              trackingNumber: waybill.trackingNumber,
              carrierCostAmount: waybill.carrierCostAmount,
              trackingAttempts: 0,
              nextTrackAt: nextTrackAtOf(nextPollAfterAnswer("created", locked.createdAt, now)),
            }
          : {};
      const result = await this.changes.transition(tx, locked, to, actor, { now, columns });
      if (!result.ok) {
        throw new Error(
          `Shipment ${shipmentId}: ${locked.status} -> ${to} refused: ${result.reason}`,
        );
      }
      return result.row;
    });
  }

  private async requireShipment(orderId: string, shipmentId: string): Promise<ShipmentRow> {
    const row = await this.shipments.find(this.database, orderId, shipmentId);
    if (row === undefined) {
      throw notFound("Shipment");
    }
    return row;
  }

  /** The loaded provider of the shipment, offering `capability`; a provider switched off since is a 409, not a 500. */
  private async requireBoundProvider(
    row: { providerCode: string; integrationCredentialVersionId: string | null },
    capability: ShippingCapability,
    executor: DbExecutor = this.database,
  ): Promise<ShippingProviderPort> {
    const provider = await this.registry.forShipment(row, executor);
    if (provider === undefined) {
      throw ruleViolation(
        "The carrier of this order is not enabled in this shop (SHIPPING_PROVIDERS_ENABLED).",
        row.integrationCredentialVersionId === null && !this.registry.delegated
          ? "provider_not_enabled"
          : "credential_unavailable",
      );
    }
    if (!provider.capabilities[capability]) {
      throw ruleViolation("The carrier does not offer this.", "carrier_not_supported");
    }
    return provider;
  }

  private async view(db: DbExecutor, row: ShipmentRow): Promise<AdminShipmentView> {
    return toAdminShipment(row, await this.orders.listShipmentStatusChanges(db, [row.id]));
  }

  private inTransaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
    return retryOnDeadlock(
      () => withTransaction(this.database, work),
      (message) => this.logger.warn(message),
    );
  }
}

function subtotalOf(order: OrderRow): Money {
  const subtotal = createMoney(order.subtotalAmount, order.currency);
  if (!subtotal.ok) {
    throw new RangeError(`Order ${order.number} has a subtotal core rejects: ${subtotal.reason}`);
  }
  return subtotal.money;
}

/** Why a label answer is not passed on, or `undefined` when it is a PDF within the size cap. */
function labelProblem(value: { bytes: unknown; contentType: unknown }): string | undefined {
  if (value.contentType !== "application/pdf") {
    return "content_type";
  }
  const bytes = value.bytes;
  if (!(bytes instanceof Uint8Array)) {
    return "not_bytes";
  }
  if (bytes.length > LABEL_MAX_BYTES) {
    return "too_large";
  }
  if (PDF_MAGIC.some((byte, index) => bytes[index] !== byte)) {
    return "not_pdf";
  }
  return undefined;
}

/** The recipient the carrier needs: the address's recipient when the shopper gave one, else the order contact. */
function recipientOf(order: OrderRow): WaybillRequest["recipient"] {
  const address = parseAddress(order.shippingAddress);
  const contact = liveContactOf(order);
  return {
    firstName: address?.recipientFirstName ?? contact.firstName,
    lastName: address?.recipientLastName ?? contact.lastName,
    phone: recipientPhoneOf(order),
  };
}

function recipientPhoneOf(order: OrderRow): string {
  return parseAddress(order.shippingAddress)?.recipientPhone ?? liveContactOf(order).phone;
}

/**
 * The order contact of a live order. An erased contact (ADR 0033 decision 5) exists only on a closed order without an
 * active shipment (the erasure blockers), which create and refresh refuse before they get here: reaching it is a bug.
 */
function liveContactOf(order: OrderRow): { firstName: string; lastName: string; phone: string } {
  const { firstName, lastName, phone } = order;
  if (firstName === null || lastName === null || phone === null) {
    throw new Error(`Order ${order.number} has an erased contact; it cannot be shipped`);
  }
  return { firstName, lastName, phone };
}

function destinationOf(order: OrderRow, kind: string, destination: unknown): ShippingDestination {
  if (kind === "pickup_point") {
    const point = orderPickupPointSchema.parse(destination);
    return { kind: "pickup_point", cityRef: point.cityRef, pickupPointRef: point.providerRef };
  }
  const address = parseAddress(order.shippingAddress);
  if (kind !== "address" || address === null) {
    // A carrier method of kind store_pickup, or an address order without an address: damaged data (CHECKs prevent both).
    throw new Error(`Order ${order.number} has no destination for a waybill (kind ${kind})`);
  }
  return { kind: "address", address };
}
