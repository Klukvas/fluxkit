import type { TranslationValues } from "@fluxkit/ui";
import type { Failure } from "./failure";

/**
 * Problem answers of the admin API are shown through translated messages only. The API's `detail` and `message` texts
 * are English and not contract (docs/contracts/api.md); they are never rendered. Two namespaces:
 *   `errors.code.<code>`     the problem `code` (every value of `ProblemDetailsDoc.code` in docs/api/openapi.json)
 *   `errors.reason.<code>`   a core reason: the `rule` of a `rule_violation`, or the `code` of an `errors[]` entry (the API
 *                            documents both as "the core reason code", so one message serves both)
 * Unknown codes show `errors.generic` plus the code in small print (`errors.reference`): admins need it for support.
 */

/** Every `code` of the API's problem answers. A test compares this list with `docs/api/openapi.json`. */
export const KNOWN_PROBLEM_CODES = [
  "validation_failed",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "in_use",
  "invalid_transition",
  "rule_violation",
  "too_many_requests",
  "internal_error",
  "cart_empty",
  "cart_changed",
  "checkout_refused",
  "idempotency_key_reused",
  "too_many_open_orders",
  "service_unavailable",
  "storage_unavailable",
  "uploads_disabled",
  "shipping_method_required",
  "shipping_not_applicable",
  "shipping_changed",
  "shipping_provider_unavailable",
  "payment_provider_unavailable",
  "search_unavailable",
  "discount_unavailable",
] as const;

/**
 * Reasons only the order operations answer (cash on delivery, ADR 0063: order, shipment, COD settlement and payment
 * operations, which only the orders and payments areas call). Their `errors.reason.<code>` messages live in the lazy
 * `orders` message file, not in the eager `errors` file, so they stay out of the initial JavaScript (orchestrator decision
 * 2026-12-01, entry budget of `build-output.spec.ts`). Both areas load `orders` before they render, so the messages are
 * there before any operation can fail; `messages.spec.ts` checks that only areas loading `orders` call those operations.
 */
export const ORDER_AREA_REASON_CODES = [
  "reservation_not_active",
  "cod_waybill_required",
  "cod_waybill_pending",
  "cod_amount_mismatch",
  "cod_dispatched",
  "cod_not_payable",
  "cod_payout_conflict",
  "cod_order_closed",
  "cod_evidence_required",
  "currency_mismatch",
  "already_resolved",
  // the COD shipment routes (`docs/api/shipping.md`, "Cash on delivery"): label, cancel, reconcile and confirm-absent
  "operation_in_progress",
  "no_open_operation",
  "not_cod_shipment",
  "cod_manual_waybill",
  "not_cod_manual",
  "cod_order_not_open",
  "cod_dispatch_deadline_passed",
  "waybill_not_found",
  "claim_too_recent",
  "zero_total",
] as const;

/**
 * Rules and field error codes the admin pages of `docs/api/` document (catalog, pricing, inventory, orders, customers,
 * auth, media, banners). A test scans those pages and fails on a snake-case word that is neither here nor in its list of non-codes.
 */
