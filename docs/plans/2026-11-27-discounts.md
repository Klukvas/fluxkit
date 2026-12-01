# Plan: discounts and promo codes

Status: APPROVED by the owner on 2026-11-30 (all four questions answered with the recommended option, section 15)

Architect proposal only; this revision changes this plan alone. Orchestrator decisions below are incorporated; owner business choices and implementation approval remain pending (§15).

## 1. Goal and scope

- A shopper applies one code; checkout recalculates it server-side and stores immutable savings with the order. Types: percentage, fixed currency amount and free shop-charged shipping; targets: order, categories with descendants, products or variants.
- Admin manages definitions and views uses/savings by period and currency. Optional `coupons` package and two app slices own campaign policy; core owns generic arithmetic, transaction orchestration and historical accounting (ADR 0004).
- Out of v1: stacking (decided: exactly one code per order), automatic promotions, loyalty, gift cards, bulk campaigns, customer-targeted codes, currency conversion, tax engine, returns/RMA, component refund allocation/API/editor, fiscal receipts and new payment providers/methods. Each needs a later plan.
- No new third-party dependency: reuse pinned Nest, Drizzle, Zod and test tooling. Proposed paths below are marked **new**; they are not implemented by this task.

## 2. Existing functionality and reuse

| Area | Evidence in this checkout and consequence |
|---|---|
| Pricing | `docs/adr/0004-core-data-model.md`; `packages/core/src/orders/totals.ts` already accepts negative discount adjustments. `pricing/money.ts`, `currency.ts`, `limits.ts` provide BigInt arithmetic, half-away-from-zero rounding, `MAX_AMOUNT = 10^12`, JPY and KWD. Reuse these primitives. |
| Cart/checkout | `apps/api/src/cart/` prices current variants and locks cart writes; `orders/checkout.service.ts`, `checkout-fingerprint.ts`, `orders.repository.ts` provide transactional placement, `expectedTotal`, replay and snapshots. Current fingerprint is v2; replay requires the original reachable cart and principal. |
| Schema | `apps/api/src/database/schema/orders.ts` has signed `discount_total`, `order_adjustment` and gross `order_item.line_total = unit_amount * quantity`; item/shipping immutability already covers new columns. No coupon evaluator or definition tables exist. |
| Shipping | `packages/core/src/shipping/quote.ts` currently adds subtotal and shipping before discounts; split charge calculation from the final payable check. Thresholds/tiers use original merchandise, including digital lines. `shipping/store/shipping-checkout.service.ts` supplies payer/method facts. |
| Locks | `inventory/reservations/reservations.service.ts` locks sorted products/variants before stock; category repository uses `CATEGORY_TREE_LOCK_KEY`; product category writers lock the product. Preserve that ordering. |
| Payments | `payments/payment-create.service.ts`, `payment-refunds.service.ts`; core `payments/basket.ts`, `refund.ts`: payment uses immutable order total; aggregate refund cap already uses discounted paid money and accounts for unresolved/external refunds. LiqPay allows only one refund. |
| Features | ADR 0049, `packages/api-kit/src/index.ts`, `packages/features/blog/`, `apps/api/src/features/`: enabled-only discovery, feature migrations/inventory; kit excludes API/ORM internals. Core tests use fixture features. |
| UI/security | Storefront `features/types.ts`, `slice-rules.ts`, registry generator and `.dependency-cruiser.cjs` require an explicit control-only variant/entry exception. `lib/checkout-store.ts` owns selected shipping state. Existing store CSRF guard/no-store middleware cover cart routes. ADR 0055 ordinary windows fall back per process. |
| Seeds/delivery | `apps/api/src/seed/seed-command.ts` explicitly passes `features: []`; `seeds/README.md` promises feature-free, idempotent seeds. Matrix lists example/blog; feature e2e CI selects blog specs; `test/migrate.ts` may reset a DB when migration sets change. Extend delivery deliberately (§13). |

Read with `docs/HANDOFF.md`, ADRs 0033/0049/0055/0059, `docs/contracts/README.md`, `config.md`, `events.md`, `slots.md`, and `api.md`. HANDOFF's old “LiqPay not built” bullet is stale; its current-state entry and ADR 0059 govern.

## 3. Decisions

Q1–Q4 refer to §15; other rows are decided by the orchestrator for this draft.

| Topic | Decision and reason |
|---|---|
| Boundary | Core retains pricing/allocation/snapshots/history after feature deletion; coupons owns definitions/eligibility. No core import of the feature or feature-owned redemption ledger. |
| Types | Percentage 1–10,000 integer basis points; fixed positive minor units per currency; shipping waiver. Reject floats and zero/negative configured benefits. |
| Targets | One scope kind, union within at most 100 selected UUIDs; category descendants included. No mixed rule language. Target UUIDs have **no catalog FKs**; validate on admin write, missing targets do not match, admin shows “target removed”. |
| Shipping scope | Whole order only, ignore sale exclusions, minimum uses all merchandise. Waive only a positive shop charge; recipient-paid carrier charges are outside the discount. |
| Minimum/currency | Optional minimum on eligible pre-discount merchandise; missing currency in a configured minimum map or fixed amount map is invalid. No conversion or compare-at savings in the base. |
| Dates | UTC `timestamptz`, nullable bounds, `[start, end)`; admin shows local timezone and explicit UTC preview. Eligibility clock is sampled after coupon lock. |
| Uses (Q1) | Proposed: count positive benefit at committed placement; release on unpaid cancellation/expiry. No use on preview, zero benefit or refunds; paid cancellations retain their use. |
| Sale items (Q2) | Proposed default exclusion, per-code opt-in; discount current price, never compare-at. |
| Campaign authority (Q3) | Proposed new `discounts.manage` for owner and manager; read access remains `orders.read`. This is an auth change needing approval. |
| Customer limits (Q4) | Proposed authenticated `customer_id` for limited codes; guests may use codes without per-customer limits. No email identity, cookie or IP as customer identity. |
| Stacking | Exactly one code per cart/order in v1; successful replacement is atomic, failed replacement preserves the old code. Stacking is a later plan, not an owner question here. |
| Shipping thresholds | Original pre-discount merchandise subtotal, including sale/digital items; no threshold change caused by coupons. |
| Consent | Existing `expectedTotal` plus optional `discountCode` and, with a code, `expectedDiscountTotal` echo; no preview token or selection ID. Same code and payable total permit changed allocation (§6). |
| Refunds | Existing amount-only flow and aggregate cap; immutable line allocations inform humans, not a component refund entitlement. No new refund table/API/editor. |
| Deletion/generation | Soft-delete definitions, permanently reserve code in that installation; history immutable. Manual codes plus one random suggestion; bulk generation deferred. |

## 4. Architecture and extension points

