# @fluxkit/feature-coupons

Purpose: optional promo codes. A shopper applies one code to the cart; the checkout recalculates it on the server and stores the savings with
the order. Types: percentage, fixed amount per currency, free shop-charged shipping. Targets: the whole order, categories (with their
descendants), products or variants. Plan: `docs/plans/2026-11-27-discounts.md` (this package is PR 3; part C1: tables, rules, price
adjuster and store routes; part C2: the admin routes and permission `discounts.manage`; part C3: the demo seed command, the feature
matrix, the discounted-history fixture and the production-image smoke). The storefront control is PR 4 and the admin screens PR 5 (the
two slices below).

**Off by default** (owner rule): the flag stays off in every production config, seed and demo; the owner decides when to enable it. Only
test runs enable it: the explicit coupon e2e run, the matrix `on` mode and deploy-smoke (`scripts/deploy-smoke-rollout.sh`: on, a
discounted order, then off with its history readable). Write definitions through the admin routes only: SQL written around them bypasses the definition rules (the
adjuster then refuses the definition and logs it at placement).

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
  - `FEATURE_DATABASE`: the admin reads of the feature's own tables.
  - `DISCOUNT_ADMIN_WRITES` (PR 3 decision (e)): every admin write is ONE host-owned READ COMMITTED transaction. Its scope locks the
    catalog targets (`lockTargets`: tree, products, variants, before the coupon key and row), hands the transaction for the feature's own
    tables and locks, and counts the uses for a lowered limit (`limitFacts`, under the host's use lock, while the PATCH holds the coupon
    row `FOR UPDATE`), so a limit never goes below the counted uses. One connection for all of it.
  - `DISCOUNT_TARGETS`: target UUIDs marked `removed` on read; the feature never reads the catalog itself.
  - `DISCOUNT_HISTORY`: the use list and the report from core order history (no personal data).
- `@fluxkit/core`: `normalizeDiscountCode` (under the stricter coupon pattern), `validateDiscountCandidate`-compatible candidates, money
  limits (`MAX_AMOUNT`, `BASIS_POINTS_PER_UNIT`), `isSupportedCurrency`, `checkPersonalDataInventory` (spec).
- Feature migrations: `drizzle.config.ts`, `src/schema.ts`, `drizzle/` with its own journal, applied by `pnpm db:migrate` when the flag is
  on and recorded in `drizzle.__drizzle_migrations_feature_coupons`. The API refuses to start while the flag is on and the migration is
  missing: enable with `FEATURES_ENABLED=coupons`, `pnpm db:migrate`, then start the API.

## How a code is evaluated

