# Saved delivery addresses for signed-in customers

Status: APPROVED by the orchestrator 2026-12-03 (v2, including the checkbox push-back: `checkout.saveAddressDefaultChecked` is false in the template and NOT turned on in the Heisenberg Ice overlay until the owner decides; admin read-only view is a follow-up). Red zone: new table and
migration, new API, personal data, a new checkout body member and a write inside the checkout transaction.
Branch `feature/saved-addresses`. Numbers free on `origin/main` at `842291fa`: migration `0034`, ADR `0069`, personal-data row `D27`.

## Goal

Owner (relayed by the orchestrator, 2026-12-03): a signed-in customer's delivery data is kept and reused. Orders already keep their own
address snapshot; what is missing is an editable per-customer address book that checkout can fill from.

- An address book per customer: several entries, exactly one default (when the book is not empty).
- An entry is saved when an order is placed (checkbox "Зберегти адресу"); saving the same entry again deduplicates.
- Checkout prefills the fitting entry and offers the other fitting entries in a compact list in the Delivery section.
- Account page "Мої адреси": list, add, edit, delete, set the default; Nova Post entries use the checkout's city and branch pickers.

Guests keep today's checkout draft. Out of scope: guest address memory, address autocomplete, admin editing, the admin read-only view (Risks).

## Decisions for the orchestrator

1. **Checkbox default (push-back on decision 3).** Keeping a delivery address for future orders is a purpose separate from delivering this
   order, so neither "contract" nor a pre-ticked box (not valid consent: GDPR art. 4(11), recital 32, CJEU Planet49) settles it, and the
   template has no documented legitimate-interest balancing. Proposal: one storefront config value `checkout.saveAddressDefaultChecked`
   (`apps/storefront/src/config/checkout.ts`, contract `docs/contracts/checkout-config.md`), **`false` in the template**; a client that
   documents its basis (purpose, retention, objection by deleting the entry) sets it to `true` in its overlay. The box text names the purpose
   ("Зберегти адресу в акаунті для наступних замовлень"), and the privacy notice placeholder gains a paragraph. If you and the owner prefer
   `true` as the template default, it is the same code with the other value; say which.
   **Outcome (2026-12-03)**: template default `false`. Owner for Heisenberg Ice: "Yes, tick it". The value lives in its own file
   `apps/storefront/src/config/checkout-preferences.ts` (`checkoutPreferences.saveAddressDefaultChecked`), added to the overlay's replaceable
   list in `scripts/client-apply.mjs` (one new allow-list entry); `clients/heisenberg-ice/` replaces it with `true` and records the decision in its README.
2. **Core, no flag (decision 8 confirmed by the Architect).** See "Scope".

## Existing functionality found

- **Address shape and rules**: core `Address` / `validateAddress` (`packages/core/src/orders/contact.ts`); API body `addressInput`
  (`apps/api/src/orders/orders.schemas.ts`); stored as `sales_order.shipping_address jsonb`. The storefront form (`lib/checkout-form.ts`,
  `config/checkout.ts`, `checkout-address-fields.tsx`) sends only the configured place fields and never the `recipient*` fields (the order's
  contact is the recipient). `validateAddress` rejects a sent blank string.
- **Pickup point**: the body sends only `shipping.pickupPointRef`; `ShippingCheckoutService.prepare` resolves it BEFORE the transaction
  (`ShippingDirectoryService.resolvePickupPoint`: `found` / `unknown` / `unavailable`, stale-cache fallback); the writer stores
  `order_shipping.destination = {providerRef, number, kind, cityRef, cityName, description}`. Errors: `400 unknown_pickup_point`
  (`shipping.pickupPointRef`), `503 shipping_provider_unavailable`. `ShippingStoreModule` exports only `ShippingCheckoutService`.
  `/store/shipping/options` is cart-based (empty or digital cart: `[]`). Storefront picker: `PickupPointFields` in `delivery-section.tsx`.
- **Checkout transaction**: `CheckoutService.place` (`checkout.service.ts`): a signed-in owner's customer row is the FIRST lock
  (`FOR KEY SHARE`, line ~349), then cart, then catalog; `CheckoutOrderWriter.persist` writes order, stock and shipping. Fingerprint
  `checkout-fingerprint.ts` with golden digests in its spec and v3 optional members; the storefront hashes the whole body for its attempt key
  (`lib/checkout-attempt.ts`).
