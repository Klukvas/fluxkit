# Guest orders join the account of a verified email

Status: APPROVED by the orchestrator 2026-12-03 (owner delegated): rev 5 with D1, D2 and D3 as recommended and the two-PR split (PR 1 compatibility, nothing attaches; PR 2 attaching, merged only after PR 1 is deployed and verified on the test server). D1 is a MINOR change of an unreleased contract, with a migration note. Codex Architect reviews (gpt-6.2-astra, high): rev 1 to rev 3 rejected, rev 4 "approve with changes", folded in (section 10).
Branch `claude/guest-orders-claim-376051`. ADR: [0070](../adr/0070-guest-orders-attach-by-verified-email.md) (proposed).

## Goal

Owner (2026-12-03): a guest's orders show up in their account once they own it. Today ADR 0016 and ADR 0017 say guest orders are never attached by email, because the email is unverified. New rule: a guest order joins the account whose address is **verified** and equal to the order's normalized email. Never by phone (no SMS verification).

## Decisions for the orchestrator

- **D1 (auth, red zone): verification needs the account's session.** Today `POST /store/account/verify-email` takes the token alone. Someone can register with another person's address (any address is accepted), and the address holder may click "confirm" in the mail for an account they never created. Today that only marks the address verified. With this plan it would also hand the holder's guest orders to the registrant, who keeps the password and session. Fix: the verify call must come from a signed-in session of the same account. The token proves the mailbox, the session proves the account, so both belong to the same person (or to two people who chose to share). Otherwise the answer is the same `400 invalid_or_expired`, or `401` without a session. The verify page asks to sign in first (sign-in modal over the page; the token stays in the fragment). A mailbox holder who did not register can take the account over with a password reset (it already ends every session, ADR 0031 decision 10), then sign in and verify. **Recommended.** Contract change (store API behaviour, MINOR pre-1.0; `docs/contracts/api.md`, `docs/api/customers.md`, OpenAPI).
- **D2: a persistent marker, written only by session-bound verification.** New column `customer.email_confirmed_in_session_at`, set only by the D1 verification. Attaching requires it; `email_verified_at` alone is never enough. Why not clear `email_verified_at` (rev 3): during a rolling deploy the old API replicas keep serving token-only verification after the migration ran, and an application rollback runs the old code against the migrated schema. Either would recreate timestamps that a later release would trust. Old code never writes the new column, so no old replica and no rollback can authorize an attach. Accounts verified before this change keep `email_verified_at` (privacy scope, admin and suppression unchanged) and can confirm again: resend and verify are allowed while the marker is NULL, and the store account response `emailVerified` reports the marker, so the existing "confirm your email" notice shows for them. In practice there are none: mail verification has never run on a shop we operate. **Recommended.**
- **D3: what attaching exposes** (section 3). The address holder sees in the account what the guest link in their order mail already showed for `ORDER_GUEST_ACCESS_DAYS` (90 days): contact name, phone, both addresses, items, totals, history, plus cancel and pay while unpaid. Attaching makes that permanent and covers orders whose mail was never delivered. **Recommended: accept** (the address is the order's only identity, and every order mail already goes there). Alternative: attach only orders whose guest access is still current.

## Existing functionality found

- **Verification** (ADR 0031 decision 9): `POST /store/account/verify-email` (`account-email.service.ts` `verifyEmail`) consumes an `email_verification` token under the customer row lock (`findByIdForUpdate`, `FOR UPDATE`) and sets `customer.email_verified_at`. It is public (token only, `account-email.controller.ts:79`); the storefront page reads the token from the fragment and needs a confirmation click. Tokens are issued only when the outbox is enabled (`CustomerAuthTokens.issue` -> `disabled` with `EMAIL_PROVIDER=none`). The account email is not editable; no admin action sets `email_verified_at`. Password reset confirm ends every session.
- **Normalization:** `customer.email` and `sales_order.email` both have `CHECK email = lower(btrim(email))`; equality of the columns is the match.
- **Guest origin.** A guest order has `access_token_hash` set (ADR 0017); a signed-in customer's order never has one (CHECK `sales_order_customer_or_token_check`). After a customer is deleted (ADR 0019) their orders keep `email` with `customer_id` and the token both NULL (`checkout.spec.ts:1043`), so `customer_id IS NULL` alone does not mean "guest". Retention and erasure clear the token together with the contact (CHECK `contact_erased_at IS NULL OR access_token_hash IS NULL`).
- **Code that reads "guest" from `customer_id`:** `OrdersService.guestMayOpen` (lookup, guest cancel, guest payments through `store-payments.service.ts`), `checkout-order-writer.ts:323` and `:334` (replay admission and token renewal), `admin-order-view.ts:249` `isGuest` (drives `order-mail.handler.ts:118` `recipientKind`), `orders.repository.ts:226` (guest open-order count), `privacy/subject.ts:59` (guest scope), `pricing/discount-usage.port.ts:104` and `:123` and `packages/features/coupons/src/admin-terms.ts:160` (per-customer coupon uses).
- **Open-order limit** (ADR 0024): guest key `email = :email AND customer_id IS NULL` under the guest email advisory lock; customer key `customer_id = :customer` under the customer's cart lock. Published in `docs/contracts/config.md:46`.
- **Lock order today:** customer row (`FOR UPDATE` in sign-in, verification, password flows, deletion, erasure; `FOR KEY SHARE` first in a customer checkout) -> cart rows (sign-in merge locks both carts in id order) -> guest email advisory lock (checkout only) -> catalog -> inventory -> inserts. Erasure: customer row -> orders by id -> mail rows. Replay locks the cart and may update the order before the email lock. No order-row holder (mark paid, expiry, cancel, COD, payment facts, retention) waits for a customer row or the email lock (reviewer's map). Unrelated existing inversion: admin mail resend locks a mail row before inserting a row with customer/order foreign keys (`email-admin.service.ts:229`, `:263`); not touched here.
- **Checkout** runs `READ COMMITTED` explicitly (`checkout.service.ts:148`); other transactions inherit the database default (`common/transaction.ts:24`).
- **Privacy scope** (ADR 0035, core `privacySubjectScope`): a customer with a VERIFIED address already reaches the guest orders and guest mail of that address. Export uses one SQL `OR` per subject, so an order is listed once whichever branch reaches it. Export enumerates order timestamps (`personal-data.reader.ts:255`, `packages/core/src/privacy/export.ts:392`, `docs/contracts/personal-data-export.md`).
- **Order mails:** variables carry no phone, street, token or link (`order-mail-variables.ts`); the rendered guest mail has the guest link (token derived from order id and idempotency key, `email-links.ts`), a customer mail has the account link. CHECK on `email_message`: guest mail has `customer_id` NULL (`database/schema/email.ts:184`).
- **Status journal** `order_status_change` records status transitions only. Not a fit for an ownership change.
- **Modules:** the orders module is global and registered dynamically (`orders.module.ts:64`); customers does not import it today; orders imports only `customers/auth` files. dependency-cruiser no-cycle rule `.dependency-cruiser.cjs:205`.
- **e2e:** `apps/storefront/e2e/support/mailbox.ts` and `account-email.e2e.ts` verify through the fake provider's capture file.
- Latest migration on `origin/main`: `0033_customer_optional_names`; latest ADR on main 0068. The saved-addresses session owns migration 0034 and ADR 0069 (orchestrator, 2026-12-03), so this plan takes migration **0035** and ADR **0070**; if either lands first, take the next free number (check `origin/main` right before generating).

## 1. When orders are attached

One operation, **`attachGuestOrders(tx, customerId, reason)`** in a small `GuestOrderAttach` provider exported by the orders module (customers injects it; no import cycle, checked by `pnpm check:boundaries` and the app bootstrap):

1. Re-reads the customer under the caller's row lock: active and `email_confirmed_in_session_at` set (D2), else nothing.
2. Locks the matching orders by id: `SELECT id FROM sales_order WHERE email = :email AND customer_id IS NULL AND customer_attached_at IS NULL AND access_token_hash IS NOT NULL ORDER BY id FOR UPDATE` (guest origin, live contact, never attached before; any status). A fresh statement, so under `READ COMMITTED` it sees every order committed before it starts. An order attached to an account that was later deleted without erasure (raw `ON DELETE SET NULL`) is never attached again, so its timestamp is never overwritten.
3. `UPDATE ... SET customer_id = :customer, customer_attached_at = :now WHERE id IN (...) AND customer_id IS NULL AND customer_attached_at IS NULL`, with `now` read from the clock **after** the locks.
4. Logs `Guest orders attached: <n> (<reason>)`; nothing when `n = 0`.

Idempotent: a second run finds nothing. A former customer's order (no token) never matches (rev 1 blocker).

| # | Moment | Why |
|---|---|---|
| (a) | **Email verification** (session-bound, D1), in its transaction after `email_verified_at` is set | The main path: the person proved mailbox and account together. |
| (b) | **After a guest checkout commits** whose email belongs to an active, verified account | Orders placed later while signed out or on another device appear without a new sign-in. Own short transaction after the commit (below). |
| (c) | **Successful sign-in** of a verified customer, in the sign-in transaction after the cart merge | Safety net: orders whose (b) failed, orders placed while the account was deactivated. Never on a refused sign-in. Registration does not attach (the account is unverified). |

Not chosen: attaching on every account order read (a write and a customer-row lock on a read path); a backfill migration ((c) covers existing verified accounts at their next sign-in).

**(a) in detail.** The verification transaction is pinned to `READ COMMITTED`. Order: customer row `FOR UPDATE` -> token checks and consume -> `email_verified_at` (if NULL) and `email_confirmed_in_session_at` -> **guest email advisory lock of the address** (its own statement; new, ADR 0024 had checkout as the only taker) -> `attachGuestOrders`. D1 binding, at every exit including the two "already used" `204` exits (before and inside the lock): the token's customer must be the session's customer, and those exits now test the marker, not `email_verified_at`. A used token with the marker NULL (a legacy or old-replica verification) answers `400 invalid_or_expired`, so the page offers resend instead of a false success. Inside the lock the session (not revoked, not expired) and the token are evaluated again with a fresh clock, so a password reset, a revocation or an expiry while the request waited takes effect.

**(b) in detail.** It runs only for a NEW guest order (`201`, not a replay), after the response is sent: the checkout outcome carries the new order's id privately (never in the body), and the controller registers a one-shot `finish` listener on the response that starts a supervised background call; it never awaits it, so a slow lookup, pool wait or lock can never delay or change the checkout answer, its cookie or its token. The call: if `SELECT id FROM customer WHERE email = :email AND email_confirmed_in_session_at IS NOT NULL AND is_active` finds an account, a new `READ COMMITTED` transaction with `lock_timeout` 200 ms takes that customer row `FOR UPDATE` and calls `attachGuestOrders` (which re-checks active and verified under the lock). Any failure is caught and logged with a code only (`Guest order attach after checkout failed: <code>`). The order then waits for the next (b) of that address or the next sign-in (c). No persisted retry job: (c) is the durable catch-up. Tests wait on a test-only completion hook of the service, not on timing.

**Why (b) is not inside the checkout.** Setting `customer_id` at insert takes `FOR KEY SHARE` on the customer row (foreign key) while the checkout holds its cart, the email lock and inventory. Sign-in holds the customer row `FOR UPDATE` and then waits for the browser's guest cart (merge), so a sign-in and a guest checkout from the same browser would deadlock.

**The verification vs checkout race is closed by the email lock.** If the checkout holds the lock first, verification waits until the checkout commits, and its attach statement (started later, `READ COMMITTED`) sees the order. If verification holds it first, the checkout waits at its email lock until verification commits, so its step (b) reads the account as verified and attaches. A slow (b) that times out is caught by (c).

**No cycle.** Verification: customer -> email lock -> orders. Step (b) and (c): customer -> (carts, in (c)) -> orders. A guest checkout never waits for a customer row (its order is inserted with `customer_id` NULL) and holds no existing order row while it waits for the email lock (replay returns before it). Sign-in never takes the email lock. No order-row holder waits for a customer row or the email lock. Erasure takes customer -> orders by id, the same direction.

**Inactive accounts:** never attached to; on reactivation the next sign-in (c) attaches what was placed meanwhile.

## 2. What attaching means

- **Schema (migration 0035, red zone):**
  - `sales_order.customer_attached_at timestamptz NULL`: when a guest order joined an account. Together with the token it marks guest origin. CHECK `customer_attached_at IS NULL OR access_token_hash IS NOT NULL OR contact_erased_at IS NOT NULL` (only guest orders are attached; erasure may clear the token later). No ordering CHECK against `placed_at` (clocks differ; rev 1 finding).
  - Replace `sales_order_customer_or_token_check` with `customer_id IS NULL OR access_token_hash IS NULL OR customer_attached_at IS NOT NULL`: a token stays forbidden on an order placed by a signed-in customer.
  - No new index (`sales_order_email_idx`, `sales_order_customer_id_placed_at_idx`).
  - D2: `customer.email_confirmed_in_session_at timestamptz NULL`, CHECK `email_confirmed_in_session_at IS NULL OR email_verified_at IS NOT NULL`. No data change; down drops the column. During a rolling deploy or after a rollback, old replicas do not attach, and for attached orders they answer the guest link with `404` (they still require `customer_id IS NULL`) until the new release serves again. Transient, documented in the PR.
  - Down, in one transaction with `LOCK TABLE sales_order IN SHARE ROW EXCLUSIVE MODE` (no attach writer runs meanwhile): `UPDATE sales_order SET customer_id = NULL WHERE customer_attached_at IS NOT NULL` (they were guest orders: exactly the pre-feature state), restore the old CHECK, drop the column, delete the migration row. Up, down, up, down tested. Specs that pin the journal tail and migration count are updated (`customer-optional-names-migration.spec.ts:23`, `migrate-entry.spec.ts:206`).
- **Guest access helper:** `hasGuestAccess(order) = access_token_hash IS NOT NULL AND (customer_id IS NULL OR customer_attached_at IS NOT NULL)` in one place (TS and SQL), used by:
  - `guestMayOpen`: lookup, guest cancel, guest payment create, status and handoff (`store-payments.service.ts:227`), guest payment-method change (`payment-method.service.ts:57`). The guest link keeps working after attaching, for its normal lifetime.
  - replay admission and token renewal for a guest owner. The replay keeps the cart and fingerprint requirement. Renewal becomes a conditional write (`WHERE id = :id AND request_fingerprint = :fingerprint AND` guest access live). A miss (e.g. an erasure that cleared the token meanwhile) answers the existing `409`, never a CHECK failure. This also closes a pre-existing race between replay and erasure in the code being touched.
  A signed-in customer's order still answers `404` to lookup and guest cancel (no token).
- **Two separate facts on the admin view and the plugin read port** (`packages/core/src/orders/read-port.ts:302`):
  - `isGuest` keeps its published meaning "placed without an account", now read from the placement journal row (`order_status_change` with `from_status` NULL, `actor_type = 'guest'`, written by `recordPlacement`). That fact is immutable, so it stays right after attaching, after erasure clears the token, and for a deleted customer's order (`customer`). The admin label "Guest order (no account)" becomes "Placed as a guest" plus, when `customerAttachedAt` is set, "added to the customer's account on <date>" (uk, en).
  - New `customerAttachedAt` (nullable) on the admin view and the read port: additive.
  - Mail routing reads the current owner, not `isGuest` (next bullet).
- **Counts follow how an order was placed, not its current owner:**
  - open-order guest key: `email = :email AND (customer_id IS NULL OR customer_attached_at IS NOT NULL)`, i.e. exactly today's rows plus attached ones (today's rows include a deleted customer's tokenless orders, unchanged). Customer key: `customer_id = :customer AND customer_attached_at IS NULL`. Attaching changes neither count, so the ADR 0024 race argument (each key serialized by its own lock) is unchanged. Typing a verified address at a guest checkout still uses that address's guest allowance. `docs/contracts/config.md` `MAX_OPEN_ORDERS` text updated.
  - coupon uses (`discount-usage.port.ts`): an attached order counts toward **total** uses and never toward any **per-customer** count or the per-customer maximum, before or after attaching. Both facts are computed in the host query. The shared `held` CTE stays unfiltered for totals, and the per-customer aggregates add `customer_attached_at IS NULL`. `coupons/src/admin-terms.ts` only compares the numbers the host computes, so the feature package does not change. Coupon behaviour stays exactly as today. Money-adjacent: TDD, the failing test first (section 6). The real-coupon test lives in the coupons package (removed in the `deleted` matrix mode); core tests use the fixture feature.
- **Mails after attaching:** the order-mail handler picks the recipient from the current owner at enqueue time: `customer_id` set -> customer mail (`recipientKind=customer`, account link); NULL with a token -> guest mail (guest link); NULL without a token -> as today. The ownership snapshot of the first successful enqueue decides; event and template dedupe already prevents a second mail if attaching commits between the read and the enqueue, and both shapes satisfy the `email_message` CHECK and stay in the verified customer's privacy scope. Admin resend copies the original recipient kind, as today. Mails enqueued before attaching stay guest mails. `docs/contracts/email-templates.md` updated (a token-bearing order is no longer always guest mail). After a down migration, account links already delivered for attached orders lead to "not found"; the guest link still works.
- **Customer view:** list, detail, cancel and pay through `customer_id`, as for any account order. The store order view does not show `customer_attached_at`.
- **Record:** `customer_attached_at` on the order. No `order_status_change` row (status changes only), no domain event (no consumer; an event is a public contract). Logs: reason code and count only.
- **Admin:** an attached order appears in the customer's admin detail through `customer_id`. The customer-filter texts that say "guest orders never match" are corrected: operation and parameter (`admin-orders.controller.ts:40`, `:78`), response schemas (`admin-orders.schemas.ts:184`, `:226`), typed client (`packages/api-client/src/admin-client.ts:184`). `docs/api/openapi.json` is regenerated. No admin UI change.

## 3. Privacy

- **Inventory:** `sales_order.customer_attached_at` classified like `paid_at` (pseudonymous, D8, included, keep).
- **Export:** `customerAttachedAt` added to the order section (reader, core builder, `docs/contracts/personal-data-export.md`, additive). Each order is listed once (the scope is one SQL `OR`); a spec proves it.
- **Erasure:** unchanged code. Attached orders are reached through `customer_id`, unattached guest orders through the verified address, as today. Deleting the customer sets `customer_id` NULL and anonymises the contact; `customer_attached_at` stays (no personal data).
- **Retention:** clearing the contact keeps `customer_id`, so an attached order stays linked to the account after retention, like every account order. An unattached guest order leaves the address's scope at that point. Accepted: an attached order is an account order.
- **Someone typed another person's email at a guest checkout (D3).** The order mails already go to that address and carry the guest link. For 90 days that link shows the holder the full order: contact name, phone, both addresses, items, totals and history, and it allows cancel and pay while unpaid. The holder can already export and erase the order (ADR 0035). Attaching adds two things: the view and the actions outlive the guest link, and they also reach orders whose mail was never delivered (provider off or failed at the time). It adds nothing for the typist: the checkout answer is identical whether or not an account matched, and their own guest link keeps working. The shop treats the address as the order's identity, and the person who typed the address chose it. Recommended: accept and record in the ADR.
- **Gate:** only the D2 marker, written by a session-bound verification (D1). An unverified account never receives orders; phone never matches.
- **Timing:** (b) runs after the response is sent, so the checkout answer and its latency do not depend on whether an account matched. The registration form already reveals whether an address has an account (`409`, ADR 0016); "verified" on top is accepted, checkout is rate limited.

## 4. Without a mail provider

`EMAIL_PROVIDER=none` (the test server today): no verification token is issued and the verify route is off (`EmailDeliveryGuard`), so no account becomes verified. (a), (b) and (c) find nothing and checkout and sign-in behave as today, apart from one indexed select per guest checkout. An account verified while a provider was on stays verified after it is switched off: (b) and (c) still attach for it. Tests cover both cases separately from a never-verified account.

## 5. API and UI

- `POST /store/account/verify-email` needs the account's session (D1). Precedence, as the protected `verify-email/resend` route: store CSRF first (unchanged, `403`), then signed out `401`, then delivery disabled `404` (`EmailDeliveryGuard`), then the shared `passwordResetConfirm` IP limit (`429`), then the token. A token of another account (fresh or used): `400 invalid_or_expired`. Same account, already used and verified: `204` as today. The response stays `204`. This breaks an unreleased contract (pre-1.0, MINOR): `docs/contracts/api.md` and `docs/migrations/` note for clients that verify signed out.
- Storefront verify page: the fragment token stays in the mounted page's memory (never in a URL, the return path or storage). Signed out, the page says "Sign in to confirm your email" and opens the sign-in modal with a token-free return path. After sign-in the same mounted page shows the confirm button. A `401` reopens sign-in. Signed in to the wrong account, the page offers "Not you? Sign out", which signs out in place (no redirect home, unlike the account menu's `use-logout.ts`) and reopens sign-in, so the token survives an account switch. Pending and cached verification results are keyed by the signed-in principal and the token, so a wrong-account `400` is not reused after signing in to the right account. After success, one static i18n line (uk, en): "Orders you placed as a guest with this email now appear in your orders." No count, so no response change. A count ("N earlier orders were added") would turn `204` into `200 {attachedOrders}`; not worth a contract change now.
- Attached orders appear in `GET /store/account/orders` in `placed_at` order. No other shape change.
- Docs: `docs/api/customers.md` (verify needs a session; sign-in attaches), `docs/api/orders.md` (account list includes attached guest orders; lookup/cancel/replay rule), `docs/contracts/api.md`, `docs/contracts/config.md`, `docs/contracts/personal-data-export.md`, OpenAPI.

## 6. Tests

Integration, real Postgres (`apps/api`, new `guest-orders-attach.spec.ts` plus extensions of existing specs):
1. Guest orders in several statuses with address E; register with E: nothing attached. Verify signed in: all attached, `customer_attached_at` set, listed in `GET /store/account/orders`. Guest lookup, guest cancel, guest payment and the guest replay of the same idempotency key (with its token) still work.
2. D1: verify signed out -> `401`; missing CSRF -> `403`; delivery disabled -> `404`; rate limit shared with `passwordResetConfirm`. Another account's session with a fresh token and with a used token -> `400`, nothing verified, nothing attached. Same-account double click -> `204` twice. Password reset while verification waits for the customer lock -> refused. The mailbox holder's password reset ends the registrant's sessions; then sign in, verify, attach. D2: an account with `email_verified_at` but no marker (legacy, or verified by an old replica) gets nothing attached by (a), (b) or (c); its account shows `emailVerified: false`, resend works, and a signed-in verification sets the marker and attaches. Privacy scope and suppression for it are unchanged.
3. A guest order placed after verification is attached by (b) after the response. A stalled (b) (held customer lock, slow lookup) does not delay the `201` or change its token. A same-key retry answers `200` with the same token and one order. The next sign-in attaches the order (c). Deactivated account: (b) does not attach, sign-in after reactivation does. Guest payment-method change on an attached order still works with the token.
4. Never matched: an unverified account (registration, sign-in, checkout); a former customer's order (customer deleted, token NULL, `checkout.spec.ts:1043` fixture) with a new verified account on the same address; an erased order. Mixed case and spaces at checkout still match (normalization). A signed-in customer's own orders get no `customer_attached_at`.
5. A confirmed account (fixture sets `email_verified_at` and the marker) with guest orders placed before it verified: a refused sign-in does not attach, a successful one does.
6. Races, forced with held transactions as in `checkout-concurrency.spec.ts`. Each asserts no deadlock without relying on the checkout's one deadlock retry. The clock gives distinct values per side.
   - verification vs guest checkout of the same address, both interleavings -> attached;
   - two verification clicks, verification vs sign-in -> attached once, `customer_attached_at` unchanged by the second;
   - attach vs account erasure of the same customer;
   - attach vs the expiry job and vs `markPaid` on the same order -> status and ownership both kept;
   - sign-in with cart merge vs a guest checkout from the same cart with a verified address.
7. Open-order limit (`checkout-open-orders.spec.ts`): a guest at `MAX_OPEN_ORDERS` stays blocked after its orders are attached; a signed-in customer is not blocked by attached open guest orders; parallel checkouts of both keys still stop at the limit.
8. Coupons (TDD, failing first): **two** guest redemptions of one code by the same address, both attached, then the coupon gains `perCustomerLimit = 1`. The admin limit change is allowed (the per-customer maximum ignores attached uses), the customer can still use the code once signed in, and total uses count all three. Concurrent placement and attaching keep the totals exact. Host-level tests with the fixture feature; the real-coupon test inside `packages/features/coupons`.
9. Mails: an order mail enqueued before attaching is a guest mail with the guest link; one enqueued after is a customer mail with the account link; an event redelivered across the attach makes exactly one mail; admin resend keeps the original kind; both rows are in the customer's privacy scope; the `email_message` CHECK holds.
9a. Attach and replay edges: an attached order whose account was deleted without erasure is not attached again (timestamp kept). Replay vs erasure clearing the token answers `409`, not a CHECK failure. Admin view and read port: `isGuest` true and `customerAttachedAt` set for an attached order, `isGuest` false for a deleted customer's order.
10. Privacy: export lists each attached order once with `customerAttachedAt`; erasure anonymises it; retention keeps `customer_id`; inventory spec green.
11. `EMAIL_PROVIDER=none`: checkout and sign-in unchanged, nothing attached; an already-verified account still gets (b) and (c).
12. Migration: up, down (attached orders become guest orders again, token kept), up, down; `migrations.spec.ts` historical upgrade snapshots (customer and every whole-order snapshot, e.g. `:1774`, `:2010`) expect the new columns as NULL and keep checking every other field.
13. D2 exits: a used token with the marker NULL answers `400` and resend works; a genuine second click after a bound verification answers `204`. The account export lists `emailConfirmedInSessionAt`.

e2e (storefront, fake email provider): context A places a guest order with address E and keeps its guest link. It registers with E, opens the verification link from the mailbox (signed in), confirms, sees the new line, and finds the order in `/account/orders`. A separate browser context B opens the saved guest link and sees the order (registration merges and deletes A's guest cart, so the link is checked in B). Signed-out path to the end, with the link opened once: open the verify link signed out, sign in to the WRONG account (`400` shown), use the page's in-place "Not you? Sign out", sign in to the right one, confirm, success; no token appears in any navigation URL or in storage. Existing specs updated for D1: the cookie-less verification helper (`account-email-world.ts:119`), `account-email-verification.spec.ts`, `customer-routes.spec.ts` and `account-separation.spec.ts` route inventories, `account-email-secrecy.spec.ts`, the shared-limiter case in `account-password-reset.spec.ts:544`, `account-email.e2e.ts:229`.

Feature matrix: `providers-email-*`, `on`/`off`/`deleted` (coupons) unchanged and green.

Commands before the PR: `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm check:boundaries`, `pnpm check:env`, `pnpm openapi:export` (diff committed), `pnpm test` (full suite on real services), `pnpm test:e2e` for account, checkout and orders specs, `pnpm feature-matrix providers-email-fake`, `providers-email-resend`, `on`.

## 7. Files (step 2)

- `apps/api/src/database/schema/orders.ts`, `apps/api/drizzle/0035_*.sql` + `.down.sql` + journal/snapshot; migration specs.
- New `apps/api/src/orders/guest-order-attach.ts` (+ spec), exported by `orders.module.ts`; `orders.repository.ts` (keys), `orders.service.ts` (`guestMayOpen`), `checkout-order-writer.ts` (replay), `checkout.service.ts` (step (b)).
- `apps/api/src/database/schema/customers.ts` (D2 marker), `apps/api/src/customers/account/account-email.service.ts`, `account-email.controller.ts` (a, D1, resend while the marker is NULL), `account.service.ts` (c), `customer.mapper.ts` (`emailVerified` reports the marker), `privacy/inventory/tables-customer.ts` (marker classified like `email_verified_at`, included in the export), `privacy/export/personal-data-export.service.ts` (`emailConfirmedInSessionAt` in the account export; privacy scope stays on `email_verified_at`).
- `apps/api/src/pricing/discount-usage.port.ts`, `packages/features/coupons/src/admin-terms.ts`.
- `apps/api/src/privacy/inventory/tables-orders.ts`, `privacy/export/personal-data.reader.ts`, `packages/core/src/privacy/export.ts`.
- `apps/api/src/orders/admin/admin-order-view.ts` (`isGuest` from the placement journal, `customerAttachedAt`), `apps/admin/src/messages/{uk,en}/orders.json` and the order detail label, `packages/core/src/orders/read-port.ts`, `apps/api/src/email/handlers/order-mail.handler.ts` (recipient from the current owner).
- `apps/api/src/orders/admin/admin-orders.controller.ts`, `admin-orders.schemas.ts`, `packages/api-client/src/admin-client.ts` (texts), `docs/api/openapi.json`.
- Storefront: verify-email page and its component, `use-fragment-token.ts`, `account-email-flows.ts` (principal-scoped results, `401` handling), the sign-in modal return path (`login-form.tsx`, `safe-next.ts` stay token-free), `messages/{uk,en}`, `account-email.e2e.ts` or a new spec next to it.
- Docs: ADR 0070 + ADR README row, `docs/api/customers.md`, `docs/api/orders.md`, `docs/contracts/{api,config,personal-data-export,email-templates}.md`, `docs/migrations/` note (verify needs a session), `docs/files/api.md`, `CHANGELOG.md`, `docs/HANDOFF.md`, `docs/privacy` docs listing `sales_order` columns.

## 7a. Delivery: two PRs (old replicas and rollback)

A rolled-back or old replica runs old code against migrated data. Old code counts an attached unpaid order against the customer, not the guest allowance, charges attached coupon uses per customer and refuses the guest link of an attached order. So attaching ships only once every serving release understands attached orders:

- **PR 1, compatibility (nothing attaches yet):** migration 0035 (both columns, CHECKs); the guest access helper and replay rule; open-order and coupon counts by placement; `isGuest` from the placement journal and `customerAttachedAt` on the admin view and read port; mail routing by the current owner; the D1 session binding and the D2 marker (written by verification, reported as `emailVerified`, exported); admin texts, OpenAPI, contracts, inventory and export; the storefront verify-page sign-in flow. No code calls `attachGuestOrders` yet. Tests for everything except attaching (orders attached by a test fixture prove the readers).
- **PR 2, attaching:** `attachGuestOrders` and its three callers (a, b, c), the verify-page success line, the race tests, the e2e journey and the ADR status `accepted`.
- PR 2 is merged only after PR 1 is deployed on the test server, so a rollback of PR 2 lands on PR 1. A rollback from PR 1 to an older release meets no attached orders. Owner-facing note in both PR bodies.

## 8. Risks

- Lock order: the email lock gains a second taker (verification). Argument in section 1 and the ADR; race tests fail on a deadlock.
- D1 changes a public endpoint's behaviour: an old client that verifies signed out gets `401`. Only our storefront calls it.
- An attached order's later mails switch to the account link; a person who only had the guest link (the typist) gets no mail anyway.
- Customer accounts can show more open orders than `MAX_OPEN_ORDERS` (own plus attached); each key stays bounded.
- A future email change (not in v1) must decide about attached orders; the ADR keeps them attached.

## 9. Owner note: turning on real email on the test server (not part of the PR; nothing done on the server)

**Pick Resend.** It is the primary plugin of ADR 0031 and the recommended primary of ADR 0056. One secret (`RESEND_API_KEY`) is enough to send, and the free tier (3,000 mails a month, 100 a day, the ADR 0056 defaults) is plenty for a test shop. Brevo stays the later fallback: its suppression webhooks and EU hosting matter more for a real client launch. Both plugins are still "not live-verified" (`packages/providers/resend/README.md` S1).

1. Resend dashboard: add a sending subdomain, e.g. `mail.fluxkitcore.com` (sender `noreply@mail.fluxkitcore.com`), so reputation and bounces stay off the bare domain. Create a **sending-only** API key.
2. Cloudflare DNS for `fluxkitcore.com`: records DNS only (grey cloud). **Copy the exact names and values from the Resend domain page**: they are account and region specific.
   - **DKIM:** the TXT record Resend lists (a `resend._domainkey` name under the sending subdomain).
   - **SPF / return path:** the MX and TXT records Resend lists for its return-path subdomain under `mail` (the TXT is an SPF `v=spf1 include:...` value for Amazon SES, which Resend sends through).
   - **DMARC:** first look whether `_dmarc.fluxkitcore.com` exists. Do not weaken or duplicate it: it also covers subdomains. If there is none, add TXT `_dmarc.fluxkitcore.com` = `v=DMARC1; p=none; rua=mailto:<an address the owner reads>` and tighten to `quarantine` after a few clean weeks of reports. Monitoring only the subdomain is possible with `_dmarc.mail.fluxkitcore.com`.
   - Wait until Resend shows the domain verified.
3. Settings. Today the server reads `/etc/fluxkit/production.env`. After the ADR 0067 cut-over the same names live in the GitHub `production` environment (secrets as secrets, the rest as variables; manifest `infra/deploy/runtime-env.list`):
   - `EMAIL_PROVIDER=resend`
   - `RESEND_API_KEY`: secret, typed by the owner at a hidden prompt (`gh secret set RESEND_API_KEY --env production` reads it without echo, or `read -rs` on the host). Never in chat or the repo.
   - `EMAIL_FROM="Fluxkit <noreply@mail.fluxkitcore.com>"`
   - `EMAIL_REPLY_TO`: an inbox the owner reads (optional).
   - `STOREFRONT_PUBLIC_URL=https://fluxkitcore.com` (already set; mail links are built only from it).
   - Leave `EMAIL_FALLBACK_PROVIDERS` empty and `RESEND_WEBHOOK_SECRET` unset until a suppression subscription is configured.
4. Redeploy, register a test account with an own address, and check the verification mail: delivered, SPF, DKIM and DMARC `pass` in the headers (S1 rows R16 and delivery). `Reply-To` (R3) and "one delivery for a repeated idempotent send" (R4) are separate checks: run the S1 script (`scripts/spikes/README.md`).

## 10. Review log

- **Rev 1, Codex Architect (gpt-6.2-astra, high), verdict reject.** Findings and their resolution in rev 2:
  1. Blocker, former customer orders matched by `customer_id IS NULL`: the match now needs the guest token (section 1).
  2. High, mailbox holder and account controller may differ: D1.
  3. High, privacy argument wrong (the account shows phone and addresses, plus actions, beyond the guest-link lifetime; retention keeps the link): section 3 rewritten, D3.
  4. High, isolation and timestamp: verification pinned to `READ COMMITTED`, lock in its own statement, clock read after the locks, no `placed_at` CHECK.
  5. High, post-commit failure contract: section 1 (b).
  6. High, replay token renewal and mail kind: `isGuestOrigin` helper; mails after attaching are customer mails.
  7. High, coupon per-customer uses: attached orders excluded (section 2).
  8. Medium, export/admin/OpenAPI/migration specs: sections 2, 3 and 7.
  9. Medium, test cases and e2e browser contexts: section 6.
  10. Medium, DMARC and the live-check claims: section 9.
- **Rev 2, same reviewer, verdict reject.** Rev 1 items 1, 3, 4 and 10 resolved; the rest partly. Resolution in rev 3:
  - Legacy verification bypasses D1 (item 2): D2 cleared `email_verified_at` in migration 0035 (rev 3; replaced by a marker column in rev 4).
  - (b) could delay the committed checkout (item 5): it now runs after the response, for new guest `201`s only (section 1).
  - Guest payment-method change (item 6): added to the helper's users and tests.
  - Coupon totals vs per-customer (item 7): host computes both; two-use test.
  - Admin texts, schemas, client (item 8): section 2.
  - Test gaps (item 9): section 6.
  - New 1, D1 binding at both used-token exits and recheck under the lock: section 1 (a).
  - New 2, storefront token and cached results: section 5.
  - New 3, guard precedence, contract note, ADR 0031 decision 10: section 5 and the ADR.
  - New 4, `isGuest` keeps "placed without an account"; mail routing by the current owner: section 2.
  - New 5, mail cutoff, resend, rollback links: section 2.
  - New 6, no re-attach (`customer_attached_at IS NULL`), conditional replay renewal: sections 1 and 2.
- **Rev 3, same reviewer, verdict reject.** Rev 2 findings resolved at plan level. Resolution in rev 4:
  1. Blocker, clearing `email_verified_at` leaves a gap during rolling deploy and rollback: D2 is now a marker column only the new verification writes; no data change.
  2. Medium, the reset changed what erasure leaves and blocked re-verification under suppression: gone with the reset (privacy scope and suppression unchanged).
  3. Medium, switching from the wrong account loses the token: in-place "Not you? Sign out" on the verify page (section 5), e2e opens the link once.
  4. Low, `isGuest` for an erased, never-attached guest order: read from the placement journal actor; admin label updated.
  5. Low, a real response-finish hook: one-shot `finish` listener, order id carried privately; stale latency claim removed.
  6. Low, the historical upgrade spec compares the whole customer row (`migrations.spec.ts:2025`): its expectation gains the new column, every other field still checked.
- **Rev 4, same reviewer, verdict approve with changes.** Rev 3 findings resolved; no extra query for `isGuest` (detail and read port already load the journal, the list omits it); `once("finish")` fits the controller. Changes taken in rev 5:
  1. High, old replicas miscount attached orders (open orders, coupons) and refuse their guest link: two PRs, compatibility first (section 7a).
  2. Medium, a legacy used link could report false success: both `204` exits test the marker; `400` and resend otherwise.
  3. Low, export of the marker: added.
  4. Low, whole-order upgrade snapshots: added to test 12.