| Owner | Proposed surface |
|---|---|
| Pure core | **New** `packages/core/src/pricing/adjusters.ts`, `pipeline.ts`, `allocation.ts`; extend order snapshots/totals and shipping charge calculation. Pure functions: no framework, ORM, I/O or clock reads. |
| API host | **New** `apps/api/src/pricing/` for registry, transaction adapters and single snapshot writer; existing cart/checkout/shipping/readers/privacy. No coupon table/class imports. |
| Feature API | **New** `packages/features/coupons/`, manifest `fluxkit.feature = "coupons"`, exports `featureModule` and `personalDataInventory`; own rules/repository/controllers/schema/migrations/tests/seed command/README. |
| UI slices | **New** storefront `apps/storefront/src/app/[locale]/(feature-coupons)/_feature/` and admin `apps/admin/src/features/coupons/`. Storefront controls only, no public route/nav/sitemap; admin Sales list/editor/usage. |

### 4.1 Transaction boundary and contracts

Choose an **ORM-neutral caller-owned transaction read contract**. The host creates `TransactionReadPort` bound to its current connection/transaction: parameterized statement text plus primitive parameters in, readonly unknown row records out, decoded by the feature. It permits reads and row-locking reads, exposes no begin/commit/rollback or database handle, and expires when the callback ends. Feature SQL addresses its own tables; core usage/catalog access uses dedicated ports. This is a trusted extension contract, not a sandbox for untrusted SQL.

This small adapter allows the coupon's parent lock and child reads on the actual checkout transaction without exporting `FeatureTx`, importing API schema/types, or adding Drizzle to API-kit. Admin writes may continue using ADR 0049's existing `FEATURE_DATABASE` and feature-owned schema. Integration tests prove same-transaction visibility/lock lifetime/rollback; no nested transaction or network call in evaluation.

| Contract (all new unless noted) | Responsibilities |
|---|---|
| Core price candidates/pipeline | Immutable facts: currency, line/variant/product IDs, ancestor categories, quantity, current/compare-at prices, customer ID/null, code and shipping facts. Candidate: source/definition/revision/code, eligible variants, percentage/fixed/free-shipping type. Pipeline validates all amounts; feature never supplies a trusted final total. |
| API-kit `price-adjuster.ts` | Registration decorator/metadata for id/source/step/order and evaluator context containing transaction read port, bound usage reader and host clock access. Discover loaded providers, validate uniqueness/enabled source/fixed discount step, sort by order then ASCII id. No adjuster means identity. Update pinned export-set tests and public contract in the same PR. |
| API-kit `transaction-read.ts` | ORM-neutral contract above; implementation is host-private. Preview only reads (no usage reservation); checkout retains the parent lock until commit. Core arithmetic does not need this I/O contract. |
| API-kit `discount-usage.ts` | `DiscountUsagePort` is read-only and transaction-bound: count by source/definition and optional customer, plus `limitFacts(source, definitionId) → {totalUses, maxUsesByOneCustomer}` for admin limit edits (called after the admin transaction locks the coupon parent; no customer IDs reach the feature), using host core tables. The host supplies an already-bound instance, not a caller-provided Drizzle transaction. Report reads use one consistent snapshot and bounded queries. |
| API-kit `cart-extension.ts` | Narrow `CartExtensionPort`: resolve owner from host-validated request context; atomically apply/remove a source/code on the existing cart and return the repriced cart/cookie directive. No client cart/customer IDs, no create-on-apply. Reuse existing store CSRF guard and cart no-store; no new guard/decorator framework. Entry limiter stays host-private. |
| Storefront control registry | Add optional control-only slice variant to validator/types (approved here): no layout/page required, manifest remains server-safe. Exact generated client entry: **new** `apps/storefront/src/features/controls.generated.tsx`; allow only this and existing `registry.generated.ts` through the dependency-cruiser slice-import rule. Test both exceptions and reject other imports. |
| Storefront controls/store | Slice `_feature/controls.tsx` supplies `cart.code` and `checkout.code`; host `features/controls.tsx` mounts lazy enabled controls. Mutations use shared cart/checkout stores, not component-local response state; code change invalidates selected quote and displayed consent together. |

Fixed pipeline: gross lines → merchandise discount/allocation and shipping-waiver intent → tax step → gross shipping quote/waiver → final total. Tax is identity today (`taxTotal=0`); future tax uses discounted bases. No implicit stacking or new tax calculation. Reuse API-kit `AdminController`, `RequirePermission`, locale/database tokens and feature inventory/migrations.

## 5. Eligibility, arithmetic and shipping

### 5.1 Merchandise and exact money

- Current sellable/priced variants qualify; unavailable lines retain existing checkout refusal. Product targets include their variants; category targets include current descendant membership, deduplicated. Missing/deleted targets never broaden scope. Use locked database facts, not search/client IDs.
- Exclude higher compare-at sale lines when `allow_sale_items=false`; minimum uses the remaining eligible gross subtotal. A positive eligible base is required; fixed savings never spill to excluded lines. Shipping minimum uses all merchandise.
- Let gross line `B_i = unitAmount_i × quantity_i`, eligible total `B`. Percentage benefit rounds `B × basisPoints / 10000` once, half away from zero; fixed uses configured currency amount; cap valid benefit at `B`. Zero rounded merchandise benefit is invalid and consumes no use.
- Allocate with BigInt `floor(D × B_i / B)` then largest fractional remainder, ties ascending canonical variant UUID (ASCII). Enforce `0 ≤ allocation_i ≤ B_i` and sum `D`; persist once, never recalculate against later catalog data. Fixed 1 across equal lines goes to lowest UUID; fixed 999 against eligible 303 caps at 303.
- Validate currency, quantity, inputs and overflow before capping. JPY/KWD use the same integer math and their currency exponents for display. Preserve gross `subtotal`/`lineTotal`; positive `discountAmount` is savings, existing `discountTotal` is zero/negative.
- `pricesIncludeTax=true` discounts tax-inclusive entered prices; otherwise it reduces the base before any future tax addition. No tax rates, extraction engine or fiscal claims in v1.

### 5.2 Shipping decision table

Definition validity (active/date/currency/minimum/customer eligibility) still applies; the table then determines benefit and whether to check/consume a use.

| Cart/delivery state | Preview and checkout | Usage limit / use |
|---|---|---|
| Physical goods, method required but none selected | `pending_shipping`, zero quoted saving; prompt selection; existing shipping validation governs placement | Do not check cap or consume until a positive shop charge is selected |
| Physical goods, no method offered (address-only fallback, `packages/core/src/shipping/selection.ts`) | `no_benefit`, code stays, checkout allowed at displayed total | Neither |
| Digital-only cart | `no_benefit`, code stays, zero shipping saving; checkout allowed at displayed total | Neither |
| Recipient-paid carrier | `no_benefit`, code stays; carrier estimate/payer unchanged, fresh payable total shown | Neither |
| Zero-cost shop delivery (threshold, flat zero, pickup, or existing no-charge fallback) | `no_benefit`, code stays, checkout allowed; even an exhausted code can remain if otherwise valid | Neither |
| Positive-cost shop delivery | `applied`, waive exactly that charge; no cash credit or merchandise reduction | Check cap under coupon lock, then one use on committed placement |

