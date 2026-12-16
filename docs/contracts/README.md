# Public contracts

Everything listed here is covered by SemVer. Anything not listed is internal.

Existing:
- `api.md` - public HTTP API (source of truth: `docs/api/openapi.json`) and additive payment-provider port contracts (acknowledgement, reference lookup, optional per-call create fence `PaymentCreateFence` `{dispatch: IntegrationTransportGate, marginMs}` and refund dispatch; ADR 0062).
- `branding.md` - the storefront brand config `apps/storefront/src/config/brand.ts` (fork-owned): logo, icons, theme colour, default social picture.
- `checkout-config.md` - the storefront checkout config's phone keys `phoneDefaultCountry` and `phonePreferredCountries` and the city chips' `popularCities` (`apps/storefront/src/config/checkout.ts`), and the address-book preference `saveAddressDefaultChecked` (`apps/storefront/src/config/checkout-preferences.ts`; draft).
- `card-registry.md` - storefront product card registry (fork-owned `cards/custom.ts`, `ProductCardModel`) and the `view` URL parameter (draft).
- `config.md` - environment variables and the feature package contract, including the code-owned stub-only payment provider gate (`STUB_ONLY_PAYMENT_PROVIDERS`, ADR 0062 §7), and the shipping provider package contract with the optional cash-on-delivery capability (`cashOnDelivery`, `WaybillRequest.cod`, the echoed `WaybillCreated.cod`, optional route/cap/profile requirements and the gated payout accessor; ADR 0063 §8 and ADR 0064).
- [integrations.md](integrations.md) - provider manifest secrets/environments, complete credential bundles, pure runtime factories/hooks/context and final transport gate (ADR 0060; payment/shipping activation remains later).
- "Feature extension points" below (ADR 0049) - the API kit, feature migrations, a feature's personal-data inventory, `features` on the config routes, the storefront slice of a feature, the admin feature slices (manifest, registry, gating).
- `header-footer.md` - storefront header and footer composition: the fork-owned `config/header.ts` and `config/footer.ts` (blocks, order, controls, category count, link groups with headings, text lines) (draft; the plan `docs/plans/2026-11-08-design-changeability.md` calls it `layout-config.md`).
- `home-sections.md` - storefront home sections: the per-section `width` and the `custom` kind with the fork-owned `config/custom-sections.ts` (draft).
- `events.md` - domain events (the outbox), the handler metadata key, the delivery rules and the order ports.
- `email-templates.md` - mail templates: the template contract, the registration metadata, the override rule and the built-in keys.
- `personal-data-export.md` - the personal data export document `fluxkit.personal-data-export/v1` (builder only; no route yet).
- "Pricing extension points" below (draft, discounts plan 4.1) - price adjusters (`@PriceAdjuster`, evaluator request, context and result),
  the transaction read port, the discount admin write scope (`DISCOUNT_ADMIN_WRITES`), the deprecated discount usage reader (`DISCOUNT_USAGE`), the
  discount targets port (`DISCOUNT_TARGETS`), the discount history reader (`DISCOUNT_HISTORY`), the cart extension port (`CART_EXTENSION_PORT`, provided by the
  API's cart module) and the core discount history of migration 0028.
- `markdown.md` - safe Markdown (blog plan E9, ADR 0050): the "Fluxkit Markdown" syntax, `parseMarkdown`, the `MarkdownDocument` AST, its error codes and limits, and the `MarkdownView` component of `@fluxkit/ui`.
- `search.md` - catalog search: routes, facet keys, sort names, limits, the public data rule and what is not contract.
- `slots.md` - storefront UI slots: the four server-only slots (`header.top`, `product-card.badges`, `product-card.actions`, `footer.columns`), their view-model props and the fork-owned `config/slots.tsx` (draft); and the feature control mounts (`cart.code`, `checkout.code`) for an enabled feature slice's client control (draft, discounts PR 4).
- `theme-tokens.md` - design tokens.

Not written yet (add when the first implementation exists): `db-extension.md` (tables safe to extend).

Entry format: name, since-version, description, shape, status (stable / deprecated since X).

## Feature extension points (stable, ADR 0049)

E1 to E4 of `docs/plans/2026-11-13-blog.md`, the storefront slice (E5 to E7) and the admin slice (E8), all below; the safe Markdown (E9)
is `markdown.md`. Kept in this file until the planned `features.md` exists (a documentation-file hook blocked creating it in PR 1). The package
contract itself (manifest, `featureModule`, `FEATURES_ENABLED`) is in `config.md`, "Feature package contract".

**API kit (`@fluxkit/api-kit`).** A feature imports these from the package's public entry, never from `apps/api` (module boundary) and
never from `@fluxkit/api-kit/internal` (API only, not a contract):

| Export | Shape and rule |
|---|---|
| `ProblemException` | `new ProblemException({code, detail, errors?, extensions?, status?, headers?, members?})`; the API's problem filter answers `application/problem+json` with `code`, `errors[]` and the extension members, as for core. Types `ProblemCode`, `ProblemInit`, `FieldError` (`{path, code, message?}`), `ProblemExtensions` |
| `FeatureRateLimit(name: FeatureRateLimitName)`, `FEATURE_RATE_LIMIT_NAMES` | Handler overrides controller. Routes sharing a name share a client address window. `contentRead` covers editorial reads and `sitemapRead` covers full sitemap lists (ADR 0073). Names and meanings are stable. Numbers are internal and may change through `RATE_LIMIT_OVERRIDES`. Adding a name is minor, renaming or removing one is major. For a new window add a generic name to core and the kit list. |
| `RequirePermission(permission)` | Route or controller decorator; `permission` is an `AdminPermission` of core (`api.md`, route to permission) |
| `AdminController(resource, defaults?)` | `@Controller("admin/<resource>")` plus the default permission by HTTP method: `defaults.read` for GET and HEAD, `defaults.write` otherwise (`DefaultPermissions`; the catalog pair when omitted). The API guards every route under `/admin` (default deny): `401` signed out, `403` without a declared permission or with one the role lacks; the admin CSRF header on writes |
| `FEATURE_DATABASE` | `@Inject(FEATURE_DATABASE) db: NodePgDatabase` (`drizzle-orm/node-postgres`): the API's own Drizzle instance and pool. Query your own tables only; `db.transaction(...)` gives an ordinary transaction |
| `MEDIA_PORT` | `@Inject(MEDIA_PORT) media: MediaPort` (`MediaPort` of `@fluxkit/core`). `markAttachedByIds(tx, [{path, id}])` inside your save's transaction: every id must name an upload, else `400 validation_failed` with `upload_not_found` at `path` (call it before inserting a row whose foreign key names the upload). `describeUploads(ids)` -> `[{id, url, width, height}]` in the order of `ids`, unknown ids left out. Never read `media_upload` yourself |
| `LOCALE_CONFIG` | `@Inject(LOCALE_CONFIG) locale: LocaleConfig` (`{defaultLocale, locales}`), for core `validateI18nText` and friends |
| `PriceAdjuster({id, source, step, order})` | Marks a provider declared directly in the feature's exported `featureModule` (its `source` is that feature's name; one per source) as a price adjuster (`PriceAdjusterPort.evaluate(request, context)`); types `PriceAdjusterMetadata`, `PriceAdjusterStep`, `PriceAdjusterRequest`, `PriceAdjusterContext`, `PriceAdjusterResult`, `DiscountUsageLimits`. Discovered for loaded features only; details in "Pricing extension points" below |
| `TransactionReadPort` | Types `TransactionReadPort`, `TransactionReadParameter`, `TransactionReadRow`: tagged-template `SELECT`s in the host's transaction, handed to an adjuster in its context ("Pricing extension points" below) |
| `DISCOUNT_USAGE` | **Deprecated** (discounts PR 3, 2026-12-01; removed only in a major release): `@Inject(DISCOUNT_USAGE) usage: DiscountUsageReader` (type `DiscountLimitFacts`): the use facts of a definition from core order history, on a second pool connection; the port returns no customer ids. For an admin limit edit use `limitFacts` of the `DISCOUNT_ADMIN_WRITES` scope instead ("Pricing extension points" below) |
| `DISCOUNT_ADMIN_WRITES` | `@Inject(DISCOUNT_ADMIN_WRITES) writes: DiscountAdminWritesPort` (type `DiscountAdminWriteScope`): the HOST's transaction of one admin write of a discount definition, with the catalog target locks and the use facts on that same transaction ("Pricing extension points" below) |
| `DISCOUNT_TARGETS` | `@Inject(DISCOUNT_TARGETS) targets: DiscountTargetsPort` (type `DiscountTargetKind`, limits `DISCOUNT_TARGETS_LOCK_MAX` for `lockTargets`, `DISCOUNT_TARGETS_FIND_MAX`): which catalog target ids exist, read without a lock (removed-target marks); the feature never reads the catalog itself ("Pricing extension points" below) |
| `DISCOUNT_HISTORY` | `@Inject(DISCOUNT_HISTORY) history: DiscountHistoryReader` (types `DiscountUsesQuery`, `DiscountUsesPage`, `DiscountUseRecord`, `DiscountUseState`, `DiscountReportQuery`, `DiscountReport`, `DiscountReportRow`, `DiscountReportRefunds`, `DiscountHistoryPeriod`; limits `DISCOUNT_HISTORY_MAX_DAYS`, `DISCOUNT_USES_MAX_LIMIT`, `DISCOUNT_USES_MAX_OFFSET`): a definition's orders and the source's report from core order history, no personal data ("Pricing extension points" below) |
| `CART_EXTENSION_PORT` | `@Inject(CART_EXTENSION_PORT) cart: CartExtensionPort` (types `CartExtensionCall`, `CartExtensionCart`): apply or remove the discount selection of the requester's existing cart; provided by the API's cart module ("Pricing extension points" below) |

