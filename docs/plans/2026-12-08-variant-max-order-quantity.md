# Per-variant maximum quantity per order

Status: DONE. Implemented in PRs 456 (core and API), 457 (admin), 458 (storefront) and 459 (cart `maxQuantity` capped at the limit), merged 2026-12-09.
APPROVED by the owner on 2026-12-08 ("Yes, approve"): decisions 1 to 6 accepted as recommended, including the migration. Red zone
(AGENTS.md section 14): a new column and migration on `variant`, additive changes to public contracts (store catalog, cart, checkout, admin
catalog), and cart/checkout quantity rules.
Branch for the plan: `docs/variant-max-order-quantity-plan`. Numbers free on `origin/main` at `810a77cd`: migration `0036`, ADR `0072`; no new
personal-data row (the column joins `variant`, row `D24`).
Depends on `feature/cart-stock-hint-exact-count` (PR 453, merged 2026-12-08): it makes the cart's `maxQuantity` present whenever
`insufficientStock` is `true`. This plan lands after it.

Author note: the Architect role was meant for Codex (owner: "работай в сабчатах; разработчик, архитектор и QA — это Codex"); Codex hit its usage
limit until 2026-12-10, so under the standing fallback the orchestrator wrote this draft and an independent Claude agent reviewed it
(10 findings, no blocker; all applied: no new notice code, checkout check placement, `acknowledge`, merge never lowers, problem docs, storefront
refusal texts, i18n, fixture, admin response files, payment-methods preview).

## Goal

A Heisenberg Ice shopper put 96 bags of crushed ice in one cart. Owner (2026-12-08): "Свой лимит у варианта": an optional number on each
variant, edited in the admin, that caps how many units of that variant one order may hold. Empty means no limit beyond today's global 1 to 999
per line (`MAX_LINE_QUANTITY`, `packages/core/src/cart/limits.ts`), which stays.

Out of scope: per-customer or per-period limits, minimum order quantity, quantity steps (multiples), cart-wide unit caps, bulk editing.

## Existing functionality (reused)

| What | Where | Reuse |
|---|---|---|
| Global line cap 999, cart cap 100 lines | `packages/core/src/cart/limits.ts` | Stays the ceiling; the variant limit is at most 999 |
| `addLine` / `setLineQuantity` refuse above 999 with `quantity_limit`; `mergeCarts` caps at 999 with `quantity_capped`; stored lines above 999 are corrupt (`RangeError`) | `packages/core/src/cart/lines.ts` | Same codes, the cap becomes per variant |
| `409 rule_violation` `quantity_limit` | `apps/api/src/cart/cart.service.ts:82` ("A cart line holds at most 999 units.") | Same rule, plus an additive `limit` member |
| Stock hint `insufficientStock` / `maxQuantity` (core `cartLineStockHint`) | `packages/core/src/inventory/stock-hint.ts`, `apps/api/src/cart/cart-pricing.service.ts` | Sibling branch adds `orderableNow()` and says "a per-variant purchase limit ... would take the minimum here"; this plan does that |
| Checkout per-line refusals `409 checkout_refused`, `errors[] = {path: "lines.N", code}` | `apps/api/src/orders/checkout*.ts`, `docs/api/orders.md` step 4 | New code `quantity_limit` in the same list |
| Storefront room math (`addRoom`: `byLimit` and the stock hint), cart "change these lines to continue" block | `apps/storefront/src/lib/add-to-cart.ts`, `lib/cart-model.ts`, `components/cart-page.tsx`, `checkout-summary.tsx` | The limit feeds `byLimit`; over-limit lines join the blocked list |
| Storefront messages `errors.rule.quantity_limit` ("Така кількість перевищує дозволену для одного товару."), `cart.stock.*`, `product.quantity.*` | `apps/storefront/src/messages/{uk,en}/` | Kept; new keys below |
| Admin variant edit form (SKU, barcode, flags) | `apps/admin/src/areas/products/variant-form.ts`, `tabs/variants-tab.tsx`, `messages/{uk,en}/products.json` | One more field |
| Admin variant API (`trackInventory`, `allowBackorder` optional on create and update) | `apps/api/src/catalog/admin/variants/*` | Same pattern |
| Seeds variant fields (`allowBackorder?`) | `seeds/src/types.ts`, `apps/api/src/seed/catalog-seeder.ts` | Same pattern |
| DB check `cart_item_quantity_check`, `order_item_quantity_check` (1 to 999) | `apps/api/src/database/schema/{carts,orders}.ts` | Unchanged: a stored line may exceed a limit lowered later |

