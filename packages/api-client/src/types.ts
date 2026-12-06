/**
 * Hand-written request and response types of the public store API, split by area into `./types/`.
 *
 * They are written by hand, not generated, because `openapi-typescript` does not accept the pinned TypeScript 6.0.3
 * (see the package README). `contract.spec.ts` compares every type here with `docs/api/openapi.json` (keys,
 * required keys, nullability, enums, array and union shapes), so a contract change fails a test instead of drifting
 * silently. When the API changes, change `docs/api/openapi.json` and the area file in `./types/` in the same commit.
 */

export type * from "./types/common.js";
export type * from "./types/problems.js";
export type * from "./types/cart.js";
export type * from "./types/accounts.js";
export type * from "./types/addresses.js";
export type * from "./types/orders.js";
export type * from "./types/payments.js";
export type * from "./types/payment-methods.js";
export type * from "./types/shipping.js";
export type * from "./types/catalog.js";
export type * from "./types/privacy.js";
