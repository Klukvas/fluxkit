# ADR 0069 — Saved customer delivery addresses

Status: accepted, 2026-12-03. See the [approved plan](../plans/2026-12-03-saved-addresses.md).

## Context

Orders retain their own delivery snapshot. Customers also need an editable address book for future orders, without copying recipient details or making these places part of the order history contract.

## Decision

- Keep the book in core, without a feature flag. Checkout, customer accounts and privacy share it. A feature package would need transactional checkout and privacy extension points just for this book.
- Store courier place fields or a carrier pickup point in `customer_address` (migration `0034`). No recipient names or phones. Hash a kind-tagged JSON identity in the API. Courier identity collapses whitespace and uses [Unicode default full case folding](https://www.unicode.org/versions/Unicode17.0.0/core-spec/chapter-3/) between canonical decomposition and NFC recomposition. Only the comparison tuple is folded. Display spelling stays intact. For example, `Hauptstraße` folds like `HAUPTSTRASSE`. Dotted capital `İ` folds to `i` plus a combining dot, plain `I` folds to `i`, and dotless `ı` stays distinct. No Turkic tailoring. Pickup identity is the exact provider and point reference, independent of display text.
- One default across both kinds. The first entry becomes default. Sort by default, last use, creation and UUID, all descending. Deleting the default promotes the first remaining entry. A future prefill can use the first entry that fits the method, provider and country.
- Serialize changes on the customer row before touching address rows. CRUD and save-intent checkout take `FOR NO KEY UPDATE` up front. Erasure takes `FOR UPDATE`. Resolve carriers outside the transaction and recheck availability without another carrier call. Checkout writes after its shipping snapshot in the same transaction. Replay writes no entry. Duplicates refresh last use at capacity, while a novel place at capacity never blocks the order.
- In the template UI the checkbox is intended to be unchecked. Remembering a place for later orders is a separate purpose from delivering this order. A client documents its basis and retention before enabling a preselected option. Phase A exposes only the API and leaves storefront configuration and copy unchanged.

## Consequences

The account API limits the book to 20 entries and keeps it private to the customer. It lists active courier destinations independently of the cart, and the editor uses its configured country list only when there are no active courier methods. The Unicode fold changes some deduplication keys from the earlier lowercase implementation. No production rows exist in `customer_address` before launch, so no backfill is needed. Both privacy exports use a separate projection with no internal IDs, hashes or carrier references. Account erasure cascades and records how many entries were deleted. A rollback of migration 0034 refuses while any saved entry exists.

The courier deduplication key depends on the Unicode case mappings and normalization of the Node runtime (`Dockerfile` for production). The identity tuple golden test in `packages/core/src/customers/saved-address.spec.ts` pins the folded bytes of common vectors (ß, ẞ, İ, ı, ς, ligatures, Cyrillic, combining sequences) and fails if a runtime changes them. Characters added in newer Unicode versions can still fold differently between Node 22 patch releases (for example U+A7CE, unmapped in Unicode 16, folded in Unicode 17); they are not pinned, because local and CI runtimes may differ from the production image. If a candidate runtime changes the keys, ship a data migration that recomputes the stored deduplication keys from the existing places before deploying that runtime. A key mismatch can create a duplicate address entry but does not lose existing data.

An opted-in checkout deliberately takes `FOR NO KEY UPDATE` on the customer even for digital-only or store-pickup carts, so it can lock the customer before the cart without first determining delivery eligibility.