**Feature migrations.**
- A feature with tables ships in its package folder: `drizzle.config.ts` (its own schema; `out: process.env.DRIZZLE_KIT_OUT ?? "./drizzle"`),
  the schema in `src/schema.ts`, and `drizzle/` with its own `meta/_journal.json`, the generated `NNNN_name.sql` and a hand-written
  `NNNN_name.down.sql` per migration, which also runs `DELETE FROM "drizzle"."__drizzle_migrations_feature_<name>" WHERE "created_at" =
  <when of its journal entry>`.
- Migrations table: `drizzle.__drizzle_migrations_feature_<name>`, a `-` of the feature name written as `_`; feature names have at most
  32 characters (`config.md`, `FEATURES_ENABLED`), so the table name fits Postgres's 63-byte identifiers.
- `pnpm db:migrate` applies the core journal, then the journals of the features in `FEATURES_ENABLED` (in that order), under one advisory
  lock. It refuses, changing nothing, when an enabled feature has no package or a table records a migration newer than its journal. A
  disabled feature is never migrated. Each journal runs in its own transaction, core first: a failing feature migration leaves the core
  (and the features before it) migrated and rolls back only its own journal; a re-run after the fix applies what is pending.
- The API refuses to start while an enabled feature has unapplied migrations, or a migration newer than its journal (an older build
  against a newer feature schema); the message names the feature and the tags or the newest recorded entry. Enabling a
  feature with tables: set `FEATURES_ENABLED`, run `pnpm db:migrate` (or the deployment's migrate step), then start the API.
- Foreign keys to core tables: declare the column as a plain `uuid` (no `.references()`: core tables are not importable) and add the
  constraint by hand at the end of the generated SQL: `ALTER TABLE "<table>" ADD CONSTRAINT "<table>_<column>_fkey" FOREIGN KEY
  ("<column>") REFERENCES "public"."<core table>"("id") ON DELETE RESTRICT;`. The drift check cannot see it; the feature's spec asserts it
  in `pg_constraint` after up and its absence after down.
- Down order: a feature's down scripts run before any core down (newest first); core never references a feature table. No down command:
  `psql "$DATABASE_URL" -f <file>`.
- `pnpm --filter @fluxkit/api db:drift` checks every feature folder with a `drizzle.config.ts`. Declare `drizzle-orm` (and `drizzle-kit`
  for development) at the versions `apps/api` pins.

**Personal data.** A feature with tables exports `personalDataInventory: PersonalDataInventory` (core `privacy`) from `src/index.ts`
(table -> column -> `{class, ref, export, erasure, reason?}`, the rules of `checkPersonalDataInventory`, ADR 0033) and checks every
column of its Drizzle tables with `checkPersonalDataInventory` in its own spec; its README repeats the rows. The API merges it with the core
inventory at startup and refuses to start when it is not an inventory, breaks a rule, lists a table without columns, classifies a table core
or another feature already classifies, or is missing or empty while the feature ships migrations. Core also checks completeness:
`apps/api/src/privacy/inventory/database-inventory.spec.ts` migrates the core and every feature package on disk into a scratch database and
fails when any column of `public` is not classified by the merged inventory. Table builders (`drizzle-orm/pg-core`, `pgTable(`) are allowed only in
`packages/features/<name>/src/schema.ts` of a package whose `src/index.ts` exports `personalDataInventory`; never in a provider.

**Enabled features on the config routes.** `features: string[]` on `GET /store/config` and `GET /admin/config`: the names in
`FEATURES_ENABLED` that loaded, sorted. A client shows a feature's pages, links and screens only when its name is listed; otherwise the
feature's routes answer `404`.

**Storefront slice (E5 to E7, blog plan PR 4a; draft until the first real slice, the blog, ships in PR 4b).** A feature's storefront part is
the route group `apps/storefront/src/app/[locale]/(feature-<name>)/`, deleted with the feature:

| Part | Shape and rule |
|---|---|
| Folder | `(feature-<name>)`, `<name>` the `FEATURES_ENABLED` name. A CONTROL-ONLY slice (discounts plan 4.1, PR 4) has no `layout.tsx` and no page, only its private `_feature/` folder with `controls.tsx` (`slots.md`, "Feature control mounts"); a slice has pages, controls or both. A slice with pages holds exactly `layout.tsx` at its root (only `export { default } from "../(site)/layout";`), `page.tsx` files and private `_`-prefixed folders (`_feature/`). FORBIDDEN outside the private folders, because nothing would gate them: any other file, so route handlers (`route.ts`), metadata files (`opengraph-image`, `twitter-image`, `icon`, `sitemap`, `robots`, `manifest`), `loading`, `error`, `not-found` (the app's own `[locale]/not-found.tsx` renders), `template`, `default`, nested layouts, `page.ts`/`.js`; parallel (`@slot`) and intercepting (`(.)`) folders. No `loading.tsx` above it either: every page answers a real 404 (`route-structure.spec.ts`, which lists every slice page in `mustAnswerRealNotFound`). |
| Pages | Exports only `export default async function` and, if needed, `export async function generateMetadata` / `generateViewport`, each with `await requireFeature("<name>");` (`src/features/runtime.server.ts`) as its FIRST statement: a 404 while `GET /store/config` `features` does not list the feature, before any read of the feature's API; route segment config (`dynamic`, `dynamicParams`, `revalidate`, `fetchCache`, `runtime`, `preferredRegion`, `maxDuration`) as plain literals; types. FORBIDDEN: `generateStaticParams` (it runs at build time, ungated), any other exported value, `export { ... }`, `export ... from`, `export * from`, `export default <expression>` (checked with the TypeScript compiler, `slice-rules.ts`). The first path segment is static, belongs to one slice only (the generator refuses two) and is not a shop page slug, a reserved slug (`lib/shop-pages.ts` `RESERVED_SLUGS`) or a segment of another route. |
| Enabled state | `GET /store/config` `features`, through the data cache: a switch shows within 60 s (`CATALOG_REVALIDATE_SECONDS`). While the API cannot be read and only the in-memory copy of the config is left (stale), a page and the sitemap refuse to decide (the error view, a failed sitemap); the header and footer use the stale copy (a link's page decides again), and with no copy at all show no feature link. |
| Manifest `_feature/feature.ts` | `export const feature: StorefrontFeature` (`src/features/types.ts`): `name` (equal to the folder's), `controls?` (the mounts of `_feature/controls.tsx`, `slots.md`, "Feature control mounts"; since PR 4 of the discounts plan, when `navigation` and `sitemap` became optional, absent meaning none), `navigation?: {placement: "header" \| "footer", labelKey, path}[]` (`/<segment>...` without the locale, query, fragment, whitespace, control characters or dot segments, whose first segment is one of the slice's own page segments; a label among its own messages), `sitemap?(context) => Promise<{path, lastModified?, locales?}[]>` (`context`: `{locale, data}`; `locales`: the storefront locales the page exists in, absent for every locale), `messages: {uk, en}`. It imports only types, storefront constants and its message files (it is loaded on every page). |
| Messages `_feature/messages/<locale>.json` | Flat keys under `features.<name>.` only, non-empty, the same keys in every locale, equal to the manifest's `messages`. Merged after the area files and before a fork's `messages-extra` and `messages-overrides` (a fork overrides them like any upstream text; a key outside the namespace or already present fails the build and every page). The release check of `next.config.ts` reads the same files. Server only (not sent to the browser), except that a page with a control mount sends the texts of the ENABLED slices with a control there, with the control (`slots.md`). |
| Registry | `scripts/generate-feature-registry.mjs` writes the git-ignored `src/features/registry.generated.ts` (each slice's folder name, its pages' first path segments, whether it has `_feature/controls.tsx`, and its manifest; written to a temporary file and renamed) and `src/features/controls.generated.tsx` (one lazy `import()` of each slice's `_feature/controls.tsx`) from the slices on disk (empty without one) before `dev`, `build`, `typecheck` and `test` of the storefront (so also in the Docker build and after a slice is deleted). `src/features/registry.ts` checks it at load. No other module imports a slice (these two only, dependency-cruiser; `src/features/slice-imports.spec.ts`); slices never import each other. |
| Data | `featureData(name).read(operation, call, read?)` (`runtime.server.ts`, `StoreData.featureRead`): the slice's own request (`call({baseUrl, fetch, options})` answers a `StoreResult`) with the catalog reads' timeout, data cache (tag `feature:<name>`, 60 s unless `read.revalidateSeconds`), logging and `StoreUnavailableError`, but never the in-memory last-good copy: an outage shows the error view instead of content the shop may have taken back. |
| Header and footer | The enabled features' links are appended (`docs/contracts/header-footer.md`, "Feature links"); none, and the markup is unchanged. |
| Sitemap | `/sitemap.xml` asks each enabled feature's `sitemap` and lists the pages after the shop pages, in every locale (a page with `locales`: in those, with alternates and `x-default` among them; `x-default` is the default locale when listed, else the first; a locale the storefront does not have fails the sitemap); every path follows the link rule above (its own pages only); a failed read fails the sitemap. Without any slice on disk the config is not read for it. |

**Admin feature slices (E8).** A feature's admin screens are one folder `apps/admin/src/features/<name>/` (`<name>` = the feature name in
`FEATURES_ENABLED`), found by `apps/admin/src/features/registry.ts` (`import.meta.glob("./*/feature.ts")`); no other admin code imports it
and slices never import each other (dependency-cruiser). Deleting the folder removes the screens, the entry and the messages.

| Part | Shape and rule |
|---|---|
| `feature.ts` | exports `feature: AdminFeatureManifest` (`apps/admin/src/features/manifest.ts`): `{name, routes, navigation, messages, discountSources?}`; imports nothing of the slice but small constants (it is in the entry chunk) |
| `discountSources` (optional, additive since discounts PR 5; extension point approved by the orchestrator 2026-12-01, AGENTS.md section 14) | `[{source, routeId, labelKey}]`: a feature that writes order discount snapshots names its `source` (unique, `^[a-z][a-z0-9_-]{0,31}$`), one of its routes whose path has exactly one parameter `:id`, and a label key under `features.<name>.`. While the feature is enabled and the role has the route's permission, the admin order detail's Discount panel links the snapshot's `sourceId` to that route (`apps/admin/src/features/discount-sources.ts`); otherwise, and with the slice deleted, the id is text |
| `routes[]` | `{id, path, permission, titleKey, load}`: `id` is `feature.<name>.<screen>`; `path` starts with `/features/<name>` (relative to `/admin-ui`); `permission` an admin permission or `authenticated` (never `public`); `load: () => import(...)` resolving to `{Component, messageFiles}` (`messageFiles`: `feature:<name>` and any core lazy file the screen reuses) |
| `navigation` | `{group, labelKey, routeId}`: `group` one of `catalog`, `storefront`, `sales`, `settings`, `help`; the entry is appended to that group and names one of the slice's routes |
| `messages` | `{uk, en}`, each `() => import("./messages/<locale>.json")` resolving to the messages; every key starts with `features.<name>.` and every value is a non-empty string; a fork overrides them in `apps/admin/src/messages-overrides/` |
| Gating | a slice's route and entry show only when `<name>` is in `GET /admin/config` `features` and the role has the route's permission; otherwise its address is "Page not found". Known limit: opening a slice's address (a deep link or a typed URL) while its feature is off still downloads that slice's screens chunk, because the router resolves a route's `lazy` module before the shell, which reads the config, renders; holding the route on that read would hold the first render of every page. Nothing of the feature is called or shown, and its messages are not loaded (they load only for an enabled feature) |
| Requests | `adminFeatureTransport` (`apps/admin/src/lib/api.ts`) with the slice's own `TransportOperation`s (`createTransport` of `@fluxkit/api-client`); never an addition to `@fluxkit/api-client`'s operation tables |

The rules are checked in development and by `apps/admin/src/features/registry.spec.ts` over every slice of the build; a production
build leaves the checks out. Details and the slice's reuse of admin code: `apps/admin/README.md`, "Feature slices".

## Pricing extension points (draft, discounts plan 4.1)

Price adjusters, transaction reads, discount usage and the cart extension (`docs/plans/2026-11-27-discounts.md`, sections 4.1, 6 and 7; PR 2
stage A1). A feature imports these names from `@fluxkit/api-kit` (never `@fluxkit/api-kit/internal`), the pure money types from
`@fluxkit/core`. Kept in this file because the documentation-file hook blocks creating `pricing.md`.

What exists today: the kit contracts, the API's adjuster registry, the host's one evaluation of a selection (`DiscountEvaluator`), the
host implementations of the read port and the use counts, `DISCOUNT_USAGE`, `DISCOUNT_ADMIN_WRITES`, `DISCOUNT_TARGETS`, `DISCOUNT_HISTORY`,
`CART_EXTENSION_PORT` (cart module), cart and shipping-option pricing with the selection (`docs/api/cart.md`, "Discount selection";
`docs/api/shipping.md`), the discounted placement of the checkout (the adjuster at `placement`, the use lock and counts, the snapshot
writer, the `discount.redeemed` and `discount.released` events; PR 2), its exact replay, every order reader (store, account, admin, mail,
export) and the core schema of migration 0028. The one adjuster in the template is the optional `coupons` feature (off by default,
`packages/features/coupons/README.md`). With no adjuster loaded (every default build) pricing is the identity and every response is
unchanged apart from zero discount fields.

**Price adjusters (`price-adjuster.ts`).**

| Name | Shape and rule |
|---|---|
| `@PriceAdjuster(metadata)` | Class decorator on ONE Nest provider listed in the `providers` of the feature's exported `featureModule` (not a submodule); at most one adjuster per feature. `metadata`: `{id, source, step: "discount", order}`. `id`: `^[a-z][a-z0-9_]{0,63}$`, unique in the app. `source`: the feature's `FEATURES_ENABLED` name, which must also match `^[a-z][a-z0-9_]{0,63}$` (so no `-`); it is the `source` of the feature's candidates and cart selections. `step`: only `discount`. `order`: a safe integer. Malformed metadata throws when the class is defined. |
| Discovery | At API startup, providers of LOADED features only. The start fails on malformed metadata, a provider that is not static (request-scoped, transient) or has no `evaluate`, a repeated `id`, a `source` that is not an enabled feature, a provider not declared directly in the `featureModule` of the feature its `source` names (a submodule of that feature, another feature or core), or a second adjuster for one `source`. Adjusters are ordered by `order`, then ASCII `id`. None: identity. |
| `PriceAdjusterPort` | `evaluate(request, context): Promise<PriceAdjusterResult>`. Returns facts only; never an amount the host would trust. |
| `PriceAdjusterRequest` | `{code, currency, customerId, lines, shipping}`: `code` normalized by the host (`normalizeDiscountCode` of core: ASCII trim and upper case, `^[A-Z0-9][A-Z0-9_-]{0,63}$`); `currency` a `SupportedCurrency`; `customerId` the signed-in customer or `null`; `lines` core `DiscountPricedLine[]` (variant, product, categories with ancestors, quantity, unit and compare-at amounts); `shipping` core `DiscountShippingFacts`. Use `customerId` for eligibility only; never store it. |
| `PriceAdjusterResult` | `{kind: "candidate", candidate, limits}` or `{kind: "unavailable"}`. `candidate`: core `DiscountCandidate` for exactly the request's `code` and the adjuster's `source`; the host re-validates it with `validateDiscountCandidate` and requires `definitionId` to be a UUID (lowercased by the host; a malformed one, or one for another code or source, is logged with the adjuster's id only and treated as unavailable). `limits`: `DiscountUsageLimits` `{totalUses, usesPerCustomer}`, positive safe integers or `null` (unlimited). Every refusal reaches the shopper as the same generic answer. One adjuster per source: the API refuses to start with a second adjuster for one `source`. |
| `PriceAdjusterContext` | `{purpose, read, now()}`, bound to one evaluation and expired when it returns. `purpose`: `preview` (cart, shipping options, the cart apply: reads only, no lock beyond the cart's own, no use reserved; a preview may also be asked INSIDE a placement transaction, when the checkout quotes the fresh option of a `409 shipping_changed` with a code (`CheckoutDiscounts.previewState`), and takes no lock there either) or `placement` (inside the checkout transaction; take the definition's parent row lock with `read`, `FOR UPDATE`, before reading its children). `now()`: the host clock; the first reading is fixed for the evaluation and, at placement, becomes the order's placement time, so read it only after the lock. An adjuster that never reads it: the host reads its clock right after the evaluation (still after the definition lock) and that is the placement time. No usage port: the host counts uses itself. |

Money is computed by core `evaluateDiscount` from the candidate, never by the feature. After the adjuster returned, the host applies, in
order: owner answer 4A as definition validity on EVERY evaluation (preview, apply, placement), whatever the benefit (`usesPerCustomer` set
and no signed-in customer: unavailable, so a guest never sees such a code as applied, pending or without benefit); core `evaluateDiscount`;
and, for a positive benefit only, the use limits: total uses first, then the customer's. In a preview the counts are plain reads without a
lock (advice for the shopper; a preview never waits for a placement). At placement the host first takes its own use lock of the definition,
`pg_advisory_xact_lock(hashtextextended('discount-use:' || source || ':' || definitionId, 0))`, and refuses to count outside READ COMMITTED,
so each count statement sees every use committed before the lock. Lock order, the same for a placement and an admin write: category tree
(shared) -> product rows -> variant rows -> the feature's definition key -> the feature's definition row -> the host's use lock -> inventory
and reservations -> snapshot inserts. A feature whose placements share-lock a definition row that admin writes lock `FOR UPDATE` takes a
fair key first (a transaction-scoped advisory lock: shared at placement, exclusive in the admin write): row locks have no fair queue, so a
stream of share lockers could starve an edit for ever; the advisory lock queues them behind a waiting edit (the coupons feature:
`'coupon-def:' || code`, PR 3 C2 review M1).

**Transaction reads (`transaction-read.ts`).** `TransactionReadPort.query` is a tagged template:
``await context.read.query`select id from coupon where code = ${code} for update` ``.

- A convention for trusted feature code shipped with the template, not a guarantee and not a sandbox for untrusted SQL. The host refuses,
  before the database sees it: a call that is not a real tagged-template literal (a frozen strings array with `raw`), a statement that does
  not start with `SELECT` (`FOR UPDATE` / `FOR SHARE` are allowed), `;`, `--` or `/* */` comments, `INTO` (`SELECT ... INTO` creates a
  table) and session advisory locks or unlocks (`pg_advisory_lock`, `pg_try_advisory_lock`, their `_shared` forms, `pg_advisory_unlock*`:
  they outlive the transaction on a pooled connection; the `pg_advisory_xact_lock` forms are allowed). The checks read the literal text, so
  the word `into` is refused anywhere in it.
- Forbidden by the contract but not detectable: `FOR UPDATE` / `FOR SHARE` on core tables, and functions with side effects such as
  `nextval`, `setval` and `set_config`.
- Each `${...}` is one bound parameter: a string, a finite number, a boolean, `null` or an array of strings (one array parameter, so
  `= any(${ids}::uuid[])` works). Never interpolated.
- Rows: `readonly TransactionReadRow[]`, frozen `{column: value}` records as the driver returns them (`bigint` as a decimal string); decode
  and validate them in the feature.
- Runs in the host's transaction: reads see its uncommitted writes; a lock lasts until that transaction ends. No begin, commit, rollback,
  savepoint or handle. Calls after the evaluation ended reject.
- Address the feature's own tables only; core data comes through dedicated ports.

**Discount usage (`discount-usage.ts`; `DISCOUNT_USAGE` deprecated since discounts PR 3, 2026-12-01).** New code reads use facts with `limitFacts` of the `DISCOUNT_ADMIN_WRITES` scope below (same facts, in the admin write's own transaction, no second connection); `DISCOUNT_USAGE` stays for compatibility until a major release and is not recommended for admin limit edits. Read-only; malformed ids reject before any statement; the port returns no customer ids. One use
is one `order_discount` snapshot of the definition whose order is not an unpaid cancellation or expiry: `NOT (status IN ('cancelled','expired')
AND paid_at IS NULL)` (owner answer 1A; paid cancellations and refunds keep the use).

| Name | Shape and rule |
|---|---|
| `DISCOUNT_USAGE` (deprecated) | `@Inject(DISCOUNT_USAGE) usage: DiscountUsageReader`, provided by the API's global pricing module. Use the `DISCOUNT_ADMIN_WRITES` scope's `limitFacts` instead. |
| `DiscountUsageReader.limitFacts(source, definitionId)` | `{totalUses, maxUsesByOneCustomer}` (`DiscountLimitFacts`) (deprecated; a limit must not go below them); guests count toward `totalUses` only. Runs on its OWN connection, a second pool connection while the caller's admin transaction holds one (waited for at most 5 s, then a clear error; size the pool for it): a short READ COMMITTED transaction that takes the host's use lock of the definition, reads both facts in one statement and commits. A caller that still uses it must hold the definition's parent lock in its admin transaction: every placement takes that parent lock before it counts and inserts, so no new use can commit until the edit commits; a concurrent release (unpaid cancellation or expiry) can only lower the facts, which makes the check conservative, never wrong. |

**Discount admin writes (`discount-admin-writes.ts`, discounts plan 4.1 and 6.2; additive, discounts PR 3 decision (e)).** The HOST owns the
transaction of a feature's admin write of a discount definition; the feature never hands the host a transaction of its own (plan 4.1). One
connection for the whole write: target locks, the feature's own rows and the use facts.

| Name | Shape and rule |
|---|---|
| `DISCOUNT_ADMIN_WRITES` | `@Inject(DISCOUNT_ADMIN_WRITES) writes: DiscountAdminWritesPort`, provided by the API's global pricing module. |
| `run(work)` | Opens one READ COMMITTED transaction, calls `work(scope)`, commits when it resolves, rolls back and rethrows the error unchanged when it rejects. |
| `scope.database` | The open transaction as the same kind of handle as `FEATURE_DATABASE` (typed `unknown`; declare it as `NodePgDatabase`). Your own tables and your own definition key and row locks only; no begin, commit, rollback or nested transaction. It expires with the scope: behind a proxy, every member read, method call or member write on it (and on a query builder or promise one of its methods returned) throws once `work` has settled, so a kept handle or a query built inside `work` never runs on the connection after the transaction ended. |
| `scope.lockTargets(kind, ids)` | At most `DISCOUNT_TARGETS_LOCK_MAX` (100) ids: which exist, with the placement's locks held until the transaction ends: `category` takes the shared category-tree lock (a category write takes it exclusively), `product` and `variant` lock the existing rows `FOR SHARE` in id order, so a target found here cannot be deleted before your write commits. Call it BEFORE your definition key and row locks, never after. |
| `scope.limitFacts(source, definitionId)` | The use facts for an admin limit edit (`DiscountLimitFacts`; replaces the deprecated `DISCOUNT_USAGE`), counted in THIS transaction after the host's use lock (held until it ends). Call it while you hold your definition row lock: no new use commits before your write does; a concurrent release can only lower the facts (a conservative check). |
| Expiry, input | The scope expires when `work` settles, resolved or rejected (a later `lockTargets` or `limitFacts` rejects; a later use of `database` throws). Malformed input (a kind other than `category`, `product`, `variant`, an id that is not a UUID, too many ids, a malformed source or definition id) rejects with a `RangeError` before any statement. |

**Discount targets (`discount-targets.ts`, discounts plan 3 "Targets"; additive, discounts PR 3).** A feature stores target UUIDs without a
catalog foreign key; it checks them in an admin write with `lockTargets` above and marks the removed ones on read here; it never reads
`category`, `product` or `variant` itself. Answers: the existing ids, lower case, sorted, deduplicated (an id not in the answer does not
exist). Malformed input rejects with a `RangeError` before any statement.

| Name | Shape and rule |
|---|---|
| `DISCOUNT_TARGETS` | `@Inject(DISCOUNT_TARGETS) targets: DiscountTargetsPort`, provided by the API's global pricing module. |
| `findExisting(kind, ids)` | At most `DISCOUNT_TARGETS_FIND_MAX` (10 000) ids, a plain read on the API's pool without a lock: for marking removed targets when a definition is shown. |

**Discount history (`discount-history.ts`, discounts plan 9; additive, discounts PR 3).** A feature's admin reads of its definitions' orders from
core order history (`order_discount` with its orders, payments and refunds). Read-only; no contact, email or customer id leaves the port. A
use state is `held` (awaiting payment), `released` (an unpaid cancellation or expiry) or `paid` (it keeps its use when cancelled or refunded
later); uses = `held` + `paid` (owner answer 1A). Periods are half-open UTC `[from, to)` on the snapshot's time, `from < to`, at most
`DISCOUNT_HISTORY_MAX_DAYS` (366) days. Malformed input rejects with a `RangeError` before any statement.

| Name | Shape and rule |
|---|---|
| `DISCOUNT_HISTORY` | `@Inject(DISCOUNT_HISTORY) history: DiscountHistoryReader`, provided by the API's global pricing module. |
| `uses({source, definitionId, period?, limit, offset})` | `{items: [{orderId, orderNumber, placedAt, orderStatus, state, revision, currency, merchandiseSavings, shippingSavings, savings}], total}`, newest snapshot first (then id); `limit` 1 to `DISCOUNT_USES_MAX_LIMIT` (100), `offset` 0 to `DISCOUNT_USES_MAX_OFFSET` (10 000). Amounts are safe integers (each at most 10^12). On the pool. |
| `report({source, period})` | `{asOf, from, to, rows: [{definitionId, currency, placements, uses, held, released, paid, grantedSavings, paidSavings}], refunds: [{definitionId, currency, refunded, external}]}` in ONE read-only REPEATABLE READ transaction on a connection of its own (`asOf`: that snapshot's time). Every count and amount is an exact base-10 integer STRING (never a JS number: sums can pass 2^53). `grantedSavings`: savings of the uses; `paidSavings`: of the paid orders; refunds never lower them. `refunds`: money returned on the succeeded payments of the same orders, NOT attributed to the discount or a line: `refunded` our succeeded refunds, `external` what the stored final amount shows returned outside the shop beyond our active refunds. |

**Cart extension (`cart-extension.ts`).** Provided by the API's cart module (global; `apps/api/src/cart/cart-extension.service.ts`). Put
the feature's route under `/store/cart/` (for example `PUT`/`DELETE /store/cart/coupon`): the store CSRF guard covers every `/store` write and
the cart's `no-store` middleware covers `/store/cart/*`, errors included. Behaviour in `docs/api/cart.md`, "Discount selection".

| Name | Shape and rule |
|---|---|
| `CART_EXTENSION_PORT` | `@Inject(CART_EXTENSION_PORT) cart: CartExtensionPort`. |
| `CartExtensionCall` | `{request, response, locale?}`: the route's `@Req()` and `@Res({passthrough: true})`, passed through unread; the host resolves the owner (session cookie, else cart cookie) and applies its cookie decision. No cart or customer id from the client. |
| `applyDiscount(call, {source, code})` | Selects `code` (as typed; the host normalizes it: ASCII trim and upper case) of `source` on the EXISTING live cart under its row lock and answers the repriced cart (`CartExtensionCart`, the body of `GET /store/cart`). The host prices the selection as a preview and stores it only when it is usable (`applied`, `pending_shipping`, `no_benefit`). One selection per cart: success replaces the previous one atomically, a failure keeps it. The code already selected answers the cart unchanged. Never creates a cart. |
| `removeDiscount(call, source)` | Removes the selection of `source`; none, or one of another source, stays as it is (idempotent). Answers the repriced cart. |
| Errors | `ProblemException`s of the host: `400 validation_failed` (malformed code, `errors[0].path` `code`), `404 not_found` (no live cart), `409 discount_unavailable` (one generic answer: the code is unknown or not usable for this cart, or the host refuses a `source` with no registered price adjuster). `429 too_many_requests` with `Retry-After`: the host counts every call in two named windows per change: per client address before it resolves the owner (apply `couponApply`, remove `couponRemove`), then per resolved cart owner (customer id, else the guest cart token: `couponApplyCart`, `couponRemoveCart`; `docs/api/cart.md`). A `call` without the route's request and response is a programming error (`TypeError`), and so is a route whose path is not under `/store/cart` in any letter case (an `Error`: CSRF and `no-store` depend on that mount point). |

**Core discount history (migration 0028).** What a placement with a positive benefit writes (single writer
`apps/api/src/pricing/discount-snapshot.writer.ts`; a direct SQL writer is responsible for the same reconciliation, no deferred trigger
enforces it):

| Table, column | Rule |
|---|---|
| `cart.discount_selection` | NULL or exactly `{v: 1, source, code}` (normalized code, core `CODE_PATTERN` source). No feature foreign key; goes with the cart. |
| `order_item.discount_amount` | Savings allocated to the line, `0..line_total`; the line stays gross. Default 0 (orders placed before 0028: allocation unavailable). |
| `order_shipping.discount_amount` | Savings on the shop charge, `0..amount`; the charge stays gross. Default 0. |
| `order_adjustment` | Exactly one negative `discount` adjustment per snapshot, `included_in_price = false`, `code` and `source` of the snapshot, amount `-(merchandise + shipping)`; `sales_order.discount_total` equals the order's discount adjustments. |
| `order_discount` | One immutable row per order (UNIQUE `order_id`, order RESTRICT; UPDATE, DELETE and TRUNCATE refused): `adjustment_id` (same order, composite foreign key), `source`, `source_id` (no feature foreign key), `revision > 0`, `code`, `type` (`percentage` with `basis_points` 1..10 000, `fixed` with `configured_amount` and savings at most it, `free_shipping`), `currency`, `merchandise_amount`, `shipping_amount` (merchandise savings for percentage and fixed, shipping savings for free shipping; total 1..10^12), `created_at`. |

The history needs no catalog or feature row, so it survives a disabled or deleted feature. The down migration refuses while a snapshot or a
nonzero allocation exists.

## Admin text overrides (draft, PR-I2b)

`apps/admin/src/messages-overrides/uk.json` and `apps/admin/src/messages-overrides/en.json` are fork-owned (upstream ships `{}` and never
edits them): flat key -> text, applied last over the admin's message files, eager and lazy (`apps/admin/src/messages/overrides.ts`), as the
storefront's `src/messages-overrides`. A key no message file has, or a value that is not a non-empty string, fails `vite build`, `vite dev`
and `pnpm --filter @fluxkit/admin test`. Contract: the files' location and shape; the message keys themselves are not contract (a renamed
key fails the fork's build, naming it). The admin's name is `app.name` and `app.documentTitle` there (`apps/admin/README.md`).

## Contract files in the template and in a client fork

`check:docs` (`scripts/check-docs.mjs`, CI job `docs`) fails a PR that changes a storefront contract file without a change under
`docs/contracts/`: `apps/storefront/src/config/{brand,catalog,header,footer,slots,custom-sections,home}.ts(x)`,
`apps/storefront/src/components/cards/{custom,types}.ts(x)` and `apps/storefront/src/lib/{custom-sections,slots}.ts(x)`. The rule is
for the template, where such a change may change a contract.

A client fork fills the config files among them itself (`docs/customization.md`), which changes no contract. It marks itself with
an empty file `.fluxkit-fork` at the repository root (checked in, no environment variable), in a commit or PR of its own. The check reads
the marker from the PR's BASE ref, so no PR relaxes its own check; a tree with both the marker and the upstream-only spec below fails.
With the marker in the base, the config files
(`config/*.ts(x)` above and `components/cards/custom.ts`) are left out of the rule; the files that define the contract
(`components/cards/types.ts`, `lib/custom-sections.ts`, `lib/slots.ts`) keep it. The template never contains the marker:
`apps/storefront/src/fork-marker.upstream.spec.ts` (upstream-only, deleted by the fork in the same step) fails if it does.

The additive `PaymentProviderPort.createPayment` third argument (`PaymentCreateFence`) is optional; omitted callers preserve the two-argument behavior. A reference-create caller supplies its complete synchronous authority gate and API-owned timeout margin. `PaymentProviderContractScenario.createFence` exercises both successful and aborted creates. Reference lookup alone does not promise conclusive absence: only trusted authenticated evidence may use the bounded `reference_absent_authenticated` result code, never generic not-found/404/1127. WayForPay does not emit that code before S1.
