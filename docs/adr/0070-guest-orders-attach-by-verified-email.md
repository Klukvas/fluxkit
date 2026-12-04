# ADR 0070: Guest orders join the account of a verified email

- **Status:** Accepted, 2026-12-03 (orchestrator under the owner's delegation; plan [2026-12-03-guest-orders-claim](../plans/2026-12-03-guest-orders-claim.md)). PR 1 (#428) delivers compatibility. PR 2 delivers attaching at verification, after a new guest checkout and at sign-in.
- **Supersedes:** "Guest orders are never attached to an account by email" in [ADR 0016](0016-customer-accounts-and-sessions.md) (decision and rejected alternative) and the same sentence in [ADR 0017](0017-orders.md). In [ADR 0031](0031-transactional-email.md) decision 10 (the public verification flow), email verification now needs the account's session, and only such a verification authorizes attaching.
- **Amends:** [ADR 0024](0024-open-order-limit-and-trusted-proxy.md): the two count keys, and verification as a second taker of the guest email lock. Clarifies [ADR 0019](0019-orders-schema.md): orders of a deleted customer (no token) stay unattached.

## Context

ADR 0016 refused to attach guest orders by email because the address was unverified. Email verification now exists (ADR 0031 decision 9), but it takes the mailed token alone, so whoever registered an address and whoever confirmed it may be different people. The owner wants a guest's orders to appear in their account once they own it.

## Decision

1. **Verification is bound to the account.** `POST /store/account/verify-email` needs a signed-in session of the account the token was issued to (`401` without a session, the usual `400 invalid_or_expired` for any other account). A breaking change of a contract not yet released: MINOR before 1.0, with a migration note for clients. The token proves the mailbox and the session proves the account. The binding holds at every exit, including the "already used, already verified" `204`, and is checked again under the customer lock with a fresh clock. A mailbox holder who did not register takes the account over with a password reset, which ends every other session. The bound verification writes `customer.email_confirmed_in_session_at`, which old code never writes, so neither an old replica during a rolling deploy nor a rolled-back release can authorize an attach. `email_verified_at` alone (token-only verifications from before) is not enough; such accounts can confirm again (resend and verify are allowed while the marker is NULL, and the account's `emailVerified` reports the marker).
2. **Match rule.** An order joins an active account whose `email_confirmed_in_session_at` is set when it is of guest origin and never attached before (`access_token_hash` set, `customer_id` and `customer_attached_at` NULL) and its `email` equals the account's (both normalized by CHECK). Never by phone or any other field. Orders of a deleted customer (no token) and erased orders never match.
3. **Moments.** Inside the verification transaction; in a supervised background call after a NEW guest checkout's response is sent (lock timeout, failure logged, never delaying or changing the checkout answer); inside a successful sign-in (catch-up). Each run attaches every match and is idempotent.
4. **Attaching** sets `customer_id` and `sales_order.customer_attached_at`. Guest origin (token set, and owner NULL or attached) keeps the guest link, guest cancel, guest payments, the guest payment-method change and guest checkout replay working (replay renews the token by a conditional write and answers `409` on a miss). A token stays forbidden on an order placed by a signed-in customer.
5. **Counts follow how an order was placed.** The open-order guest key counts the address's orders without an account, exactly as today, plus attached ones; the customer key counts the account's orders that were not attached (amends ADR 0024). Coupon uses: an attached order counts toward total uses and never toward a per-customer count or the per-customer maximum. Attaching changes no count, so every existing lock argument stands.
6. **Lock order.** Customer row `FOR UPDATE` -> (verification only: the guest email advisory lock, own statement, `READ COMMITTED`) -> the matching orders by id. A guest checkout never waits for a customer row and sign-in never takes the email lock, so no cycle includes it. Verification and a guest checkout of the same address serialize on the email lock, so whichever comes second attaches the order. The checkout transaction itself never attaches: its foreign key would lock the customer row behind the cart, the reverse of sign-in.
7. **Record.** `customer_attached_at` is the record. No status-journal row, no domain event. Logs carry a reason code and a count only. `isGuest` on the admin view and the plugin read port keeps meaning "placed without an account", read from the placement journal row (immutable: true for attached orders, also after erasure); the read port adds `customerAttachedAt`. Order mails pick the recipient from the current owner at their first enqueue: after attaching they are customer mails (account link); admin resend keeps the original kind.
8. **Privacy.** Scope rules (ADR 0035) are unchanged; export adds `customerAttachedAt`. Attaching an order typed with someone else's address shows that address's holder what its guest link already showed for `ORDER_GUEST_ACCESS_DAYS` (contact, phone, addresses, items, cancel and pay while unpaid). It now does so beyond that lifetime, and also for orders whose mail was never delivered. Accepted: the address is the order's identity and the typist chose it. Retention keeps `customer_id` on an attached order, as on any account order.

## Consequences

- Without a mail provider no account can be verified, so nothing attaches; accounts verified earlier keep attaching.
- Accounts verified by the token alone before this ADR get nothing attached until they confirm again while signed in (in practice none: mail verification has not run on any shop we operate). Their privacy scope is unchanged.
- Old code miscounts attached orders and refuses their guest link, so delivery is two steps: a compatibility release (schema, readers, counts, session-bound verification; nothing attaches) deployed first, then attaching. A rollback of the second lands on the first.
- `verify-email` without a session answers `401`: a breaking change to an unreleased contract, with a migration note.
- Migration 0035 (two columns, CHECKs, no data change). The down migration detaches attached orders (guest orders again, tokens kept; account links already mailed then lead to "not found") and drops both columns.
- Verifying from another device needs a sign-in there.
- An account can show more open orders than `MAX_OPEN_ORDERS` (own plus attached); each key stays bounded.
- A future email-change feature must decide what happens to attached orders; this ADR keeps them attached.

## Alternatives rejected

- **Verification by token alone.** The registrant of an address would receive the guest orders of the person who confirmed it.
- **Trusting earlier token-only verifications.** Nothing proves how an existing row was verified.
- **Clearing `email_verified_at` in the migration.** Old replicas during a rolling deploy, or a rollback, would write token-only timestamps again that a later release would trust.
- **Attach inside the checkout transaction.** Lock cycle with sign-in (customer -> cart vs cart -> customer).
- **Attach on every account order read.** A write and a customer-row lock on a read path.
- **Counts by current owner.** Attaching would move open orders and coupon uses between keys that different locks serialize.
- **Match on `customer_id IS NULL` alone.** Would hand a deleted customer's orders to a new account with the same address.
- **Match by phone.** No SMS verification.
