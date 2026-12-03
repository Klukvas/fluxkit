# Data inventory

<!-- Generated from apps/api/src/privacy/inventory by data-inventory-doc.spec.ts. Do not edit by hand: run the command below. -->

Every database column of the core schema with its class, purpose, retention and what an export and an erasure do with it. The source is code: `apps/api/src/privacy/inventory/` (the registry) and, for purpose and retention, the plan rows named in the Row column (`docs/plans/2026-10-29-privacy.md`, "Data inventory"). A spec fails when this file and the registry disagree.

Regenerate after changing the registry: `UPDATE_PRIVACY_DOC=1 pnpm --filter @fluxkit/api exec vitest run src/privacy/inventory/data-inventory-doc.spec.ts`.

Classes: personal (P) identifies a person directly; pseudonymous (Q) identifies through another table or a third party; staff (S) is staff personal data; secret hash (H) is not personal by itself but linkable; encrypted secret (E) is a reversible envelope of a shop credential, never shopper data; free text (F) is admin text that MAY contain personal data; none holds no personal data. Export: `included`, `excluded` (with a reason), `not_applicable`. Erasure: `delete_row`, `cascade`, `anonymise`, `set_null`, `clear`, `keep`, `out_of_scope`, `not_applicable`.

Purposes and legal bases are proposals taken from the plan. TODO(fluxkit): legal review of the purposes, bases and retention periods (plan tasks O3, O5).

## Tables and columns

