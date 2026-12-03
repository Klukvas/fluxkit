import { classified, many, none } from "./builders.js";
import type { Inventory } from "./types.js";

/** Customer accounts, their sessions, carts, auth tokens, the mail outbox and the event outbox (plan rows D1 to D5, D16, D17). */
export const customerTables: Inventory = {
  customer: {
    id: classified("pseudonymous", "D1", "included", "delete_row"),
    ...many(
      classified(
        "personal",
        "D1",
        "included",
        "delete_row",
        "Email is required; names and phone are optional and stored as NULL when not given.",
      ),
      "email",
      "first_name",
      "last_name",
      "phone",
    ),
    password_hash: classified(
      "secret_hash",
      "D2",
      "excluded",
      "delete_row",
      "A hash is never exported.",
    ),
    ...many(
      classified("pseudonymous", "D2", "included", "delete_row"),
      "is_active",
      "email_verified_at",
      "email_confirmed_in_session_at",
      "last_login_at",
      "password_changed_at",
      "created_at",
      "updated_at",
    ),
    ...many(
      classified(
        "pseudonymous",
        "D2",
        "excluded",
        "delete_row",
        "Operational login-protection state, not data the person supplied.",
      ),
      "failed_login_count",
      "locked_until",
    ),
  },

  customer_address: {
    address: classified(
      "personal",
      "D27",
      "included",
      "cascade",
      "A saved delivery place, without recipient details.",
    ),
    pickup_point: classified(
      "personal",
      "D27",
      "included",
      "cascade",
      "A habitual branch can locate a person. Carrier refs are not exported.",
    ),
    ...many(
      classified(
        "pseudonymous",
        "D27",
        "excluded",
        "cascade",
        "Internal identifiers and the deduplication digest are never exported.",
      ),
      "id",
      "customer_id",
      "dedup_key",
    ),
    ...many(
      classified("pseudonymous", "D27", "included", "cascade"),
      "kind",
      "provider_code",
      "is_default",
      "last_used_at",
      "created_at",
      "updated_at",
    ),
  },

  customer_session: {
    ...none("D3", "id"),
    customer_id: classified(
      "pseudonymous",
      "D3",
      "excluded",
      "cascade",
      "Internal id; the export is already scoped to the subject.",
    ),
    token_hash: classified("secret_hash", "D3", "excluded", "cascade", "A hash is never exported."),
    ...many(classified("pseudonymous", "D3", "included", "cascade"), "created_at", "last_seen_at"),
    expires_at: classified(
      "pseudonymous",
      "D3",
      "excluded",
      "cascade",
      "Derived from the created time and the configured limits.",
    ),
  },

  customer_auth_token: {
    ...none("D4", "id", "purpose", "created_at", "expires_at", "used_at"),
    customer_id: classified(
      "pseudonymous",
      "D4",
      "excluded",
      "cascade",
      "Operational record; the account email is exported from the customer row.",
    ),
    token_hash: classified("secret_hash", "D4", "excluded", "cascade", "A hash is never exported."),
    email: classified(
      "personal",
      "D4",
      "excluded",
      "cascade",
      "Operational record that repeats the account email; purged by job 10.",
    ),
  },

  cart: {
    ...none("D5", "id", "created_at", "updated_at", "expires_at"),
    token_hash: classified("secret_hash", "D5", "excluded", "cascade", "A hash is never exported."),
    customer_id: classified(
      "pseudonymous",
      "D5",
      "excluded",
      "cascade",
      "Internal id; the export is already scoped to the subject.",
    ),
    discount_selection: classified(
      "pseudonymous",
      "D5",
      "included",
      "cascade",
      "The code selected in the cart ({v, source, code}); cleared with the cart, its expiry or the account.",
    ),
  },

  cart_item: {
    ...none("D5", "id", "cart_id", "created_at", "updated_at"),
    variant_id: classified(
      "pseudonymous",
      "D5",
      "excluded",
      "cascade",
      "Internal id; the export shows the SKU and title of the line.",
    ),
    ...many(
      classified("pseudonymous", "D5", "included", "cascade"),
      "quantity",
      "seen_unit_amount",
      "seen_currency",
    ),
  },

  email_message: {
    ...none(
      "D16",
      "id",
      "template_version",
      "attempts",
      "next_attempt_at",
      "lease_until",
      "deadline_at",
      "provider_code",
      "route_provider_code",
      "assigned_provider_code",
      "pinned_provider_code",
      "pinned_at",
      "integration_credential_version_id",
      "last_error_code",
      "resend_of",
      "updated_at",
    ),
    to_address: classified(
      "personal",
      "D16",
      "excluded",
      "delete_row",
      "The account email is exported once; the mail export lists template key, status and times only.",
    ),
    variables: classified(
      "personal",
      "D16",
      "excluded",
      "delete_row",
      "Order lines, totals and a tracking number for rendering; integration.security_alert uses action/kind/provider/generation/time metadata only. No rendered body is stored.",
    ),
    ...many(
      classified("pseudonymous", "D16", "included", "delete_row"),
      "template_key",
      "locale",
      "recipient_kind",
      "status",
      "created_at",
      "sent_at",
    ),
    ...many(
      classified(
        "pseudonymous",
        "D16",
        "excluded",
        "delete_row",
        "Internal id or provider reference only the shop can use.",
      ),
      "customer_id",
      "order_id",
      "dedupe_key",
      "provider_message_id",
    ),
    ...many(
      classified(
        "staff",
        "D20",
        "excluded",
        "set_null",
        "Admin actor id; admin ids are not exported.",
      ),
      "admin_user_id",
      "created_by_admin_id",
    ),
  },

  email_suppression: {
    id: classified(
      "pseudonymous",
      "D16",
      "excluded",
      "delete_row",
      "Internal entry ID; removed only in verified address scope or by an authorized admin.",
    ),
    to_address: classified(
      "personal",
      "D16",
      "excluded",
      "delete_row",
      "Normalized global block address; export does not repeat the subject address. Retained until authorized removal or verified-address erasure.",
    ),
    ...many(
      classified(
        "pseudonymous",
        "D16",
        "included",
        "delete_row",
        "Subject-linked safety metadata; retained until authorized removal or verified-address erasure.",
      ),
      "reason",
      "source_provider",
      "first_seen_at",
      "last_seen_at",
    ),
  },

  email_webhook_receipt: {
    ...many(
      classified(
        "pseudonymous",
        "D16",
        "excluded",
        "delete_row",
        "Internal retry receipt; expires eight days after receipt or on verified-address erasure. Never exported.",
      ),
      "provider_code",
      "event_key",
      "event_at",
      "received_at",
    ),
    to_address: classified(
      "personal",
      "D16",
      "excluded",
      "delete_row",
      "Normalized address for scoped erasure; job 10 deletes receipts after eight days. No repeated address in export.",
    ),
  },

  domain_event: {
    ...none("D17", "id", "type", "created_at", "dispatched_at", "attempts", "last_error_code"),
    ...many(
      classified(
        "pseudonymous",
        "D17",
        "excluded",
        "keep",
        "Ids only, by rule (docs/contracts/events.md); deleted by job 4 seven days after dispatch.",
      ),
      "aggregate_id",
      "payload",
    ),
  },
};
