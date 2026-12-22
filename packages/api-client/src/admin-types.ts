/**
 * Hand-written request and response types of the admin API (`/admin/*`), split by area into `./admin-types/`.
 *
 * Same rules as `types.ts`: written by hand because the generator does not accept the pinned TypeScript, and compared
 * with `docs/api/openapi.json` by the admin contract tests (keys, required keys, nullability, enums, arrays, unions).
 * Money is an integer in minor units with a currency code, ids are strings (UUIDs), instants are ISO 8601 strings.
 * Types shared with the store client (`Money`, `Address`, `OrderStatus`, `OrderContact`, `ProblemDetails`) live in
 * `types.ts`. When the API changes, change `docs/api/openapi.json` and the area file in `./admin-types/` in the same
 * commit.
 */

export type * from "./admin-types/common.js";
export type * from "./admin-types/auth.js";
export type * from "./admin-types/config.js";
export type * from "./admin-types/customers.js";
export type * from "./admin-types/inventory.js";
export type * from "./admin-types/reports.js";
export type * from "./admin-types/orders.js";
export type * from "./admin-types/payments.js";
export type * from "./admin-types/shipments.js";
export type * from "./admin-types/attributes.js";
export type * from "./admin-types/brands.js";
export type * from "./admin-types/home-banners.js";
export type * from "./admin-types/shipping.js";
export type * from "./admin-types/email.js";
export type * from "./admin-types/integrations.js";
export type * from "./admin-types/audit-log.js";
export type * from "./admin-types/categories.js";
export type * from "./admin-types/options.js";
export type * from "./admin-types/product-types.js";
export type * from "./admin-types/prices.js";
export type * from "./admin-types/products.js";
export type * from "./admin-types/privacy.js";
export type * from "./admin-types/search.js";
