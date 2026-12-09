// The store API shape of `ProblemDetails`. Test-only; `contract.spec.ts` compares them with `docs/api/openapi.json`.

import type { ProblemDetails } from "../../types.js";
import type { Shape } from "../shape.js";
import { cart } from "./cart.js";
import { shopperPaymentStatus } from "./payments.js";
import { shippingChanged } from "./shipping.js";

const fieldError = {
  object: { path: "string", code: "string", message: { optional: "string" } },
} as const;
export const problemDetails: Shape<ProblemDetails> = {
  object: {
    type: "string",
    title: "string",
    status: "number",
    code: {
      enum: [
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
        "saved_address_duplicate",
        "saved_address_limit",
        "shipping_provider_not_offered",
      ],
    },
    detail: "string",
    errors: { optional: { array: fieldError } },
    field: { optional: "string" },
    constraint: { optional: "string" },
    existingId: { optional: "string" },
    rule: { optional: "string" },
    limit: { optional: "integer" },
    cart: { optional: cart },
    shipping: { optional: shippingChanged },
    reason: {
      optional: { enum: ["unavailable", "rejected", "invalid_credentials", "not_supported"] },
    },
    providerCodes: { optional: { array: "string" } },
    payment: {
      optional: {
        object: { paymentId: "string", status: shopperPaymentStatus, canRetry: "boolean" },
      },
    },
  },
};