- **Account API**: `account.controller.ts` (`me`), `account-data.controller.ts`; customer-keyed limits are counted by their service
  (`RATE_LIMIT_SUBJECTS` subject `account`, precedent `personal-data-export.service.ts`).
- **Privacy**: inventory `tables-customer.ts` (children of `customer` use the `cascade` action, e.g. `customer_session`); export v1 forbids
  `providerRef`, `*Id` keys and hashes at any depth (`packages/core/src/privacy/export.ts`), checked at runtime by the export service; erasure
  locks then deletes the `customer` row (`privacy-erasure.service.ts`).
- **Storefront account**: nav from `accountLinks` (`apps/storefront/src/layout/navigation.ts`), `account-*.tsx`, `account-store.ts`.
- **E2E**: `shipping-checkout.e2e.ts` drives a pickup method with the fake shipping provider; `customer-account.e2e.ts` the account.

## Scope: core (customers), no feature flag

Customers, checkout and privacy are core, and the book takes part in all three. **Cost of core**: every installation gets the migration, four
routes and their privacy upkeep, including digital-only shops (they simply never save an entry). **Cost of a feature package**: a
transactional "after order placed" extension point in checkout and a "delivery prefill" slot in the Delivery section (two new public
contracts with one user), a feature migration, `on`/`off`/`deleted` matrix legs, and a way to export and erase entries already stored after the
flag is turned off (feature inventory registration covers classification only, ADR 0049). Recommendation (Architect agrees): core.

## Data model: migration `0034_customer_address`

```sql
CREATE TABLE customer_address (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id   uuid NOT NULL REFERENCES customer(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('address', 'pickup_point')),
  is_default    boolean NOT NULL DEFAULT false,
  dedup_key     text NOT NULL CHECK (dedup_key ~ '^[0-9a-f]{64}$'),
  address       jsonb,   -- kind 'address': {countryCode, region?, city, postalCode?, line1, line2?}
  provider_code text,    -- kind 'pickup_point'
  pickup_point  jsonb,   -- kind 'pickup_point': {providerRef, number, kind, cityRef, cityName, description, countryCode}
  last_used_at  timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (provider_code IS NULL OR provider_code ~ '<PROVIDER_CODE_PATTERN from packages/core/src/shipping/limits.ts>'),
  CHECK (
    (kind = 'address' AND provider_code IS NULL AND pickup_point IS NULL AND address IS NOT NULL
      AND jsonb_typeof(address) = 'object'
      AND jsonb_typeof(address->'countryCode') = 'string' AND jsonb_typeof(address->'city') = 'string'
      AND jsonb_typeof(address->'line1') = 'string')
    OR
    (kind = 'pickup_point' AND address IS NULL AND provider_code IS NOT NULL AND pickup_point IS NOT NULL
      AND jsonb_typeof(pickup_point) = 'object'
      AND jsonb_typeof(pickup_point->'providerRef') = 'string' AND jsonb_typeof(pickup_point->'cityRef') = 'string'
      AND jsonb_typeof(pickup_point->'cityName') = 'string' AND jsonb_typeof(pickup_point->'description') = 'string'))
);
CREATE UNIQUE INDEX customer_address_customer_dedup_key ON customer_address (customer_id, dedup_key);
CREATE UNIQUE INDEX customer_address_one_default ON customer_address (customer_id) WHERE is_default;
```

- `jsonb` payloads, matching the order snapshots (small, validated in core, read as a unit); the CHECKs pin the identifying keys and types.
- **The book holds the place, not the person**: the `address` payload has no `recipient*` fields (the checkout form never sends them; a
  checkout save from another API client drops them for the book entry; the account API refuses them). This keeps entries free of other
  people's names and phones and makes the checkout and account shapes identical.