Nothing in the repo implements a per-variant purchase limit today (`docs/api/cart.md` names it as "not built").

## Decisions for the owner (each with a recommendation)

Owner, 2026-12-08: all six accepted as recommended.

1. **Scope: per order, not per customer.** The limit caps one cart line, so one order (one line per variant). A shopper can place a second order;
   `MAX_OPEN_ORDERS` (3 unpaid) already bounds that. Recommend: per order now; a per-customer or per-day limit is a separate plan if abuse shows up.
2. **Adding or setting beyond the limit: refuse, never cap silently.** Same rule as 999 today (the shopper typed the number): `409 quantity_limit`
   with the limit in the body. The storefront prevents it in practice (the stepper stops at the limit), so the refusal is for races and old tabs.
   Only the sign-in merge caps (the shopper did not type the sum), with `quantity_capped`. Recommend: refuse.
3. **Show the limit before it is hit.** When a variant has a limit, the product page shows a quiet hint under the stepper ("Не більше 10 шт. в
   одному замовленні"). Recommend: yes; it prevents the surprise and is public shop policy anyway.
4. **Backorder and untracked variants.** The limit is policy, not stock, so it applies to every variant whatever its stock flags. Recommend: yes.
5. **A cart that already holds more than a newly lowered limit.** The line stays as it is (no write on read, no silent change), the cart shows a
   message with the limit on that line, the checkout refuses the line until the shopper lowers it; a sign-in merge does not lower it either. Recommend: as described (mirrors the stock hint).
6. **Heisenberg Ice value.** The limit is shop data set in the admin after deploy, not overlay code or seed. Question: which number for crushed
   ice (and any other variant)? Recommend: the owner sets it in the admin on production; the plan ships no client-specific value.

Technical choices the orchestrator decides (recorded in ADR 0072): field name `maxOrderQuantity` (DB `max_order_quantity`) everywhere;
cart `maxQuantity` becomes `min(reservable, limit)` (below); no feature flag.

## Design

### Core vs feature, flag

Core. The limit changes the core cart line rules (`packages/core/src/cart`), the checkout and the variant row, all core domains (AGENTS.md 2.1);
a feature package could not change them without a new extension point inside the checkout transaction for one nullable number. No feature
flag: a `null` limit is today's behavior, so the empty value is the off switch (adding a flag would itself be a red zone with nothing to gain).

### Schema (migration `0036_variant_max_order_quantity`)

- `variant.max_order_quantity integer NULL`, check `variant_max_order_quantity_check`: `max_order_quantity IS NULL OR (max_order_quantity >= 1
  AND max_order_quantity <= 999)`, the upper bound written from `MAX_LINE_QUANTITY` (`sql.raw`, as `cart_item_quantity_check` does).
- Up: `ALTER TABLE variant ADD COLUMN ...; ADD CONSTRAINT ...`. Adding a nullable column without a default is metadata only; the check scans
  `variant` once (all `NULL`, small table). No backfill, no dedup, no index (never filtered on).
- Down (hand written, `0036_variant_max_order_quantity.down.sql`): drop the constraint, drop the column, delete the row from
  `drizzle.__drizzle_migrations` whose `created_at` is the journal `when` of `0036`. Tested up, down, up, down; schema drift check green.
- Privacy: add `"max_order_quantity"` to `variant` in `apps/api/src/privacy/inventory/tables-no-personal-data.ts` (row `D24`, no personal data);
  the inventory specs fail until it is listed.

### Core rules (TDD, AGENTS.md 13: stock and order quantities)

- `limits.ts`: `effectiveLineLimit(maxOrderQuantity: number | null): number` = the variant limit or `MAX_LINE_QUANTITY`; throws `RangeError`
  for a value outside 1 to 999 or not an integer (corrupt row).
- `lines.ts`: `addLine` and `setLineQuantity` take the variant's limit (an options argument `{seen, limit}` or a trailing `limit = null`, the
  Developer picks the one that reads better; omitted means 999, as today). Above the effective limit: `{ok: false, reason: "quantity_limit",
  limit}` (`limit` added to that refusal only). An add to a line already above its limit is refused; a set to any value up to the limit works,
  so a shopper can always lower an over-limit line. `removeLine` unchanged.
- Callers in `apps/api/src/cart/cart.service.ts` (the only ones, with `cart-merge.service.ts` for the merge): `addItem` and `setQuantity` pass the
  limit to the call inside the write transaction; their structural pre-checks (`addLine([], ...)` before the transaction) and `acknowledge`
  (which re-sets the stored quantity to record a seen price) do NOT, so acknowledging a price change on an over-limit line keeps working. One
  test each.
