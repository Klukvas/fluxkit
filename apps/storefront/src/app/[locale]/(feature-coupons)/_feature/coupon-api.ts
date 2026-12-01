/**
 * The coupons feature's store routes (`docs/api/features-coupons.md`) as transport operations: the store client knows no
 * feature route, so the slice names its own (`createTransport` of `@fluxkit/api-client`, the browser's same-origin transport
 * the host hands the control). Both answer the cart (`docs/api/cart.md`, "Discount selection"); the code goes in the body,
 * never in a URL.
 */
import type { TransportOperation } from "@fluxkit/api-client";

/** Selects a code on the requester's existing cart (replaces the current one atomically; a refusal keeps it). */
export const APPLY_CODE: TransportOperation = {
  method: "PUT",
  path: "/store/cart/coupon",
  successStatuses: [200],
  query: ["locale"],
};

/** Removes the cart's code (idempotent). */
export const REMOVE_CODE: TransportOperation = {
  method: "DELETE",
  path: "/store/cart/coupon",
  successStatuses: [200],
  query: ["locale"],
};
