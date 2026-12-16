# packages/features

- `README.md` - rules for feature packages.
- `_example/` - sample feature `example` (`GET /example/ping`), with its own test. Template and intended fixture for the planned CI feature matrix (plan step 8); safe to delete.
- `blog/` - feature `blog` (`@fluxkit/feature-blog`, plan `docs/plans/2026-11-13-blog.md`, routes `docs/api/features-blog.md`). Reaches the
  API through `@fluxkit/api-kit` and core only; must not import `apps/*` or another feature.
  - `src/index.ts` - entry: `featureModule` (the Nest module) and `personalDataInventory`.
  - `src/schema.ts` - the Drizzle table `blog_post` (the only file of the package allowed to declare tables). Must not reference core
    tables (the foreign key to `media_upload` is added by hand in the migration).
  - `drizzle/` - the feature's journal: `0000_blog_post.sql` (with the hand-added foreign key), `0000_blog_post.down.sql` (run by hand
    before deleting the feature), `meta/`. `drizzle.config.ts` - drizzle-kit config for it (also read by the drift check).
  - `src/rules.ts` - pure rules: limits, the public-post predicate, the admin state, the publish rule, page offsets. No I/O.
  - `src/content.ts` - content checks with core rules (locale maps, slug, Markdown bodies) returning field errors. Must not touch the database.
  - `src/schemas.ts` - zod request schemas (structure and static limits only).
  - `src/problems.ts` - the problems the blog raises (`ProblemException` of the kit), zod issues to field errors, the unique-violation check.
  - `src/blog.repository.ts` - queries on `blog_post` only (uploads go through `MEDIA_PORT`).
  - `src/admin-blog.service.ts`, `src/admin-blog.controller.ts` - `/admin/blog/posts`: drafts, edits, publish, unpublish, delete.
  - `src/rate-limits.spec.ts` - probes the kit decorator to check the store windows and absence of admin limits.
  - `src/store-blog.service.ts`, `src/store-blog.controller.ts` - `/store/blog`: public posts and fields only, the body parsed again on
    every read.
  - `src/responses.ts` - response shapes and the "own locale text" rule. `src/inventory.ts` - `personalDataInventory` (every column `none`).
  - `src/*.spec.ts` - rules (TDD), inventory, declared permissions, migration up/down/up/down, admin and store routes over HTTP on a
    scratch Postgres database. `src/test/` - TEST ONLY helpers: scratch database, a `MEDIA_PORT` stand-in, the test app with a problem
    filter stand-in; excluded from the build. The scratch database is dropped only after every pooled connection has closed
    (`closePool`, pinned by `src/test/database.spec.ts`).