| Table | Columns | Class | Row | Export | Erasure | Reason |
|---|---|---|---|---|---|---|
| `admin_audit_event` | `id`, `created_at`, `action`, `target_kind`, `target_id`, `detail` | pseudonymous (Q) | D25 | excluded | keep | The shop's accountability record of an admin action; it never holds contact data, so it survives the subject's erasure. Deleted by job 12 after one year (ADR 0033 decision 9). |
| `admin_audit_event` | `admin_user_id` | staff (S) | D25 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `admin_session` | `id` | none | D19 | not_applicable | not_applicable |  |
| `admin_session` | `user_id` | staff (S) | D19 | excluded | cascade | Staff data; sessions end with the user. |
| `admin_session` | `token_hash` | secret hash (H) | D19 | excluded | cascade | A hash is never exported. |
| `admin_session` | `created_at`, `last_seen_at`, `expires_at` | staff (S) | D19 | excluded | cascade | Staff data; deleted by the session cleanup. |
| `admin_user` | `id`, `email`, `role`, `is_active`, `created_at`, `updated_at`, `failed_login_count`, `locked_until`, `last_login_at`, `password_changed_at` | staff (S) | D18 | excluded | out_of_scope | Staff data: admin users are deactivated, never deleted (ADR 0009); staff requests are handled by the employer (plan D18). |
| `admin_user` | `password_hash` | secret hash (H) | D18 | excluded | out_of_scope | A hash is never exported. Staff data: admin users are deactivated, never deleted (ADR 0009); staff requests are handled by the employer (plan D18). |
| `attribute` | all 16 columns | none | D24 | not_applicable | not_applicable | |
| `attribute_option` | all 7 columns | none | D24 | not_applicable | not_applicable | |
| `banner` | all 14 columns | none | D24 | not_applicable | not_applicable | |
| `banner_image` | all 3 columns | none | D24 | not_applicable | not_applicable | |
| `brand` | all 7 columns | none | D24 | not_applicable | not_applicable | |
| `cart` | `id`, `created_at`, `updated_at`, `expires_at` | none | D5 | not_applicable | not_applicable |  |
| `cart` | `token_hash` | secret hash (H) | D5 | excluded | cascade | A hash is never exported. |
| `cart` | `customer_id` | pseudonymous (Q) | D5 | excluded | cascade | Internal id; the export is already scoped to the subject. |
| `cart` | `discount_selection` | pseudonymous (Q) | D5 | included | cascade | The code selected in the cart ({v, source, code}); cleared with the cart, its expiry or the account. |
| `cart_item` | `id`, `cart_id`, `created_at`, `updated_at` | none | D5 | not_applicable | not_applicable |  |
| `cart_item` | `variant_id` | pseudonymous (Q) | D5 | excluded | cascade | Internal id; the export shows the SKU and title of the line. |
| `cart_item` | `quantity`, `seen_unit_amount`, `seen_currency` | pseudonymous (Q) | D5 | included | cascade |  |
| `category` | all 9 columns | none | D24 | not_applicable | not_applicable | |
| `cod_attention` | `id`, `order_id`, `shipment_id` | pseudonymous (Q) | D14 | excluded | keep | Internal id or provider reference only the shop can use. |
| `cod_attention` | `code`, `amount`, `currency`, `created_at`, `resolved_at` | pseudonymous (Q) | D14 | excluded | keep | Internal cash-on-delivery work item for staff (ADR 0063 §10); shown in the admin only, never exported. |
| `cod_attention` | `payout_reference` | free text (F) | D14 | excluded | keep | The payout reference of a payout that could not settle the order; staff work item, cleared from view by resolution and never shown to the customer, so not exported. TODO(fluxkit): legal review of keeping it (ADR 0063, Refinements). |
| `cod_attention` | `resolution_note` | free text (F) | D15 | excluded | keep | Admin free text that may name staff; admins are told not to type personal data. Staff work item, not exported. TODO(fluxkit): legal review of keeping it (ADR 0063, Refinements). |
| `cod_attention` | `resolved_by` | staff (S) | D20 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `cod_bank_profile_version` | `id`, `provider_code`, `version`, `currency`, `created_at` | none | D22 | not_applicable | not_applicable |  |
| `cod_bank_profile_version` | `contract_number`, `merchant_tax_id`, `iban` | personal (P) | D22 | excluded | out_of_scope | The merchant agreement and account identify the shop and can identify a sole proprietor. Customer subject actions concern the shopper. |
| `cod_bank_profile_version` | `created_by` | staff (S) | D22 | excluded | set_null | The creator is a staff account and its foreign key clears on staff deletion. |
| `cod_payout` | `id`, `order_id`, `shipment_id` | pseudonymous (Q) | D14 | excluded | keep | Internal id or provider reference only the shop can use. |
| `cod_payout` | `carrier`, `waybill`, `gross_amount`, `net_amount`, `currency`, `created_at` | pseudonymous (Q) | D14 | included | keep | Accounting and delivery record (ADR 0017): never deleted, contains no contact data. |
| `cod_payout` | `payout_reference` | free text (F) | D14 | included | keep | The carrier's payout reference, part of the settlement line (D14, not D10): exported in orders[].codPayout and kept for accounting; its copy in sales_order.payment_reference is classed with that column. |
| `cod_payout` | `created_by` | staff (S) | D20 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `customer` | `id` | pseudonymous (Q) | D1 | included | delete_row |  |
| `customer` | `email`, `first_name`, `last_name`, `phone` | personal (P) | D1 | included | delete_row | Email is required; names and phone are optional and stored as NULL when not given. |
| `customer` | `password_hash` | secret hash (H) | D2 | excluded | delete_row | A hash is never exported. |
| `customer` | `is_active`, `email_verified_at`, `email_confirmed_in_session_at`, `last_login_at`, `password_changed_at`, `created_at`, `updated_at` | pseudonymous (Q) | D2 | included | delete_row |  |
| `customer` | `failed_login_count`, `locked_until` | pseudonymous (Q) | D2 | excluded | delete_row | Operational login-protection state, not data the person supplied. |
| `customer_address` | `address` | personal (P) | D27 | included | cascade | A saved delivery place, without recipient details. |
| `customer_address` | `pickup_point` | personal (P) | D27 | included | cascade | A habitual branch can locate a person. Carrier refs are not exported. |
| `customer_address` | `id`, `customer_id`, `dedup_key` | pseudonymous (Q) | D27 | excluded | cascade | Internal identifiers and the deduplication digest are never exported. |
| `customer_address` | `kind`, `provider_code`, `is_default`, `last_used_at`, `created_at`, `updated_at` | pseudonymous (Q) | D27 | included | cascade |  |
| `customer_auth_token` | `id`, `purpose`, `created_at`, `expires_at`, `used_at` | none | D4 | not_applicable | not_applicable |  |
| `customer_auth_token` | `customer_id` | pseudonymous (Q) | D4 | excluded | cascade | Operational record; the account email is exported from the customer row. |
| `customer_auth_token` | `token_hash` | secret hash (H) | D4 | excluded | cascade | A hash is never exported. |
| `customer_auth_token` | `email` | personal (P) | D4 | excluded | cascade | Operational record that repeats the account email; purged by job 10. |
| `customer_session` | `id` | none | D3 | not_applicable | not_applicable |  |
| `customer_session` | `customer_id` | pseudonymous (Q) | D3 | excluded | cascade | Internal id; the export is already scoped to the subject. |
| `customer_session` | `token_hash` | secret hash (H) | D3 | excluded | cascade | A hash is never exported. |
| `customer_session` | `created_at`, `last_seen_at` | pseudonymous (Q) | D3 | included | cascade |  |
| `customer_session` | `expires_at` | pseudonymous (Q) | D3 | excluded | cascade | Derived from the created time and the configured limits. |
| `domain_event` | `id`, `type`, `created_at`, `dispatched_at`, `attempts`, `last_error_code` | none | D17 | not_applicable | not_applicable |  |
| `domain_event` | `aggregate_id`, `payload` | pseudonymous (Q) | D17 | excluded | keep | Ids only, by rule (docs/contracts/events.md); deleted by job 4 seven days after dispatch. |
| `email_message` | `id`, `template_version`, `attempts`, `next_attempt_at`, `lease_until`, `deadline_at`, `provider_code`, `route_provider_code`, `assigned_provider_code`, `pinned_provider_code`, `pinned_at`, `integration_credential_version_id`, `last_error_code`, `resend_of`, `updated_at` | none | D16 | not_applicable | not_applicable |  |
| `email_message` | `to_address` | personal (P) | D16 | excluded | delete_row | The account email is exported once; the mail export lists template key, status and times only. |
| `email_message` | `variables` | personal (P) | D16 | excluded | delete_row | Order lines, totals and a tracking number for rendering; integration.security_alert uses action/kind/provider/generation/time metadata only. No rendered body is stored. |
| `email_message` | `template_key`, `locale`, `recipient_kind`, `status`, `created_at`, `sent_at` | pseudonymous (Q) | D16 | included | delete_row |  |
| `email_message` | `customer_id`, `order_id`, `dedupe_key`, `provider_message_id` | pseudonymous (Q) | D16 | excluded | delete_row | Internal id or provider reference only the shop can use. |
| `email_message` | `admin_user_id`, `created_by_admin_id` | staff (S) | D20 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `email_provider_state` | all 6 columns | none | D16 | not_applicable | not_applicable | |
| `email_route_setting` | all 3 columns | none | D16 | not_applicable | not_applicable | |
| `email_suppression` | `id` | pseudonymous (Q) | D16 | excluded | delete_row | Internal entry ID; removed only in verified address scope or by an authorized admin. |
| `email_suppression` | `to_address` | personal (P) | D16 | excluded | delete_row | Normalized global block address; export does not repeat the subject address. Retained until authorized removal or verified-address erasure. |
| `email_suppression` | `reason`, `source_provider`, `first_seen_at`, `last_seen_at` | pseudonymous (Q) | D16 | included | delete_row | Subject-linked safety metadata; retained until authorized removal or verified-address erasure. |
| `email_webhook_receipt` | `provider_code`, `event_key`, `event_at`, `received_at` | pseudonymous (Q) | D16 | excluded | delete_row | Internal retry receipt; expires eight days after receipt or on verified-address erasure. Never exported. |
| `email_webhook_receipt` | `to_address` | personal (P) | D16 | excluded | delete_row | Normalized address for scoped erasure; job 10 deletes receipts after eight days. No repeated address in export. |
| `health_check` | all 2 columns | none | D24 | not_applicable | not_applicable | |
| `integration` | `id`, `kind`, `provider_code`, `enabled`, `active_outbound_version_id`, `created_at`, `updated_at` | none | D26 | not_applicable | not_applicable |  |
| `integration` | `updated_by` | staff (S) | D26 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `integration_credential_version` | `id`, `integration_id`, `generation`, `purpose`, `environment`, `state`, `created_at`, `retired_at`, `revoked_at` | none | D26 | not_applicable | not_applicable |  |
| `integration_credential_version` | `created_by` | staff (S) | D26 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `integration_merchant_baseline` | `id`, `integration_id`, `kind`, `provider_code`, `environment`, `enrollment_source`, `created_at` | none | D26 | not_applicable | not_applicable |  |
| `integration_merchant_baseline` | `created_by` | staff (S) | D26 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `integration_merchant_baseline` | `key_id`, `nonce`, `ciphertext`, `tag` | encrypted secret (E) | D26 | excluded | out_of_scope | Permanent encrypted merchant identity of the shop; never exported or erased by shopper requests, and retained across provider lifecycle changes. |
| `integration_revision` | all 3 columns | none | D26 | not_applicable | not_applicable | |
| `integration_secret` | `id`, `version_id`, `field`, `created_at` | none | D26 | not_applicable | not_applicable |  |
| `integration_secret` | `key_id`, `nonce`, `ciphertext`, `tag` | encrypted secret (E) | D26 | excluded | out_of_scope | An encrypted credential of the shop's own provider account (ADR 0058): no shopper's data, never exported or returned by any API, removed when an unused candidate is retired by the owner or the bounded 90-day cleanup. Master-key rewrap changes only the encryption envelope. |
| `inventory_level` | all 6 columns | none | D24 | not_applicable | not_applicable | |
| `location` | all 6 columns | none | D24 | not_applicable | not_applicable | |
| `media` | all 9 columns | none | D24 | not_applicable | not_applicable | |
| `media_upload` | `id`, `storage_key`, `content_type`, `byte_size`, `width`, `height`, `sha256`, `created_at`, `first_attached_at` | none | D23 | not_applicable | not_applicable |  |
| `media_upload` | `created_by` | staff (S) | D20 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `option` | all 5 columns | none | D24 | not_applicable | not_applicable | |
| `option_value` | all 7 columns | none | D24 | not_applicable | not_applicable | |
| `order_adjustment` | `id`, `order_id` | pseudonymous (Q) | D11 | excluded | keep | Internal id; the export identifies an order by its number. |
| `order_adjustment` | `kind`, `code`, `label`, `amount`, `included_in_price`, `source`, `created_at` | pseudonymous (Q) | D11 | included | keep | Accounting record (ADR 0017): orders are anonymised, never deleted. |
| `order_discount` | `id`, `order_id`, `adjustment_id` | pseudonymous (Q) | D11 | excluded | keep | Internal id; the export identifies an order by its number. |
| `order_discount` | `source_id` | pseudonymous (Q) | D11 | excluded | keep | Id of the discount definition in the feature that owned it; meaningless without the feature, the code is exported. |
| `order_discount` | `source`, `revision`, `code`, `type`, `currency`, `basis_points`, `configured_amount`, `merchandise_amount`, `shipping_amount`, `created_at` | pseudonymous (Q) | D11 | included | keep | Accounting record (ADR 0017): orders are anonymised, never deleted. |
| `order_item` | `id`, `order_id`, `product_id`, `variant_id` | pseudonymous (Q) | D11 | excluded | keep | Internal id; the export identifies an order by its number. |
| `order_item` | `position`, `sku`, `product_title`, `variant_title`, `option_values`, `image_url`, `unit_amount`, `compare_at_amount`, `quantity`, `line_total`, `discount_amount`, `currency`, `requires_shipping`, `created_at` | pseudonymous (Q) | D11 | included | keep | Accounting record (ADR 0017): orders are anonymised, never deleted. |
| `order_item_reservation` | all 2 columns | none | D24 | not_applicable | not_applicable | |
| `order_shipping` | `order_id`, `method_id` | pseudonymous (Q) | D11 | excluded | keep | Internal id; the export identifies an order by its number. |
| `order_shipping` | `method_code`, `kind`, `provider_code`, `provider_service`, `title`, `amount`, `discount_amount`, `currency`, `payer`, `estimated_carrier_amount`, `created_at` | pseudonymous (Q) | D11 | included | keep | Accounting record (ADR 0017): orders are anonymised, never deleted. |
| `order_shipping` | `destination` | pseudonymous (Q) | D11 | included | keep | Public pickup point data of the carrier, no contact data; a point near home is quasi-identifying but public. |
| `order_status_change` | `id`, `order_id` | pseudonymous (Q) | D11 | excluded | keep | Internal id; the export identifies an order by its number. |
| `order_status_change` | `from_status`, `to_status`, `actor_type`, `created_at` | pseudonymous (Q) | D11 | included | keep | Accounting record (ADR 0017): orders are anonymised, never deleted. |
| `order_status_change` | `actor_admin_id` | staff (S) | D20 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `order_status_change` | `reason` | free text (F) | D12 | included | keep | Append-only journal (ADR 0019); admins are told not to type personal data in reasons. TODO(fluxkit): privacy plan step 3 checks which writers fill it. |
| `payment` | `check_attempts`, `next_check_at`, `needs_attention`, `attention_code` | none | D14 | not_applicable | not_applicable |  |
| `payment` | `id`, `order_id`, `provider_payment_id`, `idempotency_key`, `integration_credential_version_id` | pseudonymous (Q) | D14 | excluded | keep | Internal id or provider reference only the shop can use. |
| `payment` | `redirect_url` | pseudonymous (Q) | D14 | excluded | keep | The provider's hosted payment page address, kept only while the attempt is live; a capability link, never exported. |
| `payment` | `provider_code`, `amount`, `currency`, `status`, `provider_status`, `provider_modified_at`, `final_amount`, `refunded_amount`, `expires_at`, `order_outcome`, `failure_code`, `card_system`, `card_last4`, `created_at`, `updated_at` | pseudonymous (Q) | D14 | included | keep | Accounting and delivery record (ADR 0017): never deleted, contains no contact data. |
| `payment` | `created_by` | staff (S) | D20 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `payment_event` | `id`, `payment_id`, `dedupe_key` | pseudonymous (Q) | D14 | excluded | keep | Internal id or provider reference only the shop can use. |
| `payment_event` | `source`, `provider_status`, `provider_modified_at`, `amount`, `final_amount`, `currency`, `failure_code`, `applied`, `from_status`, `to_status`, `created_at` | pseudonymous (Q) | D14 | included | keep | Accounting and delivery record (ADR 0017): never deleted, contains no contact data. |
| `payment_event` | `actor_admin_id` | staff (S) | D20 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `payment_refund` | `id`, `payment_id`, `idempotency_key` | pseudonymous (Q) | D14 | excluded | keep | Internal id or provider reference only the shop can use. |
| `payment_refund` | `amount`, `currency`, `payment_amount`, `status`, `reason`, `provider_modified_at`, `failure_code`, `created_at`, `updated_at`, `resolution_outcome`, `resolved_at` | pseudonymous (Q) | D14 | included | keep | Accounting and delivery record (ADR 0017): never deleted, contains no contact data. |
| `payment_refund` | `note` | free text (F) | D15 | excluded | keep | Admin free text that may name staff (the amounts and statuses are exported); admins are told not to type personal data. |
| `payment_refund` | `actor_admin_id`, `resolution_actor_admin_id` | staff (S) | D20 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `payment_refund` | `resolution_evidence_reference` | pseudonymous (Q) | D14 | excluded | keep | Restricted operational evidence: an opaque case or document id in the operator system (pattern-checked, never a URL, account or card number); shown only to payments.refund readers, never exported, logged or sent in events. |
| `price` | all 7 columns | none | D24 | not_applicable | not_applicable | |
| `privacy_request` | `id`, `kind`, `subject_kind`, `channel`, `status`, `received_at`, `due_at`, `completed_at`, `result` | pseudonymous (Q) | D25 | included | keep | Proof that a request was answered and the data to re-apply an erasure after a backup restore; never contact data. Deleted by job 12 after the retention period (ADR 0033 decision 8). |
| `privacy_request` | `subject_customer_id` | pseudonymous (Q) | D25 | excluded | keep | Internal id of a possibly deleted customer, kept to re-apply the erasure after a backup restore. Proof that a request was answered and the data to re-apply an erasure after a backup restore; never contact data. Deleted by job 12 after the retention period (ADR 0033 decision 8). |
| `privacy_request` | `subject_email_hash` | secret hash (H) | D25 | excluded | keep | HMAC of the address, never the address; a hash is never exported. Proof that a request was answered and the data to re-apply an erasure after a backup restore; never contact data. Deleted by job 12 after the retention period (ADR 0033 decision 8). |
| `privacy_request` | `note` | free text (F) | D25 | excluded | keep | Admin free text (how the identity was checked), labelled 'no personal data' in the admin UI. Proof that a request was answered and the data to re-apply an erasure after a backup restore; never contact data. Deleted by job 12 after the retention period (ADR 0033 decision 8). |
| `privacy_request` | `handled_by` | staff (S) | D25 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `product` | all 11 columns | none | D24 | not_applicable | not_applicable | |
| `product_category` | all 5 columns | none | D24 | not_applicable | not_applicable | |
| `product_option` | all 4 columns | none | D24 | not_applicable | not_applicable | |
| `product_option_value` | all 5 columns | none | D24 | not_applicable | not_applicable | |
| `product_type` | all 7 columns | none | D24 | not_applicable | not_applicable | |
| `product_type_attribute` | all 6 columns | none | D24 | not_applicable | not_applicable | |
| `product_type_option` | all 5 columns | none | D24 | not_applicable | not_applicable | |
| `reservation` | `id`, `variant_id`, `location_id`, `quantity`, `status`, `expires_at`, `expiry_held`, `created_at`, `updated_at` | none | D21 | not_applicable | not_applicable |  |
| `reservation` | `reference` | pseudonymous (Q) | D21 | excluded | keep | May hold an order number; expires with the reservation. |
| `sales_order` | `cod_collection` | none | D8 | not_applicable | not_applicable |  |
| `sales_order` | `email`, `phone`, `first_name`, `last_name` | personal (P) | D6 | included | anonymise |  |
| `sales_order` | `shipping_address`, `billing_address` | personal (P) | D7 | included | anonymise |  |
| `sales_order` | `number`, `status`, `locale`, `currency`, `payment_method`, `subtotal_amount`, `shipping_total`, `discount_total`, `tax_total`, `total_amount`, `placed_at`, `expires_at`, `paid_at`, `customer_attached_at`, `fulfilled_at`, `cancelled_at`, `expired_at`, `created_at`, `updated_at` | pseudonymous (Q) | D8 | included | keep | Accounting record (ADR 0017): orders are anonymised, never deleted. |
| `sales_order` | `id`, `cod_shipment_id`, `cod_bank_profile_version_id` | pseudonymous (Q) | D8 | excluded | keep | Internal id; the export identifies an order by its number. |
| `sales_order` | `cod_closure_disposition` | pseudonymous (Q) | D8 | excluded | keep | Internal operational data of a COD closure (`returned` or `lost`, ADR 0063 §3); admin only, the export shows the status. |
| `sales_order` | `cod_closure_evidence`, `cancellation_reason` | free text (F) | D10 | included | anonymise |  |
| `sales_order` | `customer_id` | pseudonymous (Q) | D8 | excluded | set_null | Detached by the customer delete (ADR 0019 foreign key). |
| `sales_order` | `access_token_hash`, `access_expires_at` | secret hash (H) | D9 | excluded | clear | A hash is never exported; the guest link stops working after anonymisation. |
| `sales_order` | `idempotency_key` | secret hash (H) | D9 | excluded | keep | A random client key with no personal content; a hash is never exported. |
| `sales_order` | `request_fingerprint` | secret hash (H) | D9 | excluded | anonymise | Unsalted hash of the checkout request: replaced by a hash of random bytes, because it could confirm a guess of the erased contact data. |
| `sales_order` | `contact_erased_at` | pseudonymous (Q) | D6 | included | anonymise | Set by the anonymisation itself (core ORDER_ANONYMISATION_PLAN, set_erased_at): it marks the contact as erased. |
| `sales_order` | `payment_reference` | free text (F) | D10 | included | keep | Bank or provider reference needed for accounting; the admin UI says not to type names here. |
| `search_index_state` | all 18 columns | none | D24 | not_applicable | not_applicable | |
| `search_sync_queue` | all 8 columns | none | D24 | not_applicable | not_applicable | |
| `search_synonym_group` | `id`, `locale`, `terms`, `created_at`, `updated_at` | none | D24 | not_applicable | not_applicable |  |
| `search_synonym_group` | `created_by_admin_id` | staff (S) | D24 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `shipment` | `origin`, `next_track_at`, `tracking_attempts`, `operation`, `operation_claimed_at` | none | D13 | not_applicable | not_applicable |  |
| `shipment` | `id`, `order_id`, `provider_ref`, `integration_credential_version_id`, `operation_token`, `cod_bank_profile_version_id` | pseudonymous (Q) | D13 | excluded | keep | Internal id or provider reference only the shop can use. |
| `shipment` | `provider_code`, `provider_service`, `status`, `carrier_status_code`, `carrier_status_at`, `tracking_number`, `client_reference`, `declared_value_amount`, `currency`, `carrier_cost_amount`, `payer`, `weight_grams`, `length_mm`, `width_mm`, `height_mm`, `seats`, `created_at`, `updated_at`, `cancelled_at`, `delivered_at`, `cod_amount`, `cod_currency`, `cod_confirmed_amount`, `cod_confirmed_currency` | pseudonymous (Q) | D13 | included | keep | Accounting and delivery record (ADR 0017): never deleted, contains no contact data. |
| `shipment` | `created_by` | staff (S) | D20 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `shipment_status_change` | `id`, `shipment_id` | pseudonymous (Q) | D13 | excluded | keep | Internal id or provider reference only the shop can use. |
| `shipment_status_change` | `from_status`, `to_status`, `carrier_status_code`, `actor_type`, `created_at` | pseudonymous (Q) | D13 | included | keep | Accounting and delivery record (ADR 0017): never deleted, contains no contact data. |
| `shipment_status_change` | `actor_admin_id` | staff (S) | D20 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `shipment_status_change` | `reason` | free text (F) | D13 | excluded | keep | Operator's reason in the append-only shipment journal (ADR 0063 §6, confirmed absence): journal text, unlike cancellation_reason not exported and not anonymised, because the journal is trigger-protected and is not part of the export; operators are told not to type personal data. TODO(fluxkit): legal review of keeping it (ADR 0063, Refinements). |
| `shipping_method` | all 16 columns | none | D24 | not_applicable | not_applicable | |
| `shipping_provider_setting` | `provider_code`, `updated_at` | none | D22 | not_applicable | not_applicable |  |
| `shipping_provider_setting` | `settings` | personal (P) | D22 | excluded | out_of_scope | Sender profile of the shop (name, phone, email, company); a sole proprietor is a natural person. The owner edits it; it is not data of a shopper. |
| `shipping_provider_setting` | `updated_by` | staff (S) | D20 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `stock_movement` | `id`, `variant_id`, `location_id`, `delta`, `kind`, `on_hand_after`, `created_at` | none | D21 | not_applicable | not_applicable |  |
| `stock_movement` | `reason` | free text (F) | D21 | excluded | keep | Append-only inventory journal with admin free text; not data about a shopper. |
| `stock_movement` | `reference` | pseudonymous (Q) | D21 | excluded | keep | May hold an order number; inventory journal, append-only. |
| `stock_movement` | `actor_id` | staff (S) | D20 | excluded | set_null | Admin actor id; admin ids are not exported. |
| `variant` | all 14 columns | none | D24 | not_applicable | not_applicable | |
| `variant_option_value` | all 5 columns | none | D24 | not_applicable | not_applicable | |

