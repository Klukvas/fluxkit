# @fluxkit/feature-coupons

Purpose: optional promo codes. A shopper applies one code to the cart; the checkout recalculates it on the server and stores the savings with
the order. Types: percentage, fixed amount per currency, free shop-charged shipping. Targets: the whole order, categories (with their
descendants), products or variants. Plan: `docs/plans/2026-11-27-discounts.md` (this package is PR 3; part C1: tables, rules, price
adjuster and store routes; part C2: the admin routes and permission `discounts.manage`). The demo seed command and CI wiring (C3), the
storefront control (PR 4) and the admin screens (PR 5) come later.

**Do not enable before PR 4** (owner rule): the flag stays off in every production config, seed and demo until the storefront control
ships. Write definitions through the admin routes only: SQL written around them bypasses the definition rules (the adjuster then refuses
the definition and logs it at placement).

- Flag: `coupons` in `FEATURES_ENABLED` (off by default). Off: no route (`PUT`/`DELETE /store/cart/coupon` and every `/admin/coupons`
  route answer `404` like an unknown path), no price adjuster (a stored `coupons` selection on a cart is ignored and kept: no discount, zero fields), no migration, no read or
  write of the coupon tables; `features` of `GET /store/config` lacks `coupons`. Order history with coupon savings is core data and stays
  readable with the feature off or deleted.
