import type { Money, ShipmentStatus } from "../types.js";
import type { AdminShippingProviderFailureReason } from "./shipping.js";

// ----------------------------------------------------------------- shipments

export type ShipmentPayer = "sender" | "recipient";
export type ShipmentActorType = "admin" | "system";

export interface AdminShipmentHistoryEntry {
  fromStatus: ShipmentStatus | null;
  toStatus: ShipmentStatus;
  /** The raw carrier code that caused the change; null for an admin action without a carrier answer. */
  carrierStatusCode: string | null;
  actorType: ShipmentActorType;
  actorAdminId: string | null;
  at: string;
}

/** A create or cancel in flight or uncertain at the carrier (ADR 0063 §6); `claimedAt` is when it was claimed. */
export interface AdminShipmentOperation {
  kind: "create" | "cancel";
  claimedAt: string;
}

/**
 * A carrier waybill of an order (ADR 0029 decision 10). No recipient name or phone, no carrier text. `unknown`: the
 * carrier's answer to the creation was lost; never create again, call `reconcileShipment`.
 */
export interface AdminShipment {
  id: string;
  origin: "api" | "manual";
  status: ShipmentStatus;
  providerCode: string;
  providerService: string | null;
  trackingNumber: string | null;
  carrierStatusCode: string | null;
  carrierStatusAt: string | null;
  clientReference: string;
  declaredValue: Money | null;
  /** Informational, never charged. */
  carrierCost: Money | null;
  /** Cash on delivery (ADR 0063 §6): the amount the carrier is asked to collect; null without COD. */
  cod: Money | null;
  /** The COD amount the carrier confirmed when it accepted the waybill (ADR 0063 §8); null until then. */
  codConfirmed: Money | null;
  /** The open carrier operation claim of a COD shipment (ADR 0063 §6); null when none. */
  operation: AdminShipmentOperation | null;
  payer: ShipmentPayer;
  weightGrams: number | null;
  lengthMm: number | null;
  widthMm: number | null;
  heightMm: number | null;
  seats: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  cancelledAt: string | null;
  deliveredAt: string | null;
  nextTrackAt: string | null;
  history: AdminShipmentHistoryEntry[];
}

export interface AdminShipmentList {
  items: AdminShipment[];
}

/** One parcel per waybill. The recipient is read from the order, never sent. */
export interface CreateAdminShipmentBody {
  weightGrams: number;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  /** Cargo description for the carrier; trimmed, 1 to 200 characters. */
  description: string;
  /** In the order currency; missing means the order subtotal. */
  declaredValue?: Money;
  /** Missing: `recipient` for a method paid on delivery, else `sender`. */
  payer?: ShipmentPayer;
}

/** Record the number and amount entered in the carrier cabinet for a manual COD order. */
export interface RecordManualAdminShipmentBody {
  trackingNumber: string;
  codAmount: Money;
}

/** COD only (ADR 0063 §6): why the operator is sure the waybill does not exist; trimmed, 1 to 500 characters. */
export interface ConfirmAdminShipmentAbsentBody {
  reason: string;
}

/** The answer of a create: `shipment.status` is `created`, `failed` (see `failure`) or `unknown` (reconcile it). */
export interface AdminShipmentCreateResult {
  shipment: AdminShipment;
  failure: { reason: AdminShippingProviderFailureReason; providerCodes: string[] } | null;
}

export interface CancelAdminOrderBody {
  reason: string;
}

export interface MarkAdminOrderPaidBody {
  reference: string;
  /** Must equal the order total; the API refuses any other amount. */
  amount: Money;
}