## Rows: purpose and retention

| Row | Purpose (basis) | Retention |
|---|---|---|
| D1 | Account (C) | Until the account is deleted; inactive accounts are not purged |
| D2 | Account security (LI) | As D1 |
| D3 | Customer sign-in (C) | Job 6 removes a session at its absolute end (default 90 days) |
| D4 | Password reset and email verification (C) | Job 10: 30 days after expiry |
| D5 | Cart (C) | Job 5: `CART_TTL_DAYS` (default 30) |
| D6 | Order, delivery, support (C); accounting (L) | Until `ORDER_CONTACT_RETENTION_DAYS` when set (job 12), else forever; erased on request |
| D7 | Delivery (C) | As D6 |
| D8 | Accounting record (L) | Forever (accounting record) |
| D9 | Guest order access, checkout replay (C) | Forever as hashes; guest access ends after `ORDER_GUEST_ACCESS_DAYS` (default 90) |
| D10 | Order handling (C, L) | As D6 |
| D11 | Accounting record (L) | Forever, immutable |
| D12 | Order journal (C, L) | Forever, append-only |
| D13 | Delivery (C) | Forever |
| D14 | Payment and refunds (C, L) | Forever |
| D15 | Payment journal (L) | Forever |
| D16 | Mail delivery and recipient safety (C, LI) | Outbox job 10: 30 days (`failed`, `unknown`: 90); suppression until authorized removal or verified-address erasure; webhook receipts eight days after receipt (job 10) |
| D17 | Event outbox (C) | Job 4: 7 days after dispatch |
| D18 | Staff access (LI) | Forever (deactivate only) |
| D19 | Staff sign-in | Removed after expiry by the expired-session cleanup |
| D20 | Accountability (LI) | Forever; set to NULL when the admin user is deleted |
| D21 | Inventory journal | Forever, append-only |
| D22 | Sending parcels and configuring COD payouts (C, LI) | Sender profile and active COD details: until the owner changes them. Replaced COD versions remain until authorized maintenance removes superseded rows. No timed purge. Versions referenced by orders or shipments are retained while either reference exists, including after settlement or anonymisation. Restricted database backups also contain these columns. |
| D23 | Catalog images | Job 7 removes abandoned uploads |
| D24 | No personal data (catalog, pricing, inventory, shipping methods, search, health) | Not applicable |
| D25 | Accountability (L, LI) | Requests 1095 days after completion, audit events 365 days; only when `ORDER_CONTACT_RETENTION_DAYS` is set (job 12) |
| D26 | Provider credentials of the shop (C, LI) | Credential envelopes until eligible candidate retirement (unused candidates strictly older than 90 days: bounded system cleanup); version tombstones and permanent encrypted merchant baselines stay. Rewrap preserves identities; dependency counts expose no shopper data (ADR 0058, ADR 0060) |
| D27 | Saved delivery addresses: address book for future orders (basis documented by the shop) | Until the customer deletes the entry or the account |
