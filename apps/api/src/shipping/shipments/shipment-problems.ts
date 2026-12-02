import { type ProviderFailureReason } from "@fluxkit/core";
import {
  ProblemException,
  ruleViolation,
  shippingProviderUnavailable,
} from "../../common/problem.js";
import type { ProviderCallOutcome } from "./provider-call.js";

/** `Retry-After` of a `503 shipping_provider_unavailable` from a shipment route. */
export const SHIPMENT_RETRY_AFTER_SECONDS = 30;

/*
 * The problems the shipment routes answer (docs/api/shipping.md, Shipments), shared by the generic flow
 * (`ShipmentsService`) and the cash-on-delivery flow (`CodShipmentsService`, ADR 0063 §6).
 */

export function orderNotPaid(): ProblemException {
  return ruleViolation("Only a paid order can be shipped.", "order_not_paid");
}

export function activeShipmentExists(): ProblemException {
  return ruleViolation(
    "The order already has a shipment that is not cancelled or failed (an unknown one may exist at the carrier: reconcile it).",
    "shipment_exists",
  );
}

/** A "not found" too soon after the create (review M-2): nothing changes; ask again after `Retry-After`. */
export function reconcileTooEarly(remainingMs: number): ProblemException {
  return new ProblemException({
    code: "rule_violation",
    detail:
      "The carrier does not list this waybill yet, which is normal right after a lost answer. Nothing changed; check again in a few minutes.",
    extensions: { rule: "reconcile_too_early" },
    headers: { "Retry-After": String(Math.max(1, Math.ceil(remainingMs / 1000))) },
  });
}

export function trackingNumberConflict(): ProblemException {
  return new ProblemException({
    code: "conflict",
    detail: "This carrier already has a shipment with that tracking number.",
  });
}

export function invalidShipmentTransition(): ProblemException {
  return ruleViolation("The shipment can not do this in its current status.", "invalid_transition");
}

export function shipmentProviderUnavailable(
  reason: ProviderFailureReason = "unavailable",
  providerCodes: readonly string[] = [],
): ProblemException {
  const base = shippingProviderUnavailable(SHIPMENT_RETRY_AFTER_SECONDS);
  return new ProblemException({
    code: base.code,
    detail:
      "The carrier cannot be reached right now or answered something unusable. Nothing changed; try again later.",
    headers: base.headers,
    members: { reason, providerCodes: [...providerCodes] },
  });
}

const REFUSAL_RULES: Readonly<Record<Exclude<ProviderFailureReason, "unavailable">, string>> = {
  rejected: "carrier_rejected",
  invalid_credentials: "carrier_invalid_credentials",
  not_supported: "carrier_not_supported",
};

/** A carrier failure of an admin action: nothing changed. `unavailable` (and no answer) is a 503, a refusal a 409. */
export function providerProblem(
  outcome: Exclude<ProviderCallOutcome<unknown>, { kind: "ok" }>,
): ProblemException {
  if (outcome.kind !== "failed" || outcome.reason === "unavailable") {
    return shipmentProviderUnavailable(
      "unavailable",
      outcome.kind === "failed" ? outcome.providerCodes : [],
    );
  }
  return new ProblemException({
    code: "rule_violation",
    detail: "The carrier refused the request. Nothing changed.",
    extensions: { rule: REFUSAL_RULES[outcome.reason] },
    members: { reason: outcome.reason, providerCodes: [...outcome.providerCodes] },
  });
}

// Cash on delivery (ADR 0063 §5, §6, §8). Every refusal is a 409 `rule_violation` decided before any carrier call.

export const COD_RULES = Object.freeze({
  carrier_no_cod:
    "The carrier of this order does not collect cash on delivery in the order currency.",
  cod_manual_waybill:
    "Create this cash-on-delivery waybill in the carrier cabinet with collection enabled, then record its number here.",
  not_cod_manual: "Only an order with manual cash on delivery can use a manually recorded waybill.",
  cod_amount_mismatch: "The amount entered at the carrier must equal the order total and currency.",
  cod_profile_unavailable:
    "The payout profile pinned to this order is unavailable. Nothing changed.",
  cod_dispatched: "The cash-on-delivery order was dispatched; only its closure applies now.",
  cod_order_not_open: "A cash-on-delivery order ships only while it awaits dispatch.",
  cod_dispatch_deadline_passed: "The dispatch deadline of this cash-on-delivery order has passed.",
  reservation_not_active: "The order's stock is no longer held (swept or released).",
  awaiting_stock: "A line of the order is not on hand.",
  zero_total: "A cash-on-delivery waybill needs an amount to collect.",
  operation_in_progress:
    "A carrier operation of this shipment is open or its result is unknown; settle it first (refresh, reconcile or confirm absence).",
  waybill_not_found:
    "The carrier does not list this waybill, which is not proof that none exists. Nothing changed; check again later or confirm the absence with a reason.",
  no_open_operation: "This shipment has no open carrier operation to confirm absent.",
  claim_too_recent:
    "The carrier operation was claimed too recently; its answer may still arrive. Nothing changed; confirm the absence once the claim is listed as overdue.",
  not_cod_shipment: "Only a cash-on-delivery shipment has carrier operation claims.",
} as const);

export type CodRule = keyof typeof COD_RULES;

export function codRefusal(rule: CodRule): ProblemException {
  return ruleViolation(COD_RULES[rule], rule);
}

/** Confirm-absent on a claim whose own answer may still arrive (step 3 review): ask again after `Retry-After`. */
export function codClaimTooRecent(remainingMs: number): ProblemException {
  return new ProblemException({
    code: "rule_violation",
    detail: COD_RULES.claim_too_recent,
    extensions: { rule: "claim_too_recent" },
    headers: { "Retry-After": String(Math.max(1, Math.ceil(remainingMs / 1000))) },
  });
}

/** An uncertain answer of a COD carrier write: the claim stays open; nothing is repeated without proof. */
export function codOutcomeUnknown(): ProblemException {
  const base = shippingProviderUnavailable(SHIPMENT_RETRY_AFTER_SECONDS);
  return new ProblemException({
    code: base.code,
    detail:
      "The carrier did not answer; whether it took the request is unknown. The operation stays open: refresh the shipment, or confirm the absence with a reason.",
    headers: base.headers,
    members: { reason: "unavailable", providerCodes: [] },
  });
}
