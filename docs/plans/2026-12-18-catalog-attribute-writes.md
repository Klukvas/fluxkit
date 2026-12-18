# C5 — attribute write races (plan)

Status: implemented 2026-12-18.

## Problem
1. **C5 proper** (`docs/plans/2026-10-16-catalog-review-findings.md:24`, `docs/plans/2026-11-14-review-followups.md:11,34`):
   definition changes (unit change, option delete in `attributes.service.ts`; level change / attribute removal in
   `product-types.service.ts`) lock attribute / product_type rows `FOR UPDATE` and check "values exist"
   (`catalog/shared/attribute-usage.ts:62-85`), but product/variant writes read the definition unlocked through
   `ProductsRepository.findProductTypeRows` (`products.repository.ts:234`). A concurrent write can commit a value
   validated against the old definition (old unit, orphan option code, wrong level).
2. **Two-admin lost update** (how C5 was explained to the owner): `PATCH /admin/products/:id` and
   `PATCH /admin/products/:id/variants/:variantId` replace the whole `attributes` map; the admin attributes tab
   (`attributes-tab.tsx:64-69`, `attribute-values-form.ts:504-531`) sends the full map from its loaded copy, so the
   later save silently reverts the other admin's fields.

## Write paths
- `products.service.ts:141-183` (update), `:348-384` (createIn); `variants.service.ts:176-205` (create), `:228-272` (update).
- Generation writes `{}` (harmless).

## Decision (orchestrator, pet mode)
- **Part A (fixes C5):** share-lock the definition in every write path. Before loading the definition, lock
  `product_type` `FOR SHARE`, then its assigned `attribute` rows `FOR SHARE` ordered by id. Lock order:
  product → product_type → attributes; document it. No migration, no API change.
- **Part B (fixes the lost update):** optional `expectedUpdatedAt` on product PATCH and variant PATCH, compared with
  the locked row's `updatedAt` as JS `Date` (ms) values; mismatch → 409 problem+json with a stable rule code
  (`product_changed_since_read` / `variant_changed_since_read` in the first draft; superseded by `product_stale` / `variant_stale`, see the council decisions below). Admin attributes tab sends it and on 409
  shows a friendly i18n message (uk/en) with a reload action. Additive, backward compatible (minor). No migration.
  Precedents: `expectedRevision` (`integrations.schemas.ts:18`), `expectedVersion` (`cod-bank-profile.service.ts:140-145`).
- Rejected: version column (migration, red zone); product-row lock only (already there, fixes neither).

## Council decisions — API/UX lens (approve with changes, all adopted)
- Rule codes: `409 rule_violation` with `product_stale` / `variant_stale` (matches `*_stale` precedents, e.g.
  `payment-method.service.ts:76`). Field stays `expectedUpdatedAt`, validated with `timestampSchema`.
- Server: checked on any product/variant PATCH where present, right after the row lock and before any other check,
  as `Date.parse(token) === row.updatedAt.getTime()`; a token with an otherwise empty body is still checked.
  Known limit: two writes in the same millisecond share a token.
- Client sends it from the attributes tab AND the variant edit form (`variants-tab.tsx:770`, body in
  `variant-form.ts:117-146`); general tab and variant toggles send only changed fields, left out on purpose.
- Admin on 409 (coupon precedent `apps/admin/src/features/coupons/coupon-save.ts:10-14`): keep input, do NOT call
  `onChanged`; show "Someone changed this product after you opened it. Nothing was saved." with a Reload button
  (admin's choice, discards edits); add `onReload` to `ProductTabProps`.
- Extra files: `packages/api-client/src/admin-types/products.ts:98,144` (hand-written types);
  `KNOWN_REASON_CODES` in `apps/admin/src/lib/problem-messages.ts:49`; `errors.reason.*` in
  `apps/admin/src/messages/{en,uk}/errors.json`.
- Docs: `docs/api/catalog.md:158,181`, `docs/contracts/api.md` (additive row), `openapi.json`, CHANGELOG, HANDOFF.
  Minor SemVer, no migration guide.
- AGENTS.md §14 red zone (public API change): approved by the orchestrator under the owner's "Чини C5" (2026-12-18);
  record this in the `docs/plans/` copy.

## Council decisions — concurrency lens (approve with changes, all adopted)
- Lock lives INSIDE `ProductsRepository.findProductTypeRows` (`products.repository.ts:234`), so every reader is
  covered, including `variants.service.ts:255` (enable), `:485` (`assertActiveProductStillSellable`),
  `products.service.ts:424` (publish), `variant-generation.service.ts:198`. All callers are in a transaction.
- Two separate statements BEFORE the definition reads (READ COMMITTED: only a later statement sees the commit):
  `product_type ... for share`, then
  `attribute where id in (select attribute_id from product_type_attribute where product_type_id=$1) order by id for share`
  (or `.for("share", { of: attribute })`) — assignment rows not locked.
- Lock order, documented: product → product_type → attributes → search-queue upsert; the definition lock comes
  before any `search.productsChanged` in the transaction.
- Part B compare after `lockProduct` (`products.service.ts:145`) and after `lockProduct` + `requireVariant`
  (`variants.service.ts:235-236`), in JS via `getTime()`, never in SQL WHERE. Admin takes `updatedAt` from each 200
  response so its own next save is not 409.
- Extra test: a writer blocks behind product_type held `FOR UPDATE` (level-change path).
- Orchestrator decision: include the sibling option race in this change — `product-options.service.ts:64,121`
  read `findAllowedOptionIds` unlocked while `removeOption` (`product-types.service.ts:268`) checks under the type's
  `FOR UPDATE`; same `FOR SHARE` on the type before that read, plus one test. Same concern (definition vs value race), small.

## Tests
- A (integration, real Postgres, lock-wait style of `orders/store-orders.spec.ts`), each must fail without the lock:
  held attribute `FOR UPDATE` blocks a product attribute PATCH; option delete vs write of that code never leaves an
  orphan; level change vs variant write; unit change vs product create; no deadlock with parallel writes + putAttribute.
- B: stale token → 409 and nothing written; matching token → 200; no token → old behaviour; admin spec for sending the
  token and the 409 message.

## Docs
`docs/api/catalog.md` (or the products/variants API doc), `docs/contracts/` if the API list needs the field,
`docs/files/api.md` lock order, `CHANGELOG.md`, `docs/HANDOFF.md` (C5 out of Deferred), status lines in both plan
files, `openapi.json` via `pnpm openapi:export`, `docs/plans/2026-12-18-catalog-attribute-writes.md` (copy of this plan).