- Codes: core normalization (ASCII trim and upper case; non-ASCII, confusables and control characters refused, never mapped), then the
  coupon pattern `^[A-Z0-9][A-Z0-9_-]{2,31}$` (stricter than core's 64). A code outside it is `400` at the route and never looked up.
- Placement (inside the checkout transaction): the adjuster takes the coupon's fair key shared
  (`pg_advisory_xact_lock_shared(hashtextextended('coupon-def:' || code, 0))`), then a SHARE lock on the definition row by its code
  (`SELECT ... FOR SHARE`), after the host's cart, category-tree, product and variant locks (plan 6.1 step 3), then reads the host clock (that reading is
  the order's placement time) and checks the row's lifecycle (deleted, active, dates); only a live definition gets its currency and
  target rows read, so an inactive code costs the same statements as an unknown one. Admin writes take the same key exclusively, then
  the row `FOR UPDATE`: an edit waits for the placements that hold the key and they wait for the edit, so a placement is priced with one
  committed revision. Row locks have no fair queue (a stream of share lockers can starve an update); the key does, so an edit waits only
  for the placements that came before it (C2 review M1).
  Placements of the same code do not wait for each other on the row; the use limit is serialized by the host's own use lock
  (`serializeDiscountUses`, taken after this one). Lock order, placements and admin writes alike: category tree -> products -> variants
  -> coupon key -> coupon row -> use lock -> inventory; no upgrade. Preview (cart, shipping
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
- A write is one host transaction (`DISCOUNT_ADMIN_WRITES`): targets through the scope's `lockTargets` (category tree shared, product
  and variant rows `FOR SHARE`), then the coupon key exclusive and the coupon row `FOR UPDATE` (a placement waits for them and they wait
  for running placements), the definition rules (`couponTermsViolations`), the use facts for a lowered limit (the scope's `limitFacts`),
  then the writes; every change is `revision + 1` and `updated_at = now()`.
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

## Demo seed (`src/seed.ts`)

`pnpm build`, then `pnpm --filter @fluxkit/feature-coupons seed` (reads the root `.env` when there is one, through Node's
`--env-file-if-exists`, Node 22.9 or later as in `.nvmrc`; without it, the shell's variables only; variables set in the shell win). It creates ONE
code, `DEMO10`: 10 % off the whole order, INACTIVE (activate it in the admin when PR 4 is out), no minimum, no use limit, sale items
excluded. Feature-owned: the root seed runners (`pnpm seed`, `pnpm seed:test`) stay feature-free; the command disappears with the package.

- Before it connects it refuses (exit 1, every reason named): `FEATURES_ENABLED` without `coupons`; `NODE_ENV=production` (trimmed, any
  case; there is no override); a database name in `DATABASE_URL` that does not end in `_test`, `_dev`, `_demo` or `_local`. Before it writes
  it refuses a database whose coupons migrations are not applied (run `pnpm db:migrate` with the flag on first).
- It writes through the admin create path: `createCouponSchema`, the definition rules and `AdminCouponsService.create` with the same
  repository writer, on its own connection (a one-transaction stand-in for `DISCOUNT_ADMIN_WRITES`; a whole-order code locks no target and
  reads no use). It closes the connection when done.
- Idempotent: a coupon with the normalized code `DEMO10` (live or deleted: codes are reserved for ever) is left exactly as it is, also when
  an admin edited, activated or deleted it. It prints `created` or `exists already; left unchanged`. Any other error fails loudly (exit 1).

## Storefront slice (discounts PR 4, plan sections 4.1 and 11)

`apps/storefront/src/app/[locale]/(feature-coupons)/`, CONTROL-ONLY (no layout, no page, no link, no sitemap entry; contract
`docs/contracts/slots.md`, "Feature control mounts"):

- `_feature/feature.ts` - the manifest: `controls: ["cart.code", "checkout.code"]` and the `features.coupons.` texts (`_feature/messages/`,
  uk and en). The storefront sends those texts to a page only while `coupons` is enabled, with the control.
- `_feature/controls.tsx` - the client module, loaded lazily by the generated `features/controls.generated.tsx` only when a page renders an
  enabled mount: the promo code control at the cart page's summary and the checkout summary (outside the checkout form).
- The control (`_feature/code-control.tsx`, decisions in `_feature/code-control-model.ts`): a labelled "Promo code" field with its own
  Apply button (Enter applies; a group, never a nested form), the applied code with Remove; one code per cart, a new one replaces it and a
  refused one keeps the old (the server's rule). It sends `PUT`/`DELETE /store/cart/coupon` through the browser's transport (CSRF header,
  cart cookie, time limits) and the SHARED cart store's `writeExtension`, so a slow answer is dropped after a newer cart answer (quantity,
  code), an answer started before a sign-in or sign-out is never shown, and an older write's answer dropped after the code's is followed
  by a read. The checkout re-reads the delivery options on a code change and forgets a pending shipping consent only when the code changed
  with this page's own successful write; a code changed elsewhere (another tab, a background read) keeps the consent and asks the shopper
  to confirm the total. The submit waits while a code is being changed. Errors stay inline with the focus on the field and are announced: the generic `discount_unavailable`, a bad format
  (400), a missing cart (404), 429 with the wait from `Retry-After` (its action stays disabled until the wait ends), no answer with Try
  again. A 404 from a feature switched off after the
  page rendered makes the host read the config and the cart again and remove the control. No browser money arithmetic; the code is never
  stored in the browser or put in a URL. The cart drawer has no control (it shows the generic savings).
- Specs: `_feature/*.spec.ts(x)` (manifest, state machine, view markup); e2e `apps/storefront/e2e/tests/coupons.e2e.ts` (run with
  `E2E_FEATURES=coupons`) and `coupons-off.e2e.ts` (default run).

## Admin slice (discounts PR 5, plan sections 9 and 11)

`apps/admin/src/features/coupons/`, found by the admin feature registry (`apps/admin/README.md`, "Feature slices"); nothing else of the
admin imports it. Daily group (headingless, contract id `sales`) -> Promo codes, after Payments; shown only while `coupons` is enabled and
to a role with `orders.read` (owner, manager); the viewer has no entry.

- Routes: `/features/coupons` (list, `orders.read`), `/features/coupons/new` (`discounts.manage`), `/features/coupons/report`
  (`orders.read`), `/features/coupons/:id` (editor and uses, `orders.read`; writes need `discounts.manage`). Screens and messages are lazy
  chunks; the manifest is the only part in the admin's entry. Requests: `coupon-api.ts` on `adminFeatureTransport`.
- List: state (active, inactive, deleted), type, the most recently changed first, 20 a page, all in the URL; loading, empty,
  filtered-empty, failure with a retry and not-allowed states.
- Editor: the code (create only; "Suggest a code" asks `code-suggestions`), the type (create only), the percent typed with at most two
  decimals and saved as exact basis points (shown), the scope with the catalog pickers (the category tree of the product editor; the
  product list searched by slug prefix or exact SKU, with each product's variants), at most 100 targets, a removed target marked
  "Target removed", sale items, per-currency fixed amounts and minimums (typed decimals to minor units by each currency's exponent),
  start and end in the browser's zone with the UTC instant that is sent, and both use limits. Created inactive; Activate is its own
  action, Deactivate and Delete ask first; a deleted coupon is read-only. A stale revision keeps the typed input and offers "Reload the
  promo code (discard my changes)"; `coupon_limit_below_uses` shows at the limit it names. The form is read-only while an activation,
  a deactivation or a save is sent and while the page reads the coupon again after it (a lost answer included): the new revision rebuilds
  the form. Stored variant targets show as "Variant <id>" with a note that their names are not available.
- Uses: the coupon's orders (number linking to the order, date, use state, order status, savings). Report: two calendar days in the
  browser's zone (both included, at most 366 days of 24 hours in UTC), every count and amount formatted exactly from the API's integer
  strings (digits grouped by hand where the browser's Intl rounds a decimal string), refunds of
  the same orders in their own table labelled as not attributed to the discount.
- The admin order detail links a `coupons` discount snapshot's definition id to the coupon through the manifest's `discountSources`
  (an extension point of the registry); with the feature off or this folder deleted the id stays text.
- Messages: `messages/{uk,en}.json` (`features.coupons.*`); reuses the catalog dictionaries' and the orders' message files.
- Specs: `*.spec.ts(x)` in the folder (percent, report formatting, dates, form, save state and refusals, permissions, rule parity with
  this package and the API document, messages, registration, markup, the editor freeze); core `features/discount-sources.spec.ts`. E2e:
  `apps/admin/e2e/tests/coupons.e2e.ts` (`ADMIN_E2E_FEATURES=coupons`; the default run checks the feature off) with
  `apps/admin/e2e/support/coupons.ts` (orders with a code through the store API; the report's 9 101 orders seeded by SQL), and
  `apps/admin/e2e/tests/features-combined.e2e.ts` (`ADMIN_E2E_FEATURES=blog,coupons`: both entries, both slices' messages, the order's
  Discount panel link; it skips itself unless both are on).

## Tests

- In this package (`pnpm --filter @fluxkit/feature-coupons test`; the database specs need `DATABASE_URL` naming a `_test` database and
  create a scratch database next to it): the demo seed (every guard before any connection or write, the migration check, created once,
  a second run and an edited, deleted or different `DEMO10` untouched), code normalization, definition rules and the candidate with core's money pipeline (TDD), the
  inventory, the migration (up, down, up, down; every CHECK; no catalog foreign key), the adjuster against real tables (share lock at
  placement only: an edit's `FOR UPDATE` waits, another placement does not; clock and lifecycle after it, children only for a live
  definition; every unavailable case), the store routes with a recording cart port, the admin terms and limit rules (TDD), the code
  suggestion and the admin routes' declared permissions with their list in `docs/api/features-coupons.md`.
- With the real API host: `apps/api/src/test/feature-coupons/` (owned by this feature, deleted with it): apply and remove through the
  cart port, placement with the exact snapshot rows, scopes, removed targets, sale exclusion, minimum, currency, catalog deletion of
  targets, the feature off, an admin-style `FOR UPDATE` edit that a checkout waits for (deactivation: `discount_unavailable`;
  a changed percentage: `cart_changed`; no order), last-use contention serialized by the host's use lock, the per-customer limit for
  guests and the release of a use; the admin routes for owner, manager and viewer through the real guard, CSRF, validation, targets and
  removed targets, revision, limits below uses, soft delete, the edit-vs-placement wait, the fair coupon key (a stream of placements cannot
  starve an edit), a use committed while a limit edit waits, attached guest redemptions counted in the total but not a per-customer limit, the use list and the report (`coupons-admin*.spec.ts`); clock and TTL after
  the coupon-lock wait, rollback, paid cancellation, a category move holding the tree lock (`coupons-lifecycle.spec.ts`); same-customer
  contention on a per-customer limit (`coupons-limits.spec.ts`); a deferred expiry with a late success and a late refund keep the use, a
  LiqPay-shaped single partial refund capped by the discounted total and a 100 % code's zero total (`coupons-payments.spec.ts`); removing
  an invalid code while Redis is down, then a code-free checkout (`coupons-redis-outage.spec.ts`); the discounted-history fixture (`coupons-history.spec.ts`: one database, coupons on, off, on again; every
  order reader, the mail, the export, the exact replay and refunds capped by the discounted total while off; targeted catalog rows deleted while off and read as removed
  when back on). The same history read by a build without this feature: the core `apps/api/src/test/discount-history.check.ts`, run by
  the `deleted` mode of `scripts/feature-matrix.sh` against the database the fixture keeps there, after this feature's down script ran on
  it (the check asserts the coupon tables are gone and the journal records nothing; it refunds exactly what is left of each order).

## Removing the feature

1. Switch it off: remove `coupons` from `FEATURES_ENABLED` and restart the API. Order history stays (core tables).
2. Run `drizzle/0000_coupons.down.sql` by hand against the database (as an authorized operator), BEFORE any core down migration. It drops
   the definitions only (every code is lost); core snapshots, allocations and adjustments stay.
3. Delete `packages/features/coupons/`, `apps/api/src/test/feature-coupons/`, the storefront slice
   `apps/storefront/src/app/[locale]/(feature-coupons)/`, its e2e files `apps/storefront/e2e/tests/coupons.e2e.ts` and
   `coupons-off.e2e.ts` (keep their helper `apps/storefront/e2e/support/extra-stack.ts`: the core cash-on-delivery spec uses it too), and the coupon helpers in
   the shared `apps/storefront/e2e/support/api.ts` (`StoreApi.applyCoupon` and `checkoutWithCode`, `AdminApi.createCoupon` and
   `updateCoupon`; left in place they only call the API), the admin slice `apps/admin/src/features/coupons/` with its e2e file
   `apps/admin/e2e/tests/coupons.e2e.ts`, the blog-and-coupons smoke `apps/admin/e2e/tests/features-combined.e2e.ts` (it uses the helper)
   and helper `apps/admin/e2e/support/coupons.ts`, run `pnpm install` (lockfile). The storefront's
   generated registry and controls entry follow on its next `dev`, `build`, `typecheck` or `test`; the admin finds its slices with a glob
   at build time (the order detail then shows the definition id as text).
   The admin permission `discounts.manage` stays: it grants nothing without a discount feature and stays a contract name
   (`docs/contracts/api.md`).
4. `scripts/feature-matrix.sh` (mode `deleted`) removes these folders and whole files (not the helpers inside `support/api.ts`) and checks the rest of the template still builds and tests
   (the generated controls entry imports no slice); then it runs step 2 on the database its history fixture kept (a copy of the down
   script taken before the folders went) and reads the discounted history there. It also checks that the admin built without the slices
   names neither feature.