- Switching to recipient-paid delivery retains the code with `no_benefit`; invalidate the previous selected quote/consent, show fresh total and submit that total. It consumes no use and requires no removal. Unavailable methods retain ordinary shipping errors.
- Quote on **original pre-discount merchandise subtotal**. Separate gross charge calculation in `quote.ts` from its current premature subtotal-plus-shipping range check. Final payable-range check runs **once in `computeOrderTotals`** with gross lines, gross shipping and **one negative discount adjustment** (merchandise plus shipping savings). Keep existing input/component bounds; do not discount lines and subtract again.
- `free_over`, tiers and `freeShipping.threshold/remaining` retain today's basis. Quote `price` and order `shippingTotal`/`order_shipping.amount` remain gross; additive `discountAmount` and derived `payablePrice`/`shippingPayableTotal` expose the benefit. Readers follow §11, never subtract the waiver twice.
- Required regression: subtotal `MAX_AMOUNT`, shipping 1, discount 1 succeeds at `MAX_AMOUNT`; without that discount it fails. Cover options-to-checkout parity, threshold/tier boundaries, JPY/KWD, every table row and exhausted code on already-free delivery.

## 6. Checkout, uses, consent and races

### 6.1 Placement transaction

1. Explicitly select **READ COMMITTED** for placement, not inherited DB isolation. Resolve principal and lock customer/cart as today; answer a matching idempotent replay before live definition lookup, clock checks or counts. Original cart/principal must remain reachable.
2. For a new placement, compare optional normalized `discountCode` to the active cart selection (absence must match absence); changed/missing echo returns existing `409 cart_changed` with fresh cart. Preserve guest-email open-order lock and `MAX_OPEN_ORDERS` check.
3. For a selected source, acquire shared category-tree advisory lock before sorted product and variant share locks. Coupon evaluator then locks the parent row by parameterized code lookup; read child targets/currencies after the lock. Admin edits lock the same parent; target validation uses tree → products → variants → coupon ordering.
4. Sample host clock **after** acquiring coupon lock, then validate dates and current facts, calculate shipping/benefit. Use this post-lock timestamp for order placement time and TTL (`expires_at = placement time + existing configured TTL`), including stock reservation deadline; no TTL consumed while waiting for the coupon lock. Do not use transaction-start `now()` as the eligibility/TTL clock. No-code placement keeps its existing clock behavior.
5. **Only for positive benefit**, execute usage count as a **separate statement after the coupon lock**. Count committed core snapshots for source/definition joined to orders; proposed Q1-A predicate: `NOT (status IN ('cancelled','expired') AND paid_at IS NULL)`. Filter existing order customer ID for per-customer caps. No historical order locks, Redis counter or event-driven counter. Reject if either cap is reached.
6. Compute final totals, compare existing `expectedTotal`, insert order, reserve inventory and write items/adjustment/discount snapshot through one transactional writer. Any mismatch returns `409 cart_changed` with fresh cart; no payment/order/use persists. Any stock failure or bounded deadlock retry rolls back/retries the whole transaction.
7. Clear cart lines/selection; record placement and positive-benefit `discount.redeemed` in the same transaction. No financial snapshot/event for zero benefit; request fingerprint still includes the submitted code for replay.

Full lock order: customer → ordered carts → guest-email advisory → shared category tree → sorted products → sorted variants → coupon parent → inventory/reservations → snapshot inserts. Admin coupon paths never acquire cart/customer/order locks after the coupon. Existing transitions keep order → payment → stock order and **never acquire coupon locks**.

### 6.2 Counting and lifecycle

- Final-use contenders serialize on the parent; the second READ COMMITTED count statement sees the first commit. A concurrent release may cause a conservative refusal until commit, never oversubscription. Positive benefits only; one snapshot equals one use regardless of quantity.
- Q1-A releases on actual committed unpaid cancellation/expiry; wall-clock expiry alone does not release. Deferred expiry/payment uncertainty retains the use. Paid cancellation/refund retains it; late success does not reopen the order and follows existing automatic-refund behavior without reacquiring a use.
- Definition edits/deactivate/delete serialize on parent, increment revision; code/type immutable. Limits cannot be lowered below counted uses: total limit vs `totalUses`, per-customer limit vs `maxUsesByOneCustomer` from the host `limitFacts` read under the parent lock (test four uses by four customers vs four by one). Accepted orders retain snapshots. Erasure nulls existing customer links; a new account may regain an entitlement (accepted limitation of account-based limits).

### 6.3 Consent and replay