- Drizzle schema in `apps/api/src/database/schema/customers.ts`; generated snapshot and journal kept.
- **Down** `0034_customer_address.down.sql` (hand-written, pattern of `0030`): `BEGIN`, `LOCK TABLE customer_address IN ACCESS EXCLUSIVE MODE`,
  REFUSE with a clear message while any row exists (never drops customers' saved data silently), `DROP TABLE`, delete the journal row by the exact
  `created_at` = `when`, `COMMIT`. New `customer-address-migration.spec.ts`: empty up/down/up/down, populated refusal, cascade on customer
  delete, both CHECKs and the one-default index. The 18 database specs that pin `0033_customer_optional_names` (latest tag, CLI output,
  down chain) get 0034.
- **Limit** `MAX_SAVED_ADDRESSES = 20` (core constant).

## Core rules (`packages/core/src/customers/saved-address.ts`, pure, TDD)

- `parseSavedAddressPayload`: kind `address` reuses `validateAddress` on the place fields (same field paths and codes as checkout; recipient
  fields refused); blank optional fields are dropped by the API schema before validation, so blank and omitted are one value.
- `savedAddressIdentity(entry)`: the bytes that are hashed: a kind-tagged JSON array. Address: `["address", countryCode, region, city,
  postalCode, line1, line2]`, each compared value NFC-normalized, trimmed, inner whitespace collapsed, case-folded, absent = `""` (the
  stored display text keeps the shopper's spelling). Pickup: `["pickup_point", providerCode, providerRef]`, exact (case-sensitive). The API
  hashes with the injected SHA-256 (the `Sha256Hex` port pattern of `packages/core/src/payments/keys.ts`); core stays crypto-free. Pinned
  vectors: Unicode forms, whitespace, embedded separators/quotes, different `line2`, renamed branch = same identity.
- `entryFitsMethod(entry, method)`: `address` entry ↔ method kind `address` whose countries include the entry's `countryCode`;
  `pickup_point` entry ↔ method kind `pickup_point` of the same `providerCode` whose countries include the point's country. `store_pickup`: none.
- `orderBook(entries)`: default first, then `last_used_at` desc, `created_at` desc, `id` desc (deterministic). `nextDefaultAfterDelete` = the
  first of the remaining in that order.

## Saving at checkout

- **Body**: `saveAddress?: boolean`, omitted = `false` (additive, MINOR). **Guests**: ignored before hashing and before writing (a session that
  expired mid-checkout is not refused for this flag; it may still fail for its own reasons, e.g. a missing guest email, as today).
- **When saved**: only for a signed-in owner with `saveAddress: true` and an order that ships physical goods:
  - method kind `address`, or a physical order in a shop with no active method (address-only checkout): the validated `shippingAddress`
    place fields as kind `address`;
  - method kind `pickup_point`: the point resolved before the transaction (the same object written to `order_shipping.destination`, plus its
    country);
  - never for digital-only orders (even with an explicit address), `store_pickup`, or no shipping.
- **Lock order**: when the save is effective, the FIRST lock (the existing customer-lock site) is `FOR NO KEY UPDATE` instead of
  `FOR KEY SHARE`; nothing else in the order changes. All address-book writes (POST, PATCH, DELETE, set default) take the same customer
  `FOR NO KEY UPDATE` lock first, before any address row. Erasure already locks the customer row `FOR UPDATE` first. One lock order everywhere:
  customer → (cart → catalog) → address rows.
- **Where**: `CheckoutOrderWriter.persist`, after the shipping row succeeds, through `SavedAddressesRepository.rememberInTransaction(tx, …)`
  with the writer's validated decision. Any later failure rolls the entry back with the order. Pricing, payment selection, idempotent replay
  (a replay returns the stored order and writes nothing) are unchanged.
- **Upsert under the lock**: find by `(customer_id, dedup_key)` first: an existing entry gets `last_used_at = now()` (and refreshed point
  texts) even when the book is full. A new entry is inserted only below the limit; the first entry of a book becomes the default; later saves
  never move the default.
- **Book full**: the order is placed, nothing is written, the API logs `saved_address_limit` with customer and order ids only. The storefront
  disables the box at the limit with the hint "Адресна книга заповнена" (from the list it loaded). Accepted edge: another tab fills the book
  between page load and "Place order"; the order still succeeds and the entry is simply not added (no checkout response change, so replays
  stay byte-equal).
- **Fingerprint**: `saveAddress` is destructured out of the legacy members and added to the v3 optional members only when it is effective
  (signed-in and `true`); omitted, `false` and a guest's `true` keep every existing v2/v3 digest (golden digests stay). A signed-in toggle is a
  different request (`idempotency_key_reused` on the same key), and the storefront derives a new key when the body changes, as today. The box
  state is part of the checkout draft, so a reload or language switch after an ambiguous response resends the same body.

## API (`docs/api/customers.md`, OpenAPI, `packages/api-client`)

All `@CustomerAuthenticated()`, CSRF as the other account writes, `Cache-Control: no-store` on every response. `{id}` validated as a UUID.
Ownership in every query (`customer_id = principal`); foreign or unknown id: `404 not_found`. `z.strictObject` bodies; content judged by core.

| Route | Purpose | Body | Response | Errors |
|---|---|---|---|---|
| `GET /store/account/addresses` | The book (ordered as above) and what can be added | – | `{items: SavedAddress[], limit: 20, pickupProviders: [{code, title}]}` | 401 |
| `POST /store/account/addresses` | Add | `{kind:"address", address}` or `{kind:"pickup_point", providerCode, pickupPointRef}`; optional `isDefault: true` | `201 SavedAddress` | 400, 401, 403 CSRF, 409 `saved_address_duplicate` (with the existing id), 409 `saved_address_limit`, 400 `unknown_pickup_point`, 400 `shipping_provider_not_offered`, 503 `shipping_provider_unavailable`, 429 |
| `PATCH /store/account/addresses/{id}` | Edit the payload (kind fixed) and/or make default | `{address}` / `{providerCode, pickupPointRef}` and/or `isDefault: true`; empty body, mixed kind, `isDefault: false` refused | `200 SavedAddress` | 400, 401, 403, 404, 409 `saved_address_duplicate`, the pickup errors above, 429 |
| `DELETE /store/account/addresses/{id}` | Delete; the default moves per `nextDefaultAfterDelete` | – | `204` | 401, 403, 404, 429 |

- `SavedAddress`: `{id, kind, isDefault, address | null, pickupPoint: {providerCode, providerRef, number, kind, cityRef, cityName, description, countryCode} | null, lastUsedAt, createdAt}`.
- `pickupProviders`: providers of active `pickup_point` methods whose provider is loaded, cart-independent, with the localized method or
  provider title. An account form offers "Nova Post branch" only from this list.
- **Pickup resolution** for POST/PATCH: a narrow `PickupPointResolver` exported from `ShippingStoreModule` (wrapping
  `ShippingDirectoryService.resolvePickupPoint`, ordinary priority, not the checkout's reserved slot). Order: for PATCH, the ownership read
  first (404 before any carrier I/O); then resolve outside every lock; then the write transaction rechecks ownership and that the provider is
  still offered. The city is taken from the resolved point (the body has no `cityRef`; the picker's city only narrows the lookup). Outcomes:
  `found` → write; `unknown` → `400 unknown_pickup_point` (`pickupPointRef`); `unavailable` (and no stale cache) → `503
  shipping_provider_unavailable`; provider not offered → `400 shipping_provider_not_offered` (`providerCode`; a new error code). A default-only PATCH does not
  re-resolve (a closed branch can still be made default or deleted).
- **Rate limit**: writes counted per customer by the service (subject `account`, key = customer id, like the export), name
  `accountAddressWrite`, internal default 30 per 10 minutes; `429` with `Retry-After`. Tests: two customers on one IP are counted apart; one
  customer across IPs shares one budget.
- **Export** (self-service and admin): a separate projection, section `addresses`: `[{kind, isDefault, address | pickupPoint: {providerCode,
  number, kind, cityName, description}, lastUsedAt, createdAt}]` (no ids, no `providerRef`/`cityRef`, no hash; passes the v1 scanner);
  `addresses: []` for a subject without an account. `docs/contracts/personal-data-export.md`, `docs/api/privacy.md`.
- **Erasure**: the entries go with the customer row (cascade); the erasure result gains `savedAddressesDeleted`, counted under the
  customer lock before the delete.

## Personal data

- Inventory `tables-customer.ts`, row **D27** "Saved delivery addresses": `address`, `pickup_point` personal (a home address and a habitual
  branch locate a person); `id`, `customer_id`, `kind`, `provider_code`, `is_default`, `last_used_at`, `created_at`, `updated_at`, `dedup_key`
  pseudonymous; export included except `id`, `customer_id`, `dedup_key`; erasure action `cascade` for every column. Generated
  `docs/privacy/data-inventory.md` regenerated; `ropa-template.md` gets D27 with the purpose "address book for future orders", retention "until
  the customer deletes the entry or the account", and the basis left for the client (Decision 1).
- No address in logs, events, error codes or URLs; ids are UUIDs.

## Storefront

- **Extraction first** (after rebasing onto the city-chips and auto-redirect PRs): `PickupPointFields` moves out of `delivery-section.tsx` into
  `pickup-point-fields.tsx` unchanged (keeps its provider-scoped lookup state), one behaviour-free commit.
- **Checkout** (`delivery-section.tsx`, `checkout-page.tsx`, `lib/checkout-form.ts`, new pure `lib/saved-addresses.ts`):
  - Signed in: load the book with the checkout data. Failure or sign-out: no prefill, checkout as today. A response that arrives after the
    shopper edited a delivery field, chose "Нова адреса", switched method/provider or signed out is discarded.
  - Prefill only "untouched" delivery fields: a field counts as untouched when it holds the initial value (the preset country counts as
    untouched) and no draft restored it; the draft always wins. Entry choice: the default if it fits the method, else the first fitting entry in
    book order. Applying an entry is ONE form update that sets its fields and clears the optional fields the previous entry set.
  - "Збережені адреси": a radio group of the fitting entries plus "Нова адреса", above the fields; keyboard-operable (arrow keys), labelled;
    editing a field after choosing an entry switches to "Нова адреса". Hidden when nothing fits.
  - The box (Decision 1 default) under the fields for signed-in shoppers; hidden for guests, `store_pickup` and digital carts; disabled with a
    hint at the limit; kept in the draft; sent as `saveAddress`.
- **Account** `/[locale]/account/addresses` ("Мої адреси", added to `accountLinks`): list with a "За замовчуванням" badge; "Редагувати",
  "Видалити" (confirm), "Зробити основною"; "Додати адресу" with the kind choice (courier address; a branch of each `pickupProviders` entry,
  localized labels). Forms reuse `CheckoutAddressFields` and `PickupPointFields`. Empty, loading, error, limit states. Tokens only, no new
  tokens; strings in `messages/{uk,en}`.

## Contracts and docs

- Additive (MINOR): the four routes; checkout `saveAddress`; export section `addresses`; erasure result member; storefront config value.
  `docs/contracts/api.md`, `personal-data-export.md`, `checkout-config.md`; `docs/api/customers.md`, `orders.md`, `privacy.md`;
  `docs/api/openapi.json` regenerated (`pnpm openapi:export`); `packages/api-client` operations, types and shape fixtures.
- ADR `0069-saved-customer-addresses.md` (core vs feature, place-only payload, save in the writer, lock order, dedup identity, one default with
  ordered fallback, checkbox default and basis). `docs/files/{api,core,storefront,api-client}.md`; `CHANGELOG.md`; `docs/HANDOFF.md`.
- No seeds (e2e creates its own data).

## Tests and verification

- Core (TDD): identity vectors, validation (recipient refused, blanks), fit rules (country, provider), ordering and next default.
- API integration (real Postgres): CRUD; owner checks (B gets 404 on A's id for PATCH and DELETE before any carrier call; A's list never
  shows B's); 401; strict bodies (unknown field, empty, mixed kind, `isDefault: false`, bad UUID); duplicate; limit 19→20, 21st refused,
  duplicate at 20 reused; default invariant (first is default; set-default moves it; delete promotes per order; concurrent first inserts and
  concurrent set-default leave exactly one); pickup outcomes (found, unknown, unavailable, not offered, default-only PATCH of a closed branch);
  rate limit per customer.
- Checkout integration: save for courier, pickup and physical no-method; skip for digital, store pickup, guest `true`; dedup on the second
  order (one row, `last_used_at` moved); book full (order placed, nothing written); forced failure after the save rolls it back; replay after
  the entry was deleted writes nothing; golden fingerprints unchanged; signed-in toggle → `idempotency_key_reused`; two-connection tests:
  checkout vs CRUD and checkout vs erasure (no deadlock, serialized).
- Export section shape (scanner passes), erasure count, inventory specs, migration spec.
- Storefront unit: untouched detection, draft precedence, entry application/clearing, late-response discard, box visibility and draft.
- E2E (storefront): courier save then prefill on the next order; Nova Post (fake provider) save then prefill; account add, edit (pickers),
  set default, delete; keyboard pass over the radio group. Existing specs: checkout-sections, phone-field, guest-purchase, cash-on-delivery,
  payment-choice, customer-account, shipping-checkout. `scripts/visual-compare.sh origin/main`.
- Full local gate: `pnpm lint`, `format:check`, `typecheck`, `check:boundaries`, `check:env`, `check:docs`, schema drift, `pnpm test`,
  `pnpm test:e2e`, OpenAPI freshness.

## Roles

Plan: Claude. Architect review: Codex (`gpt-6.2-astra`, high). Developer: Codex. QA: an independent Codex run on a different model.
The Codex sandbox cannot reach the local Postgres/Redis/Meilisearch (seen before), so Claude runs the service-backed tests, e2e and the visual
comparison and feeds failures back to the Developer.

## Risks

- **Concurrent checkout edits** (city chips, auto-redirect): rebase first; the extraction commit is behaviour-free.
- **One default across kinds**: a customer whose default is a branch gets the first fitting address for courier. One default per kind was
  rejected for now (two badges, two meanings); the ordered fallback covers it.
- **Stale branch**: checkout answers `unknown_pickup_point` as today; the entry stays until the customer edits or deletes it.
- **Admin read-only view**: left out (admin API view, inventory note, admin e2e); a small follow-up PR if wanted.
- **Size**: a large PR (migration, API, checkout, account page, e2e). Commits are split by layer for review.

## Architect review (Codex `gpt-6.2-astra`, high, 2026-12-03): verdict "rework" on v1, all findings taken into v2

1. Blocker, export would fail the v1 scanner → separate export projection, `cascade` classification, `kind` classified, count under lock.
2. Blocker, no basis for default-on retention → Decision 1 (template default unchecked, client config to turn on with a documented basis).
3. Major, lock upgrade → customer `NO KEY UPDATE` at the existing first lock site; same parent lock first in CRUD; save in the writer.
4. Major, fingerprint → v3 optional member only when effective; guests ignored before hashing; box kept in the draft.
5. Major, invariants → stricter CHECKs, duplicate before limit, deterministic tie-breaker, defined full-book outcome.
6. Major, pickup in the account → `pickupProviders` in GET, exported narrow resolver, city from the resolved point, explicit outcomes.
7. Major, prefill → untouched-field rule, country fit, one-update application, late-response discard, place-only payload (no recipients).
8. Major, no-method orders → save only physical shipments; digital and store pickup skipped; baseline wording corrected.
9. Minor, dedup bytes → kind-tagged tuple, injected SHA-256, pinned vectors.
10. Minor, CRUD contract → ownership before I/O, default-only PATCH, UUID params, per-customer limit, 429/403/no-store documented.
11. Minor, cost statement → replaced the estimate with concrete costs.
12. Minor, checklist → refusing down migration, 18 pinned specs, drift/docs/OpenAPI/api-client/inventory docs, `PickupPointFields`, `accountLinks`.

## QA fix pass (2026-12-03)

- Reuse the checkout account store, draft and attempt manager. Scope signed-in drafts to the opaque customer UUID and reset personal form state on observed identity loss or change. Keep the saved-address choice for an identical outstanding request even when a late book response changes capacity. No change to payment, auth, pricing or the database schema.
- Reconcile the shared privacy projection with D27. Add sorted active courier destinations to the existing cart-independent address-book read and use the checkout config fallback only when no courier is active. Regenerate OpenAPI and verify the inventory.
- Use default Unicode full case folding for the courier hash, with no production backfill. Verify through checkout interactions against staged HTTP, address-book CRUD and export requests, pinned comparison vectors and the contract checks. The orchestrator owns the handoff and service-backed/browser verification.

## Implementation notes (2026-12-03)

- `PickupPointFields` is exported from `delivery-section.tsx` in place instead of moved to its own file, to avoid conflicts with the open
  checkout PRs 424 and 425 (approved deviation).
- QA added: `courierCountries` in `GET /store/account/addresses` (the account editor offers countries of active courier methods); export
  `updatedAt`; full Unicode case folding for the courier identity; signed-in checkout drafts carry an opaque owner marker and restore only after
  a fresh `/me` confirms it; a submitted attempt keeps its `saveAddress` choice and idempotency key.