- Manifest: `"fluxkit": {"feature": "coupons"}` in `package.json`. Entry `src/index.ts`: `featureModule` and `personalDataInventory`.
- Routes: `docs/api/features-coupons.md` (store: apply and remove the cart's code; admin: the definitions, their uses and the report).
  Not in `docs/api/openapi.json` (core routes only).

## Extension points used (`docs/contracts/README.md`, "Feature extension points" and "Pricing extension points")

- `@fluxkit/api-kit`:
  - `@PriceAdjuster({id: "coupons", source: "coupons", step: "discount", order: 0})` on `CouponsPriceAdjuster`, declared directly in
    `featureModule`. It returns facts only: core's `DiscountCandidate` and the use limits `{totalUses, usesPerCustomer}`. Core
    `evaluateDiscount` computes the money; the host counts uses, applies the limits and the guest rule (owner answer 4A).
  - `TransactionReadPort` (the context's `read`): the adjuster's statements run in the host's transaction, on the feature's own tables only.
  - `CART_EXTENSION_PORT`: the store routes only validate the request and call `applyDiscount` / `removeDiscount` with source `coupons`.
  - `ProblemException`: every route's problems.
  - `AdminController("coupons", {read: "orders.read", write: "discounts.manage"})`: the admin routes; the API's guard enforces them
    (default deny, CSRF on writes). Permission `discounts.manage` (owner answer 3A): owner and manager.
  - `FEATURE_DATABASE`: the admin writes on the feature's own tables, one transaction each.
  - `DISCOUNT_TARGETS`: target UUIDs checked against the catalog on write (locked: tree, products, variants, before the coupon row) and
    marked `removed` on read; the feature never reads the catalog itself.
  - `DISCOUNT_USAGE`: `limitFacts` while a PATCH holds the coupon row `FOR UPDATE`, so a limit never goes below the counted uses.
  - `DISCOUNT_HISTORY`: the use list and the report from core order history (no personal data).
- `@fluxkit/core`: `normalizeDiscountCode` (under the stricter coupon pattern), `validateDiscountCandidate`-compatible candidates, money
  limits (`MAX_AMOUNT`, `BASIS_POINTS_PER_UNIT`), `isSupportedCurrency`, `checkPersonalDataInventory` (spec).
- Feature migrations: `drizzle.config.ts`, `src/schema.ts`, `drizzle/` with its own journal, applied by `pnpm db:migrate` when the flag is
  on and recorded in `drizzle.__drizzle_migrations_feature_coupons`. The API refuses to start while the flag is on and the migration is
  missing: enable with `FEATURES_ENABLED=coupons`, `pnpm db:migrate`, then start the API.

## How a code is evaluated

- Codes: core normalization (ASCII trim and upper case; non-ASCII, confusables and control characters refused, never mapped), then the
  coupon pattern `^[A-Z0-9][A-Z0-9_-]{2,31}$` (stricter than core's 64). A code outside it is `400` at the route and never looked up.
- Placement (inside the checkout transaction): the adjuster takes a SHARE lock on the definition row by its code (`SELECT ... FOR
  SHARE`, after the host's cart, category-tree, product and variant locks; plan 6.1 step 3), then reads the host clock (that reading is
  the order's placement time) and checks the row's lifecycle (deleted, active, dates); only a live definition gets its currency and
  target rows read, so an inactive code costs the same statements as an unknown one. Admin writes lock the row `FOR UPDATE`: an edit
  waits for the placements that hold the row and they wait for the edit, so a placement is priced with one committed revision.
  Placements of the same code do not wait for each other on the row; the use limit is serialized by the host's own use lock
  (`serializeDiscountUses`, taken after this one; lock order coupon row -> use lock -> inventory, no upgrade). Preview (cart, shipping
  options, the cart apply): the same reads without any lock; a definition that breaks a rule is logged at placement only.
- `unavailable` (the shopper always sees the generic `409 discount_unavailable`): unknown, soft-deleted, inactive, before `starts_at`, at or
  after `ends_at` (half-open, UTC), not offered in the cart's currency (a fixed code without that currency, or currency rows that do not
  name it), or a stored definition that breaks a definition rule (rows written around the admin service).
- Otherwise the candidate: percentage basis points, fixed amounts per currency or free shipping; scope `order`, `categories`, `products`
  or `variants` with the stored target UUIDs; `allowSaleItems`; the configured minimums. The host gives each line its categories WITH
  their ancestors, so a category target covers its descendants. A removed target stays as a UUID that matches nothing; it never turns a
  code into a whole-order one. Sale lines (compare-at above the price) are excluded unless `allow_sale_items`; the minimum is checked on
  the eligible lines.
- Limits are facts for the host: `total_limit` and `per_customer_limit` (a per-customer limit needs a signed-in customer). Uses are core
  order history (one `order_discount` snapshot whose order is not an unpaid cancellation or expiry); this package keeps no use, customer,
  cart or order table.

## Admin (`docs/api/features-coupons.md`)

- `GET /admin/coupons`, `GET /admin/coupons/report`, `GET /admin/coupons/{id}`, `GET /admin/coupons/{id}/uses` need `orders.read`;
  `POST /admin/coupons`, `PATCH`/`DELETE /admin/coupons/{id}`, `POST /admin/coupons/code-suggestions` need `discounts.manage` and the
  CSRF header. The viewer has neither.
- A write is one transaction: targets through `DISCOUNT_TARGETS` (category tree shared, product and variant rows `FOR SHARE`), then the
  coupon row `FOR UPDATE` (a placement's `FOR SHARE` waits for it and it waits for running placements), the definition rules
  (`couponTermsViolations`), the use facts for a lowered limit, then the writes; every change is `revision + 1` and `updated_at = now()`.
- Create: always inactive (`201`); activation is an explicit `PATCH {revision, active: true}`. A code is unique for ever: a deleted
  coupon's code stays reserved (`409 conflict` at `code`). `code` and `type` never change. A stale `revision` is
  `409 rule_violation` `coupon_revision_stale`; a limit below the counted uses `coupon_limit_below_uses`.
- Delete is soft (`204`, idempotent): `deleted_at`, inactive, currency and target rows removed, the row and its code kept. Order history
  keeps its snapshots.
- The list shows live coupons, deleted ones only with `deleted=true`. Reads mark a target the catalog no longer has as `removed`.
- `POST /admin/coupons/code-suggestions`: one code of 16 base32 characters from the server's CSPRNG that no coupon uses now; nothing is
  reserved.
- Report: by coupon and currency in `[from, to)` (at most 366 days), every count and amount an exact integer string, refunds separate and
  unattributed, one read snapshot.

## Database

Migration `drizzle/0000_coupons.sql`, rollback `drizzle/0000_coupons.down.sql`. Row CHECKs only, no deferred triggers; what spans rows
(a fixed amount in every currency, minimum coverage, one scope's target set, at most 100 targets) is `src/definition.ts`, checked by the
admin writer and again by the adjuster.

| Table | Columns and rules |
|---|---|
| `coupon` | `id` uuid PK; `code` unique for ever (`coupon_code_key`, `^[A-Z0-9][A-Z0-9_-]{2,31}$`); `type` `percentage` / `fixed` / `free_shipping`; `basis_points` 1..10 000 iff percentage; `scope` `order` / `category` / `product` / `variant`; free shipping only with scope `order`; `allow_sale_items` (default false), `active` (default false); `starts_at` < `ends_at` when both (nullable, UTC); `total_limit`, `per_customer_limit` null or > 0; `revision` > 0 (default 1); `deleted_at` (deleted implies inactive); `created_at`, `updated_at`. Index `coupon_updated_at_id_idx` (`updated_at DESC, id DESC`). |
| `coupon_currency` | PK (`coupon_id`, `currency`), parent FK ON DELETE CASCADE; `fixed_amount` null or 1..10^12, `minimum_subtotal` null or 0..10^12, at least one of them. |
| `coupon_category`, `coupon_product`, `coupon_variant` | PK (`coupon_id`, `category_id` / `product_id` / `variant_id`), parent FK ON DELETE CASCADE only. **No foreign key to the catalog**: deleting a targeted category, product or variant always works; reverse indexes `coupon_<x>_<x>_id_idx`. |

## Personal data (ADR 0033, `personalDataInventory` in `src/inventory.ts`)

| Table | Columns | Class | Export | Erasure |
|---|---|---|---|---|
| `coupon`, `coupon_currency`, `coupon_category`, `coupon_product`, `coupon_variant` | every column | `none` (campaign and catalog configuration, ref `FEATURE-COUPONS`) | not applicable | not applicable |

No customer, creator, contact or free-text label column. Never put personal data in a code. Per-customer limits read the existing, classified
`sales_order.customer_id` through the host; nothing personal is stored here.

## Tests

- In this package (`pnpm --filter @fluxkit/feature-coupons test`; the database specs need `DATABASE_URL` naming a `_test` database and
  create a scratch database next to it): code normalization, definition rules and the candidate with core's money pipeline (TDD), the
  inventory, the migration (up, down, up, down; every CHECK; no catalog foreign key), the adjuster against real tables (share lock at
  placement only: an edit's `FOR UPDATE` waits, another placement does not; clock and lifecycle after it, children only for a live
  definition; every unavailable case), the store routes with a recording cart port, the admin terms and limit rules (TDD), the code
  suggestion and the admin routes' declared permissions with their list in `docs/api/features-coupons.md`.
- With the real API host: `apps/api/src/test/feature-coupons/` (owned by this feature, deleted with it): apply and remove through the
  cart port, placement with the exact snapshot rows, scopes, removed targets, sale exclusion, minimum, currency, catalog deletion of
  targets, the feature off, an admin-style `FOR UPDATE` edit that a checkout waits for (deactivation: `discount_unavailable`;
  a changed percentage: `cart_changed`; no order), last-use contention serialized by the host's use lock, the per-customer limit for
  guests and the release of a use; the admin routes for owner, manager and viewer through the real guard, CSRF, validation, targets and
  removed targets, revision, limits below uses, soft delete, the edit-vs-placement wait, the use list and the report
  (`coupons-admin*.spec.ts`); clock and TTL after the coupon-lock wait, rollback, paid cancellation (`coupons-lifecycle.spec.ts`).

## Removing the feature

1. Switch it off: remove `coupons` from `FEATURES_ENABLED` and restart the API. Order history stays (core tables).
2. Run `drizzle/0000_coupons.down.sql` by hand against the database (as an authorized operator), BEFORE any core down migration. It drops
   the definitions only (every code is lost); core snapshots, allocations and adjustments stay.
3. Delete `packages/features/coupons/` and `apps/api/src/test/feature-coupons/`, run `pnpm install` (lockfile).
4. Later parts add their own folders to this list (admin and storefront slices, their e2e files).