- `coupons/` - feature `coupons` (`@fluxkit/feature-coupons`, plan `docs/plans/2026-11-27-discounts.md` PR 3, routes
  `docs/api/features-coupons.md`; storefront control slice `apps/storefront/src/app/[locale]/(feature-coupons)/`, PR 4). Off by default; the owner
  decides when to enable it (only test runs do: the coupon e2e run, the matrix `on` mode and deploy-smoke). Reaches the API through
  `@fluxkit/api-kit` and core only; must not import `apps/*` or another feature. Its host-level specs live in
  `apps/api/src/test/feature-coupons/` (deleted with it).
  - `src/index.ts` - entry: `featureModule` (the store and admin controllers, the price adjuster declared directly, the repository and the two
    admin services) and `personalDataInventory`.
  - `src/schema.ts` - the Drizzle tables `coupon`, `coupon_currency`, `coupon_category`, `coupon_product`, `coupon_variant` (row CHECKs
    only; target tables have no catalog foreign key). Must not reference core tables.
  - `drizzle/` - the feature's journal: `0000_coupons.sql`, `0000_coupons.down.sql` (run by hand before deleting the feature and before
    any core down), `meta/`. `drizzle.config.ts` - drizzle-kit config for it (also read by the drift check).
  - `src/code.ts` - the coupon code pattern (3 to 32) over core's `normalizeDiscountCode`. `src/definition.ts` - pure definition rules
    (types, scopes, targets, dates, limits, currency rows), returning field violations. `src/candidate.ts` - a definition as the adjuster's
    answer (core `DiscountCandidate` plus limits, or `unavailable`). No I/O in these three.
  - `src/coupon.reader.ts` - reads one definition through the host's `TransactionReadPort` (`FOR SHARE` by code at placement, plain in a
    preview), its currency and target rows; decodes every column. Must not touch core tables.
  - `src/coupons.adjuster.ts` - `CouponsPriceAdjuster` (`@PriceAdjuster`, source `coupons`): share lock, the clock, the parent's lifecycle, then the children
    (live definitions only); logs a rule-breaking definition at placement only. Must not
    compute money or count uses (core and the host do).
  - `src/store-coupon.controller.ts`, `src/schemas.ts`, `src/problems.ts` - `PUT`/`DELETE /store/cart/coupon`: strict request validation,
    then `CART_EXTENSION_PORT` only. `src/inventory.ts` - `personalDataInventory` (every column `none`, not applicable).
  - `src/admin-coupons.controller.ts` - `/admin/coupons` (`orders.read` for GET, `discounts.manage` for writes; `report` before `:id`).
    `src/admin-schemas.ts` (strict request shapes), `src/admin-responses.ts` (response shapes), `src/admin-problems.ts` (`not_found`,
    `conflict` at `code`, the `rule_violation` problems), `src/admin-rules.ts` (the `rule_violation` rule codes; no imports, so the
    admin slice's spec can read it from source). Thin HTTP layer.
  - `src/admin-coupons.service.ts` - list, get, create (always inactive), PATCH (revision, immutable code and type, limits against the
    write scope's `limitFacts` under the row lock), soft delete, code suggestion; every write one host transaction (`DISCOUNT_ADMIN_WRITES`);
    lock order: targets through the scope's `lockTargets`, then the coupon key exclusive, then the coupon row `FOR UPDATE`. `src/admin-terms.ts` - pure: request and row to `CouponTerms`, rule violations and missing targets as field
    errors, `limitErrors`, `lowersALimit`. `src/coupon-history.service.ts` - the use list and the report through `DISCOUNT_HISTORY`, the
    period rule (`periodErrors`). `src/coupon.repository.ts` - Drizzle data access of the feature's own tables only (`FOR UPDATE`, children,
    list page, soft delete; `create` is the one writer of a new definition, `lockKey` the fair key). `src/code-suggestion.ts` -
    `suggestCouponCode` (16 base32 characters from 10 CSPRNG bytes). `src/code.ts` also `couponLockKey` (the fair key's text).
  - `src/seed.ts` - the demo seed (`seedRefusals`, `runCouponsSeed`, `seedDemoCoupon`): the guards before any connection, the migration
    check before any write, then `DEMO10` through `AdminCouponsService.create` on its own connection; never touches an existing `DEMO10`.
    `src/seed-command.ts` - the entry of the package script `seed` (built output). Must NOT be imported by `src/index.ts` (the API never loads it).
  - `src/*.spec.ts` - the demo seed's guards and idempotence (`seed.spec.ts`), rules and candidate (TDD), the admin terms and limits (TDD), the code suggestion, the routes' declared permissions
    and their list in `docs/api/features-coupons.md` (`permissions.spec.ts`), inventory, migration up/down/up/down with every CHECK, the adjuster on a scratch
    Postgres database, the store routes with a recording cart port. `src/test/` - TEST ONLY helpers (scratch database, coupon rows, a
    read port over a pg client, the routes' test app); excluded from the build.

# packages/api-kit

`@fluxkit/api-kit` (ADR 0049): the API building blocks a feature package may use (contract: `docs/contracts/README.md`, "Feature extension
points"). Depends on `@nestjs/common` (with its peers `reflect-metadata` and `rxjs`, at the API's versions) and `@fluxkit/core` only. No I/O.

- `src/index.ts` - public entry, the minimum set: `ProblemException` (+ `ProblemCode`, `ProblemInit`, `FieldError`, `ProblemExtensions`),
  `FeatureRateLimit`, `FeatureRateLimitName`, `FEATURE_RATE_LIMIT_NAMES`, `RequirePermission`, `AdminController` (+ `DefaultPermissions`), `FEATURE_DATABASE`, `MEDIA_PORT`, `LOCALE_CONFIG` (+ `LocaleConfig`),
  `PriceAdjuster`, `DISCOUNT_USAGE`, `DISCOUNT_ADMIN_WRITES`, `DISCOUNT_TARGETS`, `DISCOUNT_HISTORY` (with their limit constants) and `CART_EXTENSION_PORT` with
  their types (`docs/contracts/README.md`, "Pricing extension points").
  Must not export anything else (`route-access.spec.ts` pins the list).
- `src/internal.ts` - `@fluxkit/api-kit/internal`, for `apps/api` only: the problem tables, the four admin metadata keys, `FEATURE_RATE_LIMIT_KEY`, `PublicAdminRoute`,
  `AuthenticatedAdminRoute`, `UseDefaultPermissionByMethod`, `CATALOG_DEFAULT_PERMISSIONS`, `PRICE_ADJUSTER_METADATA`, `PRICE_ADJUSTER_STEPS`,
  `priceAdjusterMetadata`. Not a contract; features must not import it.
- `src/problem.ts` - problem codes, status and title tables, `FieldError`, `ProblemInit`, `ProblemException` (moved unchanged from
  `apps/api/src/common/problem.ts`). Must not shape a response body (the API's problem filter does).
- `src/rate-limit.ts` - address window names and the metadata-only decorator. `src/rate-limit.spec.ts` pins the key and names. The API enforces limits.
- `src/route-access.ts` - the admin route metadata keys (never change) and the decorators writing them, the default permission pair. Must not
  resolve or check access (`apps/api/src/auth/route-access.ts` and the guard do).
- `src/admin-controller.ts` - `AdminController(resource, defaults?)`: prefix and default-permission metadata. Must not add guards or Swagger
  metadata (the API's own `AdminController` does).
- `src/tokens.ts` - `FEATURE_DATABASE`, `MEDIA_PORT`, `LOCALE_CONFIG`, `LocaleConfig`. Must not provide values (the API's modules do).
- `src/price-adjuster.ts` - `@PriceAdjuster({id, source, step, order})` (validated at class definition), the evaluator types
  (`PriceAdjusterPort`, `PriceAdjusterContext`, `PriceAdjusterRequest`, `PriceAdjusterResult`, `DiscountUsageLimits`) and the metadata key and
  validator the API's registry reads. Must not compute money (core `evaluateDiscount` does) or discover adjusters (the API does).
- `src/transaction-read.ts` - `TransactionReadPort` (tagged-template reads in the host's transaction), `TransactionReadParameter`,
  `TransactionReadRow`. Types only: the implementation is host-private (`apps/api/src/pricing/transaction-read.port.ts`).
- `src/discount-usage.ts` - `DISCOUNT_USAGE` (token), `DiscountUsageReader` (deprecated since discounts PR 3: admin limit edits use `limitFacts` of the `DISCOUNT_ADMIN_WRITES` scope), `DiscountLimitFacts` (still the type of those facts). Must not
  provide a value (the API's pricing module does) or count uses for a feature during evaluation (the host does).
- `src/discount-admin-writes.ts` - `DISCOUNT_ADMIN_WRITES`, `DiscountAdminWritesPort` (`run(work)`: the host-owned READ COMMITTED transaction
  of one admin write), `DiscountAdminWriteScope` (`database`, `lockTargets` with the placement's lock order, `limitFacts` under the use lock,
  all on that transaction). Interface only (`apps/api/src/pricing/discount-admin-writes.ts`).
- `src/discount-targets.ts` - `DISCOUNT_TARGETS`, `DiscountTargetsPort` (`findExisting` without a lock), `DiscountTargetKind`, the id limits.
  Interface only (`apps/api/src/pricing/discount-targets.port.ts`).
- `src/discount-history.ts` - `DISCOUNT_HISTORY`, `DiscountHistoryReader` (`uses`, `report`) and their query, row and report types
  (aggregates as exact integer strings), `DISCOUNT_HISTORY_MAX_DAYS`, the page limits. Interface only (`apps/api/src/pricing/discount-history.reader.ts`).
- `src/cart-extension.ts` - `CART_EXTENSION_PORT`, `CartExtensionPort` (apply or remove the discount selection of the requester's existing
  cart), `CartExtensionCall`, `CartExtensionCart`. Interface only; the API's cart module provides the token (`apps/api/src/cart/cart-extension.service.ts`).
- `src/route-access.spec.ts` - the four key strings, the decorators' metadata, both export sets. `src/price-adjuster.spec.ts` - the
  adjuster metadata key, its one step and the decorator's refusals. `src/dependencies.spec.ts` - imports and
  manifest limited to `@nestjs/common` and `@fluxkit/core`.