- `checkedLines` keeps throwing only above 999: a stored line above a variant limit is valid data (the limit may have been lowered).
- `mergeCarts(customer, guest, limits)`, `limits: ReadonlyMap<variantId, number | null>`: a line that both carts hold becomes
  `max(customer quantity, guest quantity, min(sum, effective limit))`, with `quantity_capped` whenever that is below the sum. So the merge
  never adds beyond the limit and never lowers what either cart already held (decision 5: no silent change; a line already above a lowered limit
  stays and is handled by the cart read and the checkout). With no limit this is exactly today's `min(sum, 999)`. Lines that are not combined
  are kept as they are. The caller reads the limits of every merged variant in one query.
- `stock-hint.ts` (on top of the sibling branch): `cartLineStockHint(flags, level, quantity, limit)`; when short, `maxQuantity =
  min(reservable, effective limit)`. Effect: a short line is never told to go above the limit, and a shop with limits discloses at most the
  limit instead of a large stock count (the secrecy gap `docs/api/cart.md` names).
- New pure `exceedsOrderLimit(quantity, maxOrderQuantity): boolean` used by both the cart read and the checkout, so they cannot disagree.
- Tests first (failing, then passing, both in the report): limit null, 1, 999; add to reach exactly the limit; add one beyond; first add above;
  set above; set an over-limit line down to the limit and to a value still above it; merge sum below, equal, above; merge of a customer line
  already above the limit (50, limit 10, guest 1: stays 50, `quantity_capped`); merge keeps a non-combined over-limit line; stock hint with limit below, equal, above reservable; corrupt limits (0, 1000, 2.5) throw.

### API

- **Cart writes** (`POST /store/cart/items`, `PATCH /store/cart/items/{variantId}`): the service reads the variant's `max_order_quantity` with
  the sellable check it already does and passes it to core. Refusal: `409 rule_violation`, `rule: "quantity_limit"`, additive member `limit`
  (the effective limit, 999 when the variant has none). Detail: unchanged "A cart line holds at most 999 units." without a variant limit; "This
  variant allows at most N units per order." with one. The `limit` member is documented in every problem description: `ProblemDoc` in
  `apps/api/src/common/openapi.ts`, `packages/api-client/src/types/problems.ts` and `src/testing/store-shapes/problems.ts`.
- **Cart read** (every response with the cart shape): per line, additive `maxOrderQuantity: integer | null` (the variant's limit; public policy,
  so always given when set). A line is over the limit exactly when `quantity > maxOrderQuantity`; clients compare the two. No new notice code:
  `notices` is a closed union and today's storefront reads any unknown code as `line_total_out_of_range` (`apps/storefront/src/lib/cart-model.ts`,
  `lineFlags`), so a new code would mislabel lines on `main` between PR 1 and PR 3; the field alone is purely additive. `insufficientStock` keeps
  its meaning (stock only); `maxQuantity` follows the core change above. `purchasable` keeps its meaning (no unavailable line): an over-limit
  line is like a short line, priced and in the subtotal, refused at checkout.
- **Merge at sign-in** (`docs/api/customers.md`): capped at the variant limit, same `quantity_capped` notice; text "capped at 999" becomes
  "capped at the variant's limit, at most 999".
- **Checkout** (`POST /store/checkout`): the limit is read with the line facts inside the checkout transaction and judged in `placementFacts`
  (`apps/api/src/orders/checkout.service.ts`), right after the `purchasable` / discount-code check that answers `cart_changed` and before
  `snapshotOrderLines`. Every line above its limit is listed in one `409 checkout_refused`, `errors[] = {path: "lines.N", code:
  "quantity_limit"}`; nothing is written. Order of refusals: `cart_changed` and the pricing rules (`line_total_out_of_range`,
  `subtotal_out_of_range`) first, then `quantity_limit`, then the order writer's reservation pass (`insufficient_stock` and the other stock
  codes). These are separate `409`s: a cart with an over-limit line and a short line gets `quantity_limit` first, then `insufficient_stock` on
  the next attempt; the cart page shows both before the shopper starts. The client never sends a limit; a limit changed between the cart read
  and the checkout is judged by the value the transaction reads (no lock needed: policy, not stock). Idempotent replay returns the stored order
  (unchanged). Cash on delivery and every payment choice go through the same pass. `POST /store/checkout/payment-methods`
  (`checkout-discovery.ts`) stays a preview and does not refuse over-limit lines, as it does not for stock. No other code path writes orders
  (no admin order creation, no reorder; the reviewer confirmed).