- No opaque preview token, selection UUID, revision echo or `sales_order.discount_selection`. Consent is **existing `expectedTotal` plus optional `discountCode`** the shopper saw, and, when a code is present, **`expectedDiscountTotal`** (merchandise + shipping savings). A free-shipping code can make a switch from a shop charge to a recipient-paid carrier charge keep the same total; the discount total then differs, so the request gets `cart_changed` (test: admin edits the method's payer between quote and submit with identical totals). Invalid eligibility returns `cart_changed`/generic `discount_unavailable`; changed code or total returns `cart_changed` with fresh cart, requiring refreshed display and another submit/new key.
- Explicit trade-off: an admin edit may change eligible lines/allocation without changing code or payable total; accept that order because the shopper pays exactly the shown total. Store the recomputed allocation/revision as authoritative history. Do not claim breakdown-level consent.
- No code: retain **byte-for-byte v2 hashing**, with no added null/undefined member. Code present (including `no_benefit`): shared extended layout includes the normalized submitted code, never current definition/selection lookup. Persist fingerprint version default 2. Coordinate one extension layout/version with payment-choice sibling; discounts alone must not change code-free hashes. Any sibling-only extension needs its separately approved contract, not a second incompatible v3.
- Same key with changed submitted code/total is `idempotency_key_reused`; exact original request replays after cart lines clear, definition changes or feature deletion **only with original reachable cart/principal**, as today. Cleared selection is not consulted for replay. `order_discount` carries code for positive-benefit history; no duplicate consent JSON on the order.
- Preview GETs do not write/reserve. Invalid selections remain visible, zero savings, until explicit remove/replace. Feature off ignores inactive selections and exposes no coupon metadata/UI or feature-table access; a stale code echo gets `cart_changed`, then an explicit code-free submit at refreshed full total may proceed.
- Cart merge keeps customer's code if present, else guest's; differing selections return `discount_selection_changed`, then revalidate as customer. Clear/expiry clears selection. Shared stores discard delayed responses after quantity, identity or selection changes and invalidate selected shipping quote with consent.

## 7. Schema, invariants and removal

Assign migration numbers against the then-current journals; never edit applied migrations. Core and feature migrations have hand-written down scripts deleting only their own journal row by `journal.when`.

| Core table | Additions and constraints |
|---|---|
| `cart` | Nullable bounded versioned `discount_selection` JSON `{v:1, source, code}`, no feature FK or selection ID. Existing ownership/expiry applies. |
| `sales_order` | No fingerprint version column: the version lives inside the hashed v2/v3 text, as in #372 (see §16). Reuse signed `discount_total`; **no discount_selection column**. |
| `order_item` | `discount_amount bigint NOT NULL DEFAULT 0`, CHECK `0 <= discount_amount <= line_total`; gross quantity/unit/line invariant unchanged. Derived `paidLineTotal`; existing immutability covers column. |
| `order_shipping` | `discount_amount bigint NOT NULL DEFAULT 0`, CHECK `0 <= discount_amount <= amount`; derived payable charge, existing immutability. |
| **New** `order_discount` | UUID PK; `order_id` NOT NULL FK RESTRICT and **UNIQUE(order_id)**; `adjustment_id` NOT NULL UNIQUE; **composite FK `(order_id, adjustment_id)` → `order_adjustment(order_id, id)`**, with matching unique key there. Source text, source_id UUID (no feature FK), revision > 0, bounded code, type, currency, nullable basis_points/configured_amount, nonnegative merchandise_amount/shipping_amount, created_at; all other fields NOT NULL. Positive total benefit ≤ MAX_AMOUNT; row CHECKs enforce type parameters/bounds and merchandise-vs-shipping kind. Immutable UPDATE/DELETE/TRUNCATE guards. |
| Existing `order_adjustment` | Exactly one negative discount adjustment per snapshot, `included_in_price=false`, matching source/code/localized label; amount is negative sum of merchandise and shipping benefit. |

- Single transactional writer reconciles sums, signs, kind, currency and ownership: item allocations = snapshot merchandise, shipping allocation = snapshot shipping, negative adjustment = their sum, header discount total = discount adjustments. Integration tests cover each violation; **no deferred constraint triggers**. Direct SQL writers remain responsible for cross-table reconciliation.
- Defaults add zero allocations/version 2 without backfill UPDATE or trigger suspension. Do not reject signed legacy discounts lacking allocations. Allocation assertions apply to orders with new snapshots only; legacy order readers show allocation **“unavailable”**, never infer it from defaults/compare-at. Existing signed discount remains authoritative.
- Index `(source, source_id, order_id)` for counts; `(source, created_at, id)` for reports. UNIQUE order_id handles lookup. Measure before introducing a counter/cache. Core history needs no catalog/feature rows.

| Feature table | Definition |
|---|---|
| `coupon` | UUID PK, UNIQUE normalized code `^[A-Z0-9][A-Z0-9_-]{2,31}$`; percentage/fixed/free_shipping type, basis points iff percentage; order/category/product/variant scope; sale flag false, active false; nullable UTC start/end with ordered bounds; nullable positive total/per-customer limits; positive revision default 1, deleted_at, created_at, updated_at. Shipping requires order scope; deleted implies inactive. Index updated_at/id for pagination. |
| `coupon_currency` | PK `(coupon_id,currency)`, coupon FK CASCADE; nullable bounded fixed_amount/minimum_subtotal, at least one present, fixed positive/minimum nonnegative. Fixed type requires amount for every currency; a configured minimum must cover all fixed currencies. Other types forbid fixed_amount; their minimum rows restrict currencies. |
| `coupon_category`, `coupon_product`, `coupon_variant` | PK `(coupon_id,target UUID)`, parent FK CASCADE only. **No category/product/variant FK** (including RESTRICT/CASCADE). Reverse target indexes; validate existing target UUIDs on admin write, retain removed UUIDs as nonmatching tombstones with “target removed” in admin. |

Service writer validates exactly one selected scope/child set, maximum 100 targets and currency/type invariants under parent lock; order scope has none. Row-local CHECKs remain, no deferred triggers. Soft deletion removes children and reserves code; deleting a last catalog target never converts scope to order-wide. No feature redemption/customer/cart table.

- Disable/restart: no coupon routes/UI/adjuster, feature migration/read/write/seed/job. Generic historical order/payment/refund/export/replay works; inert target UUIDs cannot block catalog deletion.
- Feature removal: operator-authorized feature down before core down; delete package, slices and owned e2e, update lockfile/regenerate registries. Core financial migrations remain. Core down refuses snapshots/nonzero allocations rather than erasing evidence; feature down drops definitions only, not core history.
- Migration up/down/up/down runs only on disposable `_test` DBs. Fresh-off and historical-on→off→deleted are separate fixtures; preserve the latter DB without `ensureMigrated` reset (§13).

## 8. Payments and refunds

- Payment attempts keep immutable discounted `sales_order.total_amount`; test Monobank amount and LiqPay signed handoff. Provider choice/status/webhook rules unchanged. Zero-total orders stay manually marked paid with amount zero; no online attempt.
- Keep provider basket sum validation: if net unit/line/shipping amounts cannot be represented exactly, use existing empty basket. Never send gross basket with smaller invoice, negative provider lines or relax gross line invariant. Exact net baskets/fiscal work is later.
- Refunds remain `{amount, note}` under existing payment lock and aggregate cap against discounted paid money, including active/unknown and external refunds. Preserve idempotency, failed-capacity release, automatic late/duplicate refund isolation and LiqPay single-refund restriction.
- **Defer `payment_refund_allocation`, component refund inputs/API and editor to a later plan.** Immutable item `discount_amount` and shipping allocation show humans net paid amounts; v1 cannot report an item's remaining refund balance or attribute amount-only/external refunds to items. Refunds never restore coupon use or automatically change stock/order status.

## 9. API, reports and events

Feature routes exist only when enabled. Strict bodies, existing store CSRF/no-store and ownership apply; no client-supplied prices. Write permission below is proposed Q3-A, pending owner choice.

| Endpoint/shape | Auth and behavior |
|---|---|
| `PUT /store/cart/coupon` | Session/guest cookie; `{code}`, optional existing locale query; full core cart on success. Same code idempotent, valid replacement atomic. 400 malformed, 404 no live cart, 409 generic discount_unavailable, 429 Retry-After; no code/cart ID in URL. |
| `DELETE /store/cart/coupon` | Same owner/CSRF; no body; repriced cart, idempotent absent selection, cannot remove another source. Ordinary remove window; Redis outage alone never blocks removal. |
| Cart | Add nullable `{source,code,status}` selection (applied/pending_shipping/no_benefit/invalid), signed discountTotal, line discountAmount and paidLineTotal (null if unpriceable). Total before selected shipping; options return final payable. No definition ID/reason/remaining uses. |
| Checkout/order | Optional discountCode and expectedDiscountTotal plus existing expectedTotal (§6); additive discounts[], merchandise/shipping savings, paidLineTotal and shippingPayableTotal. Core readers work off/deleted; legacy allocation unavailable. Admin may see source ID/revision. |
| `GET /admin/coupons`, `GET /admin/coupons/{id}` | orders.read; bounded limit/offset, active/type filters, updated_at/id order; removed targets marked. No public lookup/enumeration. |
| `POST /admin/coupons`, `PATCH /admin/coupons/{id}`, `DELETE /admin/coupons/{id}` | discounts.manage + CSRF; create inactive, 201; patch requires revision, 200; delete soft, 204 idempotent. 400 invalid, 409 duplicate/stale revision/limit below uses. Code/type immutable. Activation is an explicit PATCH. |
| `POST /admin/coupons/code-suggestions` | discounts.manage + CSRF; one cryptographically random 16-character base32 suggestion, not reserved; no bulk endpoint. |
| `GET /admin/coupons/{id}/uses` | orders.read; bounded period/page; order ID/number, placedAt, status/currency and savings, no contacts. |
| `GET /admin/coupons/report` | orders.read; half-open UTC from/to, ≤366 days, grouped by definition and currency; placement/held/released/paid counts and granted/paid savings, asOf and current-state classification. All aggregate counts and minor-unit amounts are **exact base-10 integer strings**, never JS numbers or capped Money. |

- Reports use one consistent read snapshot. Refunded paid orders remain uses/granted savings. Payment-level/external refund totals are separate, explicitly unattributed to discounted components; do not subtract them from “discount granted” or invent item net revenue. Test aggregate above JS safe integer range. Historical campaign reports require feature on; core order history does not.
- Feature transports/docs stay in slices and **new** `docs/api/features-coupons.md`; core api-client/OpenAPI adds only generic fields (no refund contract change). Root OpenAPI is core-only; feature contract tests cover its endpoints. Q3 permission tests cover owner/manager/viewer and server-side denial.
- Core transactional events: `discount.redeemed` on positive snapshot and `discount.released` on qualifying unpaid transition under approved Q1; payload `{orderId, discountSnapshotId, discountId}` only. No replay duplicates, codes, contact data or amounts. Existing event delivery is at-least-once; no event enforces a cap, and no feature handler is needed after removal.

## 10. Abuse and privacy

- Normalize bounded raw code by ASCII trim/uppercase, then schema regex; reject Unicode/confusables/control characters, no O/0 corrections. Unknown/inactive/expired/exhausted/currency/scope/customer failures share generic discount_unavailable. One bounded lookup path, no claim of constant-time DB access and no artificial sleeps.
- **Ordinary named ADR 0055 windows for apply and remove**: separate couponApply/couponRemove budgets, each 20/10 minutes per address and 10/10 minutes per resolved cart owner. The address window counts before any lookup; the cart window counts after the shopper is resolved, keyed by the owner (customer id, else the hashed guest cart token; no extra lookup), address-only when there is no cart. Successes and failures count alike. Separate removal budget allows recovery after exhausted apply attempts. Host owns limits; existing cart/checkout limits remain.
- RATE_LIMIT_STORE=redis shares windows; runtime outage falls back per process. No strict window, no coupon-specific 503 or REDIS_URL requirement. Memory mode works. Existing global Redis-selected startup policy is unchanged. Removal may hit ordinary 429, never fail solely because Redis is down; test invalid-code removal then checkout during outage.
- No raw code/body/cookie/address in logs, errors, URLs or rate-limit keys; existing HMAC subjects/TTL for named windows, no code-keyed counter. Weaker cross-instance guessing protection during Redis outage is accepted (§14).

| Added data | Personal-data inventory / export / retention |
|---|---|
| cart.discount_selection | Pseudonymous, owner cart export; clear with cart/account/expiry. No selection ID or personal labels. |
| (no fingerprint version column) | The version lives inside the hashed v2/v3 text as in #372; the existing fingerprint stays secret_hash with existing exclusion/erasure. No order consent JSON. |
| item/shipping discount_amount | Pseudonymous, export, retain immutable accounting amounts under ADR 0033. |
| order_discount IDs (id/order_id/adjustment_id/source_id) | Pseudonymous, exclude internal IDs with reason; retain with accounting record. |
| order_discount source/revision/code/type/currency/basis_points/configured_amount/merchandise_amount/shipping_amount/created_at | Pseudonymous, explicitly selected by personal-data export, retain accounting evidence after contact anonymisation. |
| Every coupon/currency/target column in §7 | none, not_applicable, feature inventory; campaign/catalog configuration only. No customer, creator/contact or free-text label column; admin help prohibits personal data in codes. |
| Named rate-limit subjects/counts | Existing ephemeral pseudonymous HMAC/10-minute TTL policy; document named budgets, no new persistent identity. |

Per-customer reads join existing classified order.customer_id; erasure/new-account evasion remains. Core export works feature off/deleted; no feature lookup for subjects. Q4-B requires a separately revised privacy design (email normalization/HMAC/rotation/unification/erasure/off-mode access) before coding. PII sentinel tests cover logs/errors/events.

## 11. Display and UI integration

- **One rule for every reader: gross lines + gross shipping + separate negative merchandise/shipping discount lines + payable total**, consistent with current discountTotal. Net paid per line/shipping may appear as informational detail, never substituted into the gross sum and discounted again. Legacy allocations show “unavailable” with existing aggregate discount retained. Search/listing prices stay catalog-based.
- The **first PR permitting discounted placement** updates/tests cart drawer, cart page, checkout, guest order detail, account order detail, admin order detail, order emails and explicit personal-data export fields. These generic readers live outside feature slices and work after removal.
- Cart/checkout host the feature's labelled Promo code control; drawer shows generic savings/link to cart. No nested checkout form, no enabled apply on empty cart. Busy disables repeated writes/submission; failed replacement retains prior code, inline translated error retains focus; aria-live announces success/removal. 429 shows wait; network failures offer retry.
- Shared cart/checkout state owns response version/identity; code/quantity/account changes invalidate quote and consent together, discard stale responses, refetch options, display fresh payable total. No optimistic/browser money arithmetic or code in localStorage/URLs. Off-after-render 404 refreshes config/cart and hides control.
- Enabled-only lazy controls/messages, no empty wrapper; uk/en feature keys and parity tests. Generic historical discount keys remain in core app messages. Reuse UI tokens/Button/Form/Alert/PriceText/LiveRegion/Dialog, keyboard/touch/responsive conventions; no new design system/tokens.
- Admin Sales: filtered list, type/currency/target/date/minimum/sale/limit editor, inactive create/explicit activation, revision conflict preserves inputs, deactivate/delete confirmation and usage links. Show removed targets and timezone/UTC preview; empty/loading/error/no-permission states. No component refund editor.

## 12. Contracts and sibling checkout work

Intended minor additive change: no-coupon behavior, v2 hashes, gross line invariant, signed discountTotal, shipping threshold and amount-only refunds stay compatible. Optional new fields; old clients with a newly selected code receive cart_changed until consent is supplied. Any incompatible old-field/threshold/replay/refund change is outside approval and needs SemVer/migration treatment.

Publish the contract as the "Pricing extension points" section of `docs/contracts/README.md` (see §16); update contract index/api/config/events/slots, cart/orders/shipping API docs, core OpenAPI/client, feature API docs, file/module docs, privacy inventory/guide, README/removal/seed docs, CHANGELOG and HANDOFF in each implementation PR. Preserve existing four fork-owned slots. No other document changes in this planning task.

| Shared surface with payment-choice sibling | Coordination |
|---|---|
| Checkout service/input/schemas/fingerprint/repository | One shared extension layout/version, one writer per shared file; code-free v2 compatibility and both extensions tested together before integration. No independent competing v3 formats. |
| Order schema/migration journal/core snapshots | Sequential journal assignment and rebase; discounts do not write payment-method selection. |
| Checkout-page/store/form, api-client/OpenAPI | Payment sibling owns choice semantics; discounts owns control mount/consent/summary; combine and regenerate contracts after integration. |
| Payment-create/provider tests | Assert immutable payable amount; no new provider/method/status behavior here. |

Sibling final names/plan/merge order remain unverified. Combined acceptance: code/no code × approved payment choices, zero-total manual, changed code at same total, changed allocation at same total accepted, changed method, replay with original cleared cart/principal, expiry/late-payment. Any COD lifecycle alteration must preserve approved use-release rule or return for approval.

## 13. Delivery: independently green PRs

Every PR has independent read-only review, docs and actual verification; money/security show failing-then-passing tests. High-risk auth/migration/payment work gets required extra review. Common **V**: existing `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm check:boundaries`, `pnpm check:env`, `pnpm test`, `pnpm check:docs`. Record separate exit codes; real integration uses one owner per `_test` DB plus Redis/Meilisearch.

| PR | Owned scope (with tests/docs) | Green acceptance before next PR |
|---|---|---|
| 1. Pure pricing and shipping seam | Core pricing/pipeline/allocation, totals/quote and exports/contracts | TDD rounding/ties/reordering, caps/negative/overflow/currencies/JPY/KWD, conservation, gross identity, threshold parity and MAX_AMOUNT + shipping 1 − discount 1. V; existing quote wrapper preserves code-free behavior until host integration; no feature activation. |
| 2. Generic placement, replay and all readers together | API-kit ports/exports, host pricing, cart/checkout/shipping, core schema/migration/snapshots, generic storefront/admin/email/privacy readers, client/OpenAPI | Fixture adjuster drives actual writer **and replay path in this PR**; all §11 readers tested before discounted placement is reachable. Real DB transaction/lock/rollback/constraints, legacy signed discounts/unavailable allocation, same-code same-total changed-allocation consent, exact v2/no-code and extended replay, original-principal isolation. Up/down/up/down, drift, OpenAPI freshness, V, generic e2e. No production coupon activation. |
| 3. Coupons backend and historical lifecycle | Feature package/migration/controllers, host ordinary limiter/usage/release events, proposed permission, feature-owned seed command, matrix/CI/production smoke | TDD scope/removed targets/minimum/sale/free-shipping table; last-use independent-cart and same-customer contention; separate post-lock count, date/TTL after wait, category edits, rollback, deferred expiry, paid cancellation/late refund. CSRF/ownership/permissions/outage removal; provider aggregate refund cap/LiqPay/zero-total tests. Real discounted-history fixture below; migration cycle, inventory/FK absence, V. Flag off by default; enabling requires PR 2 readers green. |
| 4. Control-only registry and coupon storefront slice | Storefront validator/types/generator, exact dependency rule, shared stores/mounts and coupon controls/messages/e2e; CI/matrix deletion list | Enabled-only/control-only/server-safe/absent-wrapper tests; uk/en apply/remove/replace, every shipping state, stale quantity/identity response, expired code, 429 and Redis outage, refreshed consent and off-mode history. V, storefront e2e with E2E_FEATURES=coupons, visual CI; read installed Next docs before coding. |
| 5. Coupon admin slice | Admin feature list/editor/report/messages/e2e, matrix deletion list/CI, feature docs | CRUD/revision/activation/permissions/removed targets/timezone/currency; exact integer report > safe range and unattributed refunds. V, ADMIN_E2E_FEATURES=coupons e2e, bundle budget, combined-feature smoke. No refund allocation/editor PR. |

- Add enabled e2e/CI **as each slice lands**, not at the end: PR 3 wires coupon-enabled API/harness coverage, PR 4 explicit storefront spec run with `E2E_FEATURES=coupons`, PR 5 explicit admin spec run with `ADMIN_E2E_FEATURES=coupons`. Root `pnpm test:e2e` alone does not select these. Preserve blog/default coverage; test combined `example,blog,coupons` and extend current matrix names rather than silently changing required checks.
- **PR 3 disposable-DB historical fixture:** migrate once with coupons, create targeted category/product/variant fixtures and discounted order/payment; keep original cart/principal/request and the **same database** through disable, then rebuild without coupon package/slices. Do not invoke resetting `ensureMigrated` between phases. Exercise guest/account/admin history, email/export, exact replay, amount-only refund and catalog deletion while off and deleted; assert order/snapshot identity survived. Choose independently deletable catalog fixtures so ordinary catalog lifecycle restrictions are not confused with coupon FKs.
- On that previously-enabled/off DB explicitly delete a targeted category, eligible draft product and removable variant; target tables remain present in the off phase. Assert success, missing-target nonmatch after re-enable and “target removed”. PR 3 also wires coupon production-image smoke in existing deploy-smoke CI, including history after disable; later slices extend it, not defer initial wiring.
- Fresh-off DB (no coupon tables), historical-off DB and deleted-build fixture are distinct. File-deletion checks use `CI=true` and an explicitly disposable checkout only. Core tests use synthetic adjusters; coupon-owned tests disappear with the feature. Checks must not erase historical fixture via migration-set reconciliation.

### Demo seed decision

The smallest compliant option is a **feature-owned command**, not a generic seed hook: **new** `packages/features/coupons/src/seed.ts` plus package script `seed` (planned invocation after build: `pnpm --filter @fluxkit/feature-coupons seed`). It owns demo data and opens/closes its DB connection using existing dependencies; calls the same feature creation validation/writer as admin, without importing API internals. Require `FEATURES_ENABLED` to include coupons and migrations ready; refuse production and names outside `_test/_dev/_demo/_local` before writes. No production override needed for this demo command.

Create inactive, whole-order 10% `DEMO10` (1000 basis points), no minimum/limits, default sale exclusion. Lookup normalized unique code; if present leave it entirely unchanged, including tombstone, edits or activation; report created/existing, fail loudly on real error. Feature-owned tests prove second run no-op, disabled refusal and guards; tests create active fixtures separately through the same service. Document in feature README and `seeds/README.md`; root seed runners remain feature-free. This ships actual demo seed data/execution, not manual admin instructions.

## 14. Risks and approval scope

| Risk / limitation | Mitigation or accepted trade-off |
|---|---|
| Hot-code contention/history count | Parent lock, indexed separate count, bounded timeouts; benchmark before adding counters. Throughput unverified. |
| Catalog/stock races | Shared tree → product → variant → coupon ordering, no remote I/O while locked; tests for edits, independent carts and rollback. |
| Redis outage | Ordinary per-process fallback keeps apply/remove available; weaker cross-instance guessing protection accepted during outage (and ordinary memory mode). |
| Same-total edits | Code/total consent intentionally accepts allocation changes at unchanged payable total; stored allocation is authoritative. |
| Legacy/direct SQL/refunds | Legacy allocation unavailable; row checks/immutability plus transactional reconciliation, direct SQL responsible for cross-table sums. Amount-only refunds cannot prove remaining per-item balance. |
| Removal/privacy | Core history/export survives; no catalog target FK or feature-owned use/identity ledger. Account erasure/new-account limits remain imperfect. |
| Provider/tax/sibling | No tax engine/net fiscal basket; stub tests cannot prove live provider behavior. Coordinate fingerprint and lifecycle with payment-choice sibling. |

Owner approval covers coupon flag, ORM-neutral pricing/cart/usage/control contracts, **new discounts.manage permission and role grants (auth change, Q3)**, core/feature migrations, money/consent/use rules, snapshots/API/events/privacy and CI coverage. Control-only slice variant and single-code stacking restriction are already orchestrator decisions. No implementation, commit, push, deploy, destructive operation or next task is authorized by this plan revision.

Source review only: no runtime tests/build/migration/browser/CI/provider call run for this edit. All implementation acceptance above remains unverified until the corresponding PRs. Owner approval was given on 2026-11-30 (section 15).

## 15. Owner questions

1. **When should a promo-code use become available again?** A. On unpaid cancellation or expiry (recommended); B. On unpaid expiry only, not cancellation; C. Never return a use after order placement.
2. **Should codes apply to sale items by default?** A. Exclude sale items with a per-code opt-in (recommended); B. Include sale items with a per-code opt-out; C. Always exclude sale items without override.
3. **Who may create, activate and edit coupons?** A. Owner and manager via new permission `discounts.manage` granted to both (recommended); B. Owner only; C. Reuse `orders.write`.
4. **How should per-customer limits treat guests?** A. Require sign-in for limited codes; guests may use codes without per-customer limits (recommended); B. Allow guests using email identity shared with accounts; C. Disallow all codes for guests.

Q1 changes count/release events/tests; Q3 determines management guards/grants; Q4-B requires revised privacy design before implementation. No answer is inferred from silence.

**Owner answers (2026-11-30, relayed verbatim by the orchestrator session: "Approve, все рекомендации (Recommended)"):** 1A (a use is released when an unpaid order is cancelled or expires), 2A (compare-at items excluded by default, per-code opt-in), 3A (new `discounts.manage`, granted to owner and manager), 4A (codes with a per-customer limit need a signed-in customer; guests may use codes without one). The approval covers the scope listed in section 14.

## 16. Review log

Architect: Codex `gpt-6-astra`. Reviewer: Codex `gpt-6.2-sol` (different model). First review verdict: **rework**; resolutions below follow the orchestrator's decisions. Re-review verdict: **approve after fixes** (F3 no-method row, M1 payer change at same total, M2 per-customer limit facts); the orchestrator applied those three fixes in §§4.1, 5.2, 6.2, 6.3.

| Finding | Resolution |
|---|---|
| F1 blocker | Target UUIDs without catalog FKs; validate writes, mark removed targets, test deletes on prior-on/off DB. |
| F2 major | Gross shipping quote, original threshold base, one final computeOrderTotals check/negative adjustment; max/currency/parity tests. |
| F3 major | Five-state shipping table; positive benefit gates locked cap/use; recipient-paid switch keeps no_benefit code and fresh total. |
| F4 major | Orchestrator simplification: expectedTotal + discountCode, same-total allocation acceptance, exact code-free v2/shared extension, no order selection JSON, original cart/principal replay. |
| F5 major | Explicit READ COMMITTED, separate post-lock count and post-lock eligibility/TTL clock; contention/edit/rollback/expiry/payment tests. |
| F6 major | Same-order composite FK, UNIQUE order_id, row CHECKs/immutability and one writer; no deferred triggers/backfill UPDATE; legacy unavailable. |
| F7 major | Refund allocation table/API/editor and old refund PR removed; amount-only aggregate cap/net line evidence retained. |
| F8 major | ORM-neutral caller-owned read contract, bound usage port, narrow cart port, reused CSRF/no-store and private limiter; export tests. |
| F9 major | Approved control-only slice, exact controls.generated.tsx exception, shared cart/checkout state and quote/consent invalidation. |
| F10 major | Ordinary apply/remove named windows with per-process fallback; no strict Redis dependency/503, outage removal test and risk stated. |
| F11 major | Gross lines/shipping + discount lines + payable everywhere; all readers/email/export land with first discounted placement. |
| F12 minor | Exact integer-string aggregates by currency, >safe-integer test, unattributed payment refunds separate. |
| F13 minor | Distinct release choices, management-permission question/approval; four business questions, stacking fixed outside questions. |
| F14 major | Writer/replay/fixture/readers together; enabled CI per slice, persistent disposable historical DB and production-image smoke in backend step. |

**Implementation deviations (PR 2, recorded by the orchestrator).** (1) No `request_fingerprint_version` column: the version lives inside the hashed v2/v3 text, as payment choice (#372) already does. (2) The contract is the "Pricing extension points" section of `docs/contracts/README.md`, not a new `pricing.md`. (3) Adjusters return limits as facts (`DiscountUsageLimits`); the host runs caps, counts and the use lock, so plan 4.1's transaction-bound usage port in the kit became a host-private port plus the public read-only `DISCOUNT_USAGE` reader for admin limit edits. (4) Code normalization is core (`normalizeDiscountCode`, `DISCOUNT_CODE_PATTERN`), shared by the host and features. (5) Consent: `expectedDiscountTotal` is the chosen shipping option's signed `discountTotal` (zero or negative), or the cart's when there are no options (digital-only `options: []`); this replaces §6.3's "merchandise + shipping savings" (positive) wording. (6) Review of PR 2 (F2): the per-cart window is keyed by the resolved owner and counted after `resolveShopper` (an invalid session cookie falls back to the guest cart's window; a customer's sessions share one); the per-address window stays before any lookup. (7) Review of A3: the `discount.redeemed`/`discount.released` payloads also carry `source` (the feature's code; additive, not personal data); payment method discovery prices the cart's code with the chosen method like the placement; a `shipping_changed` with a code carries the option quoted with the cart's discount (no `cart_changed` fallback was needed). (8) A4: account and admin order summaries also carry `discountTotal`, `discounts` and the savings.

**PR 3 decisions (orchestrator sign-off 2026-11-30, C1 review; (a) is the owner's).** (a) OWNER decision (2026-12-01, relayed by the orchestrator: "Разрешаю"): the feature-owned specs that need the real API host (cart, checkout, use counts, the use lock, the admin guard, payments) live in `apps/api/src/test/feature-coupons/` and are deleted with the feature (packages never import apps); this host folder is part of the feature's removal list (README, `deleted` matrix mode). AGENTS.md section 2.1 is unchanged. (b) A code outside the coupon pattern answers `400 validation_failed` at the store route before the host is asked: it is never looked up and is not counted in the `couponApply`/`couponRemove` windows (no lookup, so nothing to enumerate). (c) Lock mode: the adjuster's placement lookup takes `FOR SHARE` on the coupon row, not `FOR UPDATE`, so placements of a popular code without limits do not queue on one row while they hold cart, variant and pool resources; admin writes take `FOR UPDATE`, so an edit waits for the placements holding the row and a placement waits for an edit (one committed revision per placement). The use limit is serialized by the host's `serializeDiscountUses` advisory lock. Lock order stays coupon row -> use lock -> inventory, never upgraded. Amended by the C2 review (M1, 2026-12-01): row locks have no fair queue, so a stream of placements holding `FOR SHARE` could starve an admin `FOR UPDATE` for ever. A fair heavyweight key comes first: the placement takes `pg_advisory_xact_lock_shared(hashtextextended('coupon-def:' || code, 0))` through the `TransactionReadPort` before its `FOR SHARE` lookup; an admin write reads the coupon's (immutable) code, takes `pg_advisory_xact_lock` on the same key, then `FOR UPDATE` on the row. Lock order, placements and admin writes alike: category tree -> products -> variants -> coupon key -> coupon row -> use lock -> inventory (also in the coupons README and `docs/contracts/README.md`). Spec: two connections re-taking the shared key and an overlapping `FOR SHARE` in a loop; a PATCH finishes within 2 s.

(d) C3 checklist (complete, C2 review M4, 2026-12-01; C3 is built against it): same-customer contention on a per-customer limit; a real category-scoped coupon placed while a category move holds the tree lock; deferred expiry and a late payment success keep the use; a late refund keeps the use; the combined `example,blog,coupons` matrix run (`on` mode: coupon migration and tables, `GET /admin/coupons` guarded, `PUT /store/cart/coupon` exists, `features` lists coupons) and the `off` mode (`/store/cart/coupon` and every `/admin/coupons*` route `404`, no coupon table and no `drizzle.__drizzle_migrations_feature_coupons`); `packages/features/coupons` and `apps/api/src/test/feature-coupons` in the `deleted` mode's removal list; the historical fixture (one disposable `_test` database: migrate with coupons, independently deletable category, draft product and removable variant targeted by coupons, discounted guest and account orders with a payment; then coupons off on the SAME database without a resetting `ensureMigrated`: guest, account and admin history, the order mail render, the personal-data export, exact replay with the original cart and principal, an amount-only refund, and deleting the targeted category, product and variant; order and snapshot identity unchanged; re-enabled: the removed targets match nothing and the admin read marks them removed; the deleted build in the `deleted` matrix mode against such a database); deploy-smoke with coupons enabled on the production images, including history after disabling; the feature-owned demo seed command with its tests (a second run is a no-op, refusal while disabled, the database-name and production guards, an edited or deleted `DEMO10` untouched) and `seeds/README.md`; the M1 fairness spec and the m2 race spec (a placement holding its share locks commits a use while a `totalLimit` edit to the previous count waits: `409 coupon_limit_below_uses`). The acceptance list is no longer reduced (OWNER decision 2026-12-01, relayed by the orchestrator: "Добавить сейчас"; it replaces the orchestrator's earlier drop of these four): with real coupons, `coupons-payments.spec.ts` covers the LiqPay single refund (a LiqPay-shaped test provider: signed form handoff of the discounted 900, `901` refused `refund_exceeds_remaining`, one partial refund accepted, a second refused `refund_not_allowed`) and the zero total (a 100 % code: no online attempt, marked paid manually with 0, the use kept); `coupons-redis-outage.spec.ts` covers the Redis-outage removal (an applied code deactivated, Redis disconnected, `DELETE /store/cart/coupon` through the per-process fallback, then a code-free checkout at the full total); the refund cap is checked by the history fixture (each refund probes what is left plus one; the `deleted` check refunds exactly the remainder up to the discounted total). The storefront e2e of PR 4 still adds the outage removal through the UI. The `deleted` matrix mode also runs the feature's down script (README removal step 2, copied before the package is deleted) on the kept database before the core history check, which asserts the coupon tables are gone, the feature journal records no migration and the history survives.

(e) New API kit ports of PR 3 (C2, reshaped by the C2 review M2, 2026-12-01; plan 4.1 rules out a caller-provided Drizzle transaction, plan 14 approved ORM-neutral contracts): `DISCOUNT_ADMIN_WRITES` (`run(work)`: the HOST opens one READ COMMITTED transaction per admin write of a discount feature and hands it a scope bound to it: `lockTargets(kind, ids)` with the placement's catalog locks, `limitFacts(source, id)` under the host's use lock on the same transaction (no second pool connection, review m1), and the transaction itself as the `FEATURE_DATABASE` kind of handle (ADR 0049) for the feature's own rows and its key and row locks; the scope expires with the transaction) and `DISCOUNT_HISTORY` (a definition's orders and the source's report from core order history, read-only, no personal data, each call one REPEATABLE READ snapshot). `DISCOUNT_TARGETS` keeps only `findExisting` (no lock) for removed-target marks; `DISCOUNT_USAGE` (PR 2) stays as a public contract, no longer used by the coupons feature, and is deprecated (2026-12-01, final review) in favour of the scope's `limitFacts`: kept until a major release, not recommended for admin limit edits. The scope's `database` is the transaction behind an expiring proxy: any use after `run` settled throws (final review).

**Implementation notes (PR 4, the developer, 2026-12-01; for the reviewer).** (1) `StorefrontFeature.navigation` and `sitemap` became optional so a control-only manifest names only `name`, `controls` and `messages` (consumers treat absent as none; the blog's manifest is unchanged). (2) The `features` message namespace stays server-only; the cart and checkout routes pass the ENABLED control slices' own texts with the control (`features/enabled-controls.ts`), so a disabled feature's texts never reach a page. (3) Controls are a lazy chunk (`React.lazy` over the generated `import()`), but the build still compiles every slice on disk (the enabled state is runtime `GET /store/config`, as for the blog): with coupons off the default build ships the chunk file and no page loads it (`coupons-off.e2e.ts`). (4) The shared-store mutation is a generic `CartStore.writeExtension` (the feature's request numbered with the store's other requests; a dropped answer is followed by a read), the checkout blocks with a new `cartUpdating` reason while it runs, and a code change forgets `shippingConsent` while the shipping store re-reads the options (the existing invalidation); `needsConfirmation` after a `cart_changed` is kept. (5) The Redis-outage removal is covered through the UI: the e2e starts a second API whose `RATE_LIMIT_STORE=redis` Redis is reached through a relay the test cuts; the off-after-render 404 uses a second API with `FEATURES_ENABLED=` on the same database (`e2e/support/extra-stack.ts`).

**PR 4 review fixes (the developer, 2026-12-01).** Amends note (4): the checkout forgets a pending `shippingConsent` only when the code changed with the success answer of THIS page's `writeExtension` (the cart state's `extensionWriteApplied`); a code change seen from elsewhere (another tab, a background read, the read after a dropped write) keeps the consent and sets `needsConfirmation` (m1; without a pending consent nothing changes). A session change reads the cart through `refreshIdentity`, which drops every answer of a request started before it, also one arriving before its own read (m4). A write's answer dropped because a later feature write's answer was applied is followed by a read. dependency-cruiser limits `registry.generated.ts` to `_feature/feature.ts` and `controls.generated.tsx` to `_feature/controls.tsx` through a dynamic `import()` only. The control disables the action of a `429` for its `Retry-After` wait and ends its busy state on the 404 of a feature switched off. `e2e/support/extra-stack.ts` joins the `deleted` list.