export const KNOWN_REASON_CODES = [
  // request schema
  "required",
  "unknown_field",
  "invalid_type",
  "invalid_format",
  "invalid_value",
  "invalid",
  "empty",
  "too_small",
  "too_big",
  "too_short",
  "too_long",
  "invalid_reference",
  // auth and customers
  "incorrect",
  "equals_email",
  "contains_nul",
  "same_as_current",
  "last_owner_cannot_be_demoted",
  "last_owner_cannot_be_deactivated",
  // the password re-entry of the owner operations and of the integrations (ADR 0058)
  "current_password_incorrect",
  "owner_step_up_required",
  "step_up_unavailable",
  // catalog
  "title_invalid",
  "slug_missing",
  "default_locale_missing",
  "attribute_invalid",
  "attribute_assigned",
  "attribute_assignment_in_use",
  "attribute_option_in_use",
  "input_type_immutable",
  "is_localized_immutable",
  "unit_in_use",
  "level_in_use",
  "option_assigned_to_product_type",
  "option_in_use_by_products",
  "option_value_in_use",
  "option_not_allowed",
  "split_option_already_set",
  "option_pair_incomplete",
  "options_frozen",
  "too_many_options",
  "duplicate_value",
  "product_type_in_use",
  "product_type_immutable",
  "product_not_draft",
  "product_was_published",
  "product_title_missing",
  "max_depth_exceeded",
  "moved_under_itself",
  "would_create_cycle",
  "last_variant",
  "default_variant",
  "default_variant_inactive",
  "no_default_variant",
  "has_stock_history",
  "has_order_lines",
  // media (`docs/api/media.md`): the upload route's own reasons, and the attach check of the media and brand saves
  "empty_file",
  "unsupported_type",
  "corrupt_image",
  "animated_not_supported",
  "dimensions_too_large",
  "too_many_pixels",
  "processing_timeout",
  "output_too_large",
  "file_too_large",
  "length_required",
  "upload_not_found",
  // pricing
  "price_missing",
  "last_shop_price",
  "unsupported_currency",
  "not_an_integer",
  "negative_amount",
  "amount_out_of_range",
  "compare_at_not_an_integer",
  "compare_at_out_of_range",
  "compare_at_not_greater",
  "duplicate_item",
  // inventory
  "delta_or_set_on_hand",
  "invalid_quantity",
  "on_hand_out_of_range",
  "negative_on_hand",
  "below_reserved",
  "no_change",
  "kind_requires_increase",
  "not_tracked",
  "insufficient_stock",
  "reserved_out_of_range",
  "variant_not_found",
  "variant_not_sellable",
  "location_not_found",
  "reservation_not_found",
  "not_active",
  "already_committed",
  "level_inconsistent",
  "would_shorten",
  // orders
  "invalid_transition",
  "awaiting_stock",
  "amount_mismatch",
  "order_not_found",
  "order_not_payable",
  "payment_reference_conflict",
  "payment_in_progress",
  "payment_method_required",
  "payment_method_unavailable",
  "idempotency_key_required",
  "invalid_idempotency_key",
  "shipping_address_required",
  "line_total_out_of_range",
  "subtotal_out_of_range",
  // cash on delivery (ADR 0063, `docs/api/orders.md`): messages in the lazy `orders` file, see ORDER_AREA_REASON_CODES
  ...ORDER_AREA_REASON_CODES,
  // shipping methods (`docs/api/shipping.md`): the COD switch; messages in the lazy `shipping` file only
  // (`areas/shipping/shipping-reasons.ts`, kept out of the entry chunk)
  "store_pickup",
  "carrier_no_cod",
  "currency_not_supported",
  // home banners (`docs/api/banners.md`): the i18n text codes not listed above, the link, layout, window, picture locales,
  // reorder and the 50 cap
  "locale_not_allowed",
  "invalid_characters",
  "duplicate",
  "invalid_link",
  "not_allowed_for_layout",
  "invalid_window",
  "out_of_range",
  "order_mismatch",
  "too_many_banners",
] as const;

/** What to show: a message key with its values, and for an unknown code the code itself (small print). */
export interface MessageDescriptor {
  key: string;
  values?: TranslationValues;
  code?: string;
}

const GENERIC = "errors.generic";

function includes(list: readonly string[], value: string): boolean {
  return list.includes(value);
}

/** Checkout-only reasons reuse eager generic copy; order-specific method labels stay in the lazy area. */
function reasonKey(code: string): string {
  if (code === "payment_method_required") return "errors.reason.required";
  if (code === "payment_method_unavailable") return "errors.code.payment_provider_unavailable";
  return `errors.reason.${code}`;
}

/** The shape of a problem this module reads; `detail` is deliberately absent. */
export interface ProblemLike {
  code: string;
  rule?: string | undefined;
}

export function describeProblem(status: number, problem: ProblemLike): MessageDescriptor {
  // A 413 has no dedicated code (the API keeps the status and sends a generic one): its own message.
  if (status === 413) return { key: "errors.payloadTooLarge" };
  const known = includes(KNOWN_PROBLEM_CODES, problem.code);
  if (problem.code === "rule_violation" && problem.rule !== undefined) {
    return includes(KNOWN_REASON_CODES, problem.rule)
      ? { key: reasonKey(problem.rule) }
      : { key: "errors.code.rule_violation", code: problem.rule };
  }
  return known ? { key: `errors.code.${problem.code}` } : { key: GENERIC, code: problem.code };
}

export function describeFieldError(code: string): MessageDescriptor {
  return includes(KNOWN_REASON_CODES, code) ? { key: reasonKey(code) } : { key: GENERIC, code };
}

export function describeFailure(failure: Failure): MessageDescriptor {
  switch (failure.kind) {
    case "problem":
      return describeProblem(failure.status, failure.problem);
    case "network":
      return { key: "errors.network" };
    case "timeout":
      return { key: "errors.timeout" };
    case "invalidResponse":
      return { key: "errors.invalidResponse" };
  }
}