- **Store catalog**: `GET /store/products/{slug}` variants gain `maxOrderQuantity: integer | null`. Listings, search documents and the index are
  unchanged: the card's one-click add adds 1 and a refusal is shown with the existing message; the product page reads the detail.
- **Admin catalog**: `POST /admin/products/{id}/variants` and `PATCH .../variants/{variantId}` (`variants.schemas.ts`) accept optional
  `maxOrderQuantity` (integer 1 to 999, or `null` to clear); anything else is `400 validation_failed` at `maxOrderQuantity` with the validation
  pipeline's existing codes (`too_small`, `too_big`, and its code for a non-integer, which the Developer names in `docs/api/catalog.md`).
  Variant responses (`productVariantResponseSchema` in `catalog/admin/products/products.schemas.ts`, `products.mapper.ts`, the column list in
  `variants.repository.ts`) and the product detail's `variants` carry it. Permissions unchanged (`catalog.write`). Changing it writes no stock movement and touches no cart.
- `packages/api-client`: store and admin types, store shapes in `src/testing/*-shapes`; `pnpm openapi:export` regenerates `docs/api/openapi.json`.

### Admin UI

- Variant edit and create form: number field "Максимум в одному замовленні" / "Maximum per order", empty = no limit, hint "Порожньо — без
  обмеження (до 999)." / "Empty means no limit (up to 999).", client validation 1 to 999 mirroring the API (the API decides). Variants table:
  no new column (the edit form shows it); the Stock tab is unchanged.
- Keys in `apps/admin/src/messages/{uk,en}/products.json`: `products.variants.maxOrderQuantity`, `products.variants.maxOrderQuantityHint`,
  `products.variants.maxOrderQuantityInvalid`.

### Storefront UI

- Product page (`product-purchase-form.tsx`, `product-purchase.tsx`, `lib/add-to-cart.ts`): `lineRoom` / `byLimit` use the effective limit
  instead of the constant 999; `addQuantityRefusal` and `quantityLimitRefusal` pass the effective limit as `{max}` to the existing keys
  `product.quantity.atLimit` / `overLimit` (their texts already read right with any `{max}`), so no "reached" key is needed. The stepper max
  follows; a hint under the stepper when a limit is set.
- Cart page and drawer (`cart-page.tsx`, `lib/cart-model.ts`): `quantityStepperMax` = `min(effective limit, stock hint)`, and the same value goes
  to `QuantityInput` `max`, so a typed number is clamped too (minus on an over-limit line already clamps to it, `packages/ui/src/quantity-input.tsx`).
  One pure rule picks the line message: over the limit and (`maxQuantity` null or `>= maxOrderQuantity`) shows the limit text, otherwise the
  existing stock texts (then `maxQuantity` is below the limit, so it is truly stock). Over-limit lines join the "change these lines to continue"
  block like short lines.
- Checkout (`checkout-summary.tsx`, `checkout-store.ts`): the `quantity_limit` field code of `checkout_refused` gets a message; over-limit lines
  are listed like short ones. `problem-messages.ts` reads the `limit` member of a `quantity_limit` rule refusal.
- Keys (uk default, then en), flat names in the existing message files. The quantity texts use "шт." / a bare number, as the existing
  `product.quantity.*` and `cart.stock.only` do, so no plural forms are needed:

| Key | uk | en |
|---|---|---|
| `product.quantity.orderLimit` | Не більше {count} шт. в одному замовленні. | At most {count} per order. |
| `cart.limit.exceeded` | Не більше {count} шт. в одному замовленні. Зменште кількість до {count}. | At most {count} per order. Lower the quantity to {count}. |
| `errors.rule.quantityLimitCount` (the existing `errors.rule.quantity_limit` stays for a refusal without `limit`) | Можна замовити не більше {count} шт. цього товару. | You can order at most {count} of this item. |
| `errors.field.quantity_limit` | Забагато для одного замовлення. Зменште кількість у кошику. | Too many for one order. Lower the quantity in your cart. |

  The Developer checks the new key names against `problem-messages.spec.ts` (which pairs codes with keys). The Heisenberg overlay's
  `messages-overrides` only override keys, so new keys fall through to the template texts.

### Seeds and demo data

