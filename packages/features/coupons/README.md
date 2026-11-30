# @fluxkit/feature-coupons

Purpose: optional promo codes. A shopper applies one code to the cart; the checkout recalculates it on the server and stores the savings with
the order. Types: percentage, fixed amount per currency, free shop-charged shipping. Targets: the whole order, categories (with their
descendants), products or variants. Plan: `docs/plans/2026-11-27-discounts.md` (this package is PR 3; part C1: tables, rules, price
adjuster and store routes). The admin routes (C2), the demo seed command and CI wiring (C3), the storefront control (PR 4) and the admin
screens (PR 5) come later.

**Do not enable before PR 4** (owner rule): the flag stays off in every production config, seed and demo until the storefront control
ships. Without the admin routes (C2) definitions can only be written with SQL, which bypasses the definition rules.

- Flag: `coupons` in `FEATURES_ENABLED` (off by default). Off: no route (`PUT`/`DELETE /store/cart/coupon` answer `404` like an unknown
  path), no price adjuster (a stored `coupons` selection on a cart is ignored and kept: no discount, zero fields), no migration, no read or
  write of the coupon tables; `features` of `GET /store/config` lacks `coupons`. Order history with coupon savings is core data and stays
  readable with the feature off or deleted.
- Manifest: `"fluxkit": {"feature": "coupons"}` in `package.json`. Entry `src/index.ts`: `featureModule` and `personalDataInventory`.
- Routes: `docs/api/cart.md`, "Coupon routes" (store: apply and remove the cart's code; a separate `features-coupons.md` is blocked by the documentation-file hook). Not in `docs/api/openapi.json` (core routes only).

## Extension points used (`docs/contracts/README.md`, "Feature extension points" and "Pricing extension points")

- `@fluxkit/api-kit`:
  - `@PriceAdjuster({id: "coupons", source: "coupons", step: "discount", order: 0})` on `CouponsPriceAdjuster`, declared directly in
    `featureModule`. It returns facts only: core's `DiscountCandidate` and the use limits `{totalUses, usesPerCustomer}`. Core
    `evaluateDiscount` computes the money; the host counts uses, applies the limits and the guest rule (owner answer 4A).
  - `TransactionReadPort` (the context's `read`): the adjuster's statements run in the host's transaction, on the feature's own tables only.
  - `CART_EXTENSION_PORT`: the store routes only validate the request and call `applyDiscount` / `removeDiscount` with source `coupons`.
  - `ProblemException`: the routes' `400 validation_failed`.
- `@fluxkit/core`: `normalizeDiscountCode` (under the stricter coupon pattern), `validateDiscountCandidate`-compatible candidates, money
  limits (`MAX_AMOUNT`, `BASIS_POINTS_PER_UNIT`), `isSupportedCurrency`, `checkPersonalDataInventory` (spec).
- Feature migrations: `drizzle.config.ts`, `src/schema.ts`, `drizzle/` with its own journal, applied by `pnpm db:migrate` when the flag is
  on and recorded in `drizzle.__drizzle_migrations_feature_coupons`. The API refuses to start while the flag is on and the migration is
  missing: enable with `FEATURES_ENABLED=coupons`, `pnpm db:migrate`, then start the API.

## How a code is evaluated

- Codes: core normalization (ASCII trim and upper case; non-ASCII, confusables and control characters refused, never mapped), then the
  coupon pattern `^[A-Z0-9][A-Z0-9_-]{2,31}$` (stricter than core's 64). A code outside it is `400` at the route and never looked up.
- Placement (inside the checkout transaction): the adjuster locks the definition row by its code (`SELECT ... FOR UPDATE`, after the
  host's cart, category-tree, product and variant locks; plan 6.1 step 3), reads its currency and target rows after the lock, then reads
  the host clock (that reading is the order's placement time). Admin edits (C2) must take the same row lock. Preview (cart, shipping
  options, the cart apply): the same reads without any lock.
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
  inventory, the migration (up, down, up, down; every CHECK; no catalog foreign key), the adjuster against real tables (lock at placement
  only, reads and clock after it, every unavailable case) and the store routes with a recording cart port.
- With the real API host: `apps/api/src/test/feature-coupons/` (owned by this feature, deleted with it): apply and remove through the
  cart port, placement with the exact snapshot rows, scopes, removed targets, sale exclusion, minimum, currency, catalog deletion of
  targets, the feature off, last-use contention on the coupon row lock, the per-customer limit for guests and the release of a use.

## Removing the feature

1. Switch it off: remove `coupons` from `FEATURES_ENABLED` and restart the API. Order history stays (core tables).
2. Run `drizzle/0000_coupons.down.sql` by hand against the database (as an authorized operator), BEFORE any core down migration. It drops
   the definitions only (every code is lost); core snapshots, allocations and adjustments stay.
3. Delete `packages/features/coupons/` and `apps/api/src/test/feature-coupons/`, run `pnpm install` (lockfile).
4. Later parts add their own folders to this list (admin and storefront slices, their e2e files).
