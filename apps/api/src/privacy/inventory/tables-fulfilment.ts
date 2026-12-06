import { classified, many, none } from "./builders.js";
import type { Inventory } from "./types.js";

const ACCOUNTING =
  "Accounting and delivery record (ADR 0017): never deleted, contains no contact data.";
const INTERNAL = "Internal id or provider reference only the shop can use.";
const ACTOR = "Admin actor id; admin ids are not exported.";

const kept = classified("pseudonymous", "D13", "included", "keep", ACCOUNTING);
const keptInternal = classified("pseudonymous", "D13", "excluded", "keep", INTERNAL);
const paymentKept = classified("pseudonymous", "D14", "included", "keep", ACCOUNTING);
const paymentInternal = classified("pseudonymous", "D14", "excluded", "keep", INTERNAL);
const actorSetNull = classified("staff", "D20", "excluded", "set_null", ACTOR);
const COD_WORK =
  "Internal cash-on-delivery work item for staff (ADR 0063 §10); shown in the admin only, never exported.";
const codWork = classified("pseudonymous", "D14", "excluded", "keep", COD_WORK);

/** Shipments, payments, refunds, the stock journal and the carrier sender profile (plan rows D13 to D15, D20 to D22). */
export const fulfilmentTables: Inventory = {
  shipment: {
    // The COD operation claim (ADR 0063 §6): an operation code and its time, no personal data; the token is internal.
    ...none(
      "D13",
      "origin",
      "next_track_at",
      "tracking_attempts",
      "operation",
      "operation_claimed_at",
    ),
    ...many(
      keptInternal,
      "id",
      "order_id",
      "provider_ref",
      "integration_credential_version_id",
      "operation_token",
      "cod_bank_profile_version_id",
    ),
    ...many(
      kept,
      "provider_code",
      "provider_service",
      "status",
      "carrier_status_code",
      "carrier_status_at",
      "tracking_number",
      "client_reference",
      "declared_value_amount",
      "currency",
      "carrier_cost_amount",
      "payer",
      "weight_grams",
      "length_mm",
      "width_mm",
      "height_mm",
      "seats",
      "created_at",
      "updated_at",
      "cancelled_at",
      "delivered_at",
      "cod_amount",
      "cod_currency",
      "cod_confirmed_amount",
      "cod_confirmed_currency",
    ),
    created_by: actorSetNull,
  },

  shipment_status_change: {
    ...many(keptInternal, "id", "shipment_id"),
    ...many(kept, "from_status", "to_status", "carrier_status_code", "actor_type", "created_at"),
    actor_admin_id: actorSetNull,
    reason: classified(
      "free_text",
      "D13",
      "excluded",
      "keep",
      "Operator's reason in the append-only shipment journal (ADR 0063 §6, confirmed absence): journal text, unlike cancellation_reason not exported and not anonymised, because the journal is trigger-protected and is not part of the export; operators are told not to type personal data. TODO(fluxkit): legal review of keeping it (ADR 0063, Refinements).",
    ),
  },

  // ADR 0063 §4: the settlement line of a COD order, accounting evidence like the payment.
  cod_payout: {
    ...many(paymentInternal, "id", "order_id", "shipment_id"),
    ...many(
      paymentKept,
      "carrier",
      "waybill",
      "gross_amount",
      "net_amount",
      "currency",
      "created_at",
    ),
    payout_reference: classified(
      "free_text",
      "D14",
      "included",
      "keep",
      "The carrier's payout reference, part of the settlement line (D14, not D10): exported in orders[].codPayout and kept for accounting; its copy in sales_order.payment_reference is classed with that column.",
    ),
    created_by: actorSetNull,
  },

  // ADR 0063 §10: order-scoped COD attention items, resolved by an admin and kept for history.
  cod_attention: {
    ...many(paymentInternal, "id", "order_id", "shipment_id"),
    ...many(codWork, "code", "amount", "currency", "created_at", "resolved_at"),
    payout_reference: classified(
      "free_text",
      "D14",
      "excluded",
      "keep",
      "The payout reference of a payout that could not settle the order; staff work item, cleared from view by resolution and never shown to the customer, so not exported. TODO(fluxkit): legal review of keeping it (ADR 0063, Refinements).",
    ),
    resolution_note: classified(
      "free_text",
      "D15",
      "excluded",
      "keep",
      "Admin free text that may name staff; admins are told not to type personal data. Staff work item, not exported. TODO(fluxkit): legal review of keeping it (ADR 0063, Refinements).",
    ),
    resolved_by: actorSetNull,
  },

  shipping_provider_setting: {
    ...none("D22", "provider_code", "updated_at"),
    settings: classified(
      "personal",
      "D22",
      "excluded",
      "out_of_scope",
      "Sender profile of the shop (name, phone, email, company); a sole proprietor is a natural person. The owner edits it; it is not data of a shopper.",
    ),
    updated_by: actorSetNull,
  },

  cod_bank_profile_version: {
    ...none("D22", "id", "provider_code", "version", "currency", "created_at"),
    ...many(
      classified(
        "personal",
        "D22",
        "excluded",
        "out_of_scope",
        "The merchant agreement and account identify the shop and can identify a sole proprietor. Customer subject actions concern the shopper.",
      ),
      "contract_number",
      "merchant_tax_id",
      "iban",
    ),
    created_by: classified(
      "staff",
      "D22",
      "excluded",
      "set_null",
      "The creator is a staff account and its foreign key clears on staff deletion.",
    ),
  },

  payment: {
    ...none("D14", "check_attempts", "next_check_at", "needs_attention", "attention_code"),
    ...many(
      paymentInternal,
      "id",
      "order_id",
      "provider_payment_id",
      "idempotency_key",
      "integration_credential_version_id",
    ),
    redirect_url: classified(
      "pseudonymous",
      "D14",
      "excluded",
      "keep",
      "The provider's hosted payment page address, kept only while the attempt is live; a capability link, never exported.",
    ),
    ...many(
      paymentKept,
      "provider_code",
      "amount",
      "currency",
      "status",
      "provider_status",
      "provider_modified_at",
      "final_amount",
      "refunded_amount",
      "expires_at",
      "order_outcome",
      "failure_code",
      "card_system",
      "card_last4",
      "created_at",
      "updated_at",
    ),
    created_by: actorSetNull,
  },

  payment_event: {
    ...many(paymentInternal, "id", "payment_id", "dedupe_key"),
    ...many(
      paymentKept,
      "source",
      "provider_status",
      "provider_modified_at",
      "amount",
      "final_amount",
      "currency",
      "failure_code",
      "applied",
      "from_status",
      "to_status",
      "created_at",
    ),
    actor_admin_id: actorSetNull,
  },

  payment_refund: {
    ...many(paymentInternal, "id", "payment_id", "idempotency_key"),
    ...many(
      paymentKept,
      "amount",
      "currency",
      "payment_amount",
      "status",
      "reason",
      "provider_modified_at",
      "failure_code",
      "created_at",
      "updated_at",
    ),
    note: classified(
      "free_text",
      "D15",
      "excluded",
      "keep",
      "Admin free text that may name staff (the amounts and statuses are exported); admins are told not to type personal data.",
    ),
    actor_admin_id: actorSetNull,
    // ADR 0062 §5: an operator's evidence resolution of an uncertain full refund.
    ...many(paymentKept, "resolution_outcome", "resolved_at"),
    resolution_evidence_reference: classified(
      "pseudonymous",
      "D14",
      "excluded",
      "keep",
      "Restricted operational evidence: an opaque case or document id in the operator system (pattern-checked, never a URL, account or card number); shown only to payments.refund readers, never exported, logged or sent in events.",
    ),
    resolution_actor_admin_id: actorSetNull,
  },

  stock_movement: {
    ...none(
      "D21",
      "id",
      "variant_id",
      "location_id",
      "delta",
      "kind",
      "on_hand_after",
      "created_at",
    ),
    reason: classified(
      "free_text",
      "D21",
      "excluded",
      "keep",
      "Append-only inventory journal with admin free text; not data about a shopper.",
    ),
    reference: classified(
      "pseudonymous",
      "D21",
      "excluded",
      "keep",
      "May hold an order number; inventory journal, append-only.",
    ),
    actor_id: actorSetNull,
  },

  reservation: {
    ...none(
      "D21",
      "id",
      "variant_id",
      "location_id",
      "quantity",
      "status",
      "expires_at",
      "expiry_held",
      "created_at",
      "updated_at",
    ),
    reference: classified(
      "pseudonymous",
      "D21",
      "excluded",
      "keep",
      "May hold an order number; expires with the reservation.",
    ),
  },
};