- `seeds/src/types.ts`: optional `maxOrderQuantity`; `apps/api/src/seed/catalog-seeder.ts` writes it (idempotent, like `allowBackorder`).
- Test fixture (`seeds/src/test-fixture/products.ts`): limit 3 on a NEW fixture product, one no existing spec or e2e uses; the Developer
  updates fixture counts that specs assert (listing totals, category counts). Coffee demo: one equipment variant with
  limit 2, so the template demo shows the hint. `seeds/README.md` documents the field.
- `clients/heisenberg-ice`: no change. Its overlay replaces `seeds/src/index.ts`, `seeds/src/datasets.spec.ts`, message overrides and config files;
  this plan touches none of those, so `pnpm client:apply --check --all` base hashes stay valid. If the Developer must touch a replaced file, the
  client's base hash is refreshed in the same PR and the client build job proves it.

### Feature matrix

No new mode: no flag, no provider. Existing modes keep passing; the `deleted` modes do not touch the cart rules.

## Docs

- `docs/adr/0072-variant-max-order-quantity.md` (extends ADR 0015's cart and checkout rules; ADR 0015 itself is not edited) and its index row.
- `docs/api/cart.md` (writes, line shape, `maxQuantity` rule, the secrecy note), `docs/api/orders.md` (checkout refusal codes),
  `docs/api/customers.md` (merge), `docs/api/catalog.md` (store detail and admin variants), `docs/api/openapi.json`.
- `docs/contracts/api.md`: additive entries under Cart, Checkout and the store catalog (minor).
- `docs/files/core.md`, `docs/files/*` for any new file; `seeds/README.md`; `apps/api/src/privacy/inventory` README if it lists columns.
- `CHANGELOG.md` (schema + user-visible lines), `docs/HANDOFF.md` (state, next steps, the open Heisenberg value).

## Tests

- Core unit (TDD, above).
- API integration (real Postgres, Redis, Meilisearch): add and set at, below and above the limit; `limit` member in the 409; null limit behaves
  as today (existing specs unchanged); `maxOrderQuantity` on the line after the admin lowers a limit, and `acknowledge` still works on that
  over-limit line; `maxQuantity = min(...)` with short
  stock; merge caps at the limit; checkout refuses `lines.N quantity_limit` and writes nothing (no order, no reservation); checkout passes at the
  limit; admin create, update, clear, `400` for 0, 1000, 2.5, strings; store detail exposes the field; migration up/down/up/down.
- `packages/api-client` shape tests; storefront unit (`add-to-cart`, `cart-model` message rule, problem messages); admin unit (`variant-form`).
- E2E: storefront (limited fixture variant: stepper stops at 3, hint visible, cart over-limit after an admin change shows the limit message and blocks
  checkout until lowered); admin (set and clear the field). Visual comparison runs for the storefront PR (new hint text).
- Before reporting: `pnpm lint`, `typecheck`, `format:check`, `check:boundaries`, `check:env`, `test`, `test:e2e`, packages/theme design guard
  for the UI PR, `pnpm client:apply --check --all`.

## Steps and PRs

1. **PR 1, core and API**: ADR 0072, migration and down, privacy row, core (TDD), cart, merge, checkout, store and admin API, api-client,
   openapi, seeds and fixture, API docs, CHANGELOG, HANDOFF. Sequencing after approval: everything except the stock-hint rule
   (`maxQuantity = min(reservable, limit)`) lands first; that rule follows as its own small PR once `feature/cart-stock-hint-exact-count`
   (PR 453) merges, so nothing here copies the sibling's changes.
2. **PR 2, admin field** and **PR 3, storefront** after PR 1; they touch disjoint files and can run in parallel. Each updates HANDOFF and its docs.
3. Deploy, then the owner sets the Heisenberg Ice limits in the admin (decision 6).

## Risks

- **Interaction with the sibling branch**: both edit `stock-hint.ts`, `cart-pricing.service.ts`, `cart.schemas.ts` and `docs/api/cart.md`; landing
  PR 1 strictly after it avoids conflicting semantics. If the sibling changes direction, the `maxQuantity` rule here is revisited first.
- **Old storefront tabs** keep the old stepper max: the API refuses, the shopper sees the existing friendly message. Accepted.
- **A lowered limit on a busy variant** turns many carts into "change to continue" carts. That is the intended policy; the admin hint can say so.
- **Per-order only**: a determined buyer splits orders. Accepted per decision 1; `MAX_OPEN_ORDERS` bounds unpaid ones.
- **Contract growth**: every addition is optional or nullable (minor version); no existing field changes meaning except `maxQuantity`, which
  only gets smaller when a limit is set (never larger), so existing clients stay correct.
