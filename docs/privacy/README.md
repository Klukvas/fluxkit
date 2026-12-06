# Privacy: operator guide

For the shop owner and whoever runs the shop day to day. It says what personal data the template holds, where, how long, and how to answer a person who asks for their data or asks you to erase it. It describes what exists today; the decisions are in `docs/adr/0033-personal-data.md` and `docs/adr/0035-privacy-subject-scope.md`, the plan in `docs/plans/2026-10-29-privacy.md`.

Nothing here is legal advice. TODO(fluxkit): legal review of this guide, the retention periods, the processor roles and every text a customer sees, with a lawyer and an accountant, before an EU launch (plan tasks O1 to O8).

## 1. What the shop holds and where

| Data | Where | Who sees it in the admin |
|---|---|---|
| Account: email, names, phone, sign-in details | PostgreSQL (`customer`, sessions, sign-in and reset tokens) | owner and manager (Customers) |
| Cart | PostgreSQL (`cart`, `cart_item`); the cookie holds a random token only | nobody by name |
| Orders: contact snapshot (email, phone, names), shipping and billing address, lines, totals, payments, refunds, shipments | PostgreSQL (`sales_order` and its tables) | owner and manager (Orders) |
| Mails sent to customers: recipient address and the values filled into the template | PostgreSQL (`email_message`; no body is stored) | owner and manager (Email) |
| Shop COD bank profile (D22): agreement number, merchant tax ID and Ukrainian IBAN | Restricted plain PostgreSQL columns and backups (`cod_bank_profile_version`) | owner only (integrations API) |
| Staff accounts: email, role, sign-in details | PostgreSQL (`admin_user`) | owner only (Admin users) |
| Privacy requests and the audit log: ids, codes and counts, never contact data | PostgreSQL (`privacy_request`, `admin_audit_event`) | owner only (Personal data, Audit log) |

The exact list of every column, with its class and what an export and an erasure do with it, is code: `apps/api/src/privacy/inventory/`, and `docs/privacy/data-inventory.md` is generated from it (a spec fails when they differ). A new column fails CI until someone classifies it. Redis and Meilisearch hold no personal data today.

Outside the database: every configured primary/fallback mail provider, the carrier and the payment provider receive part of the data when you enable them (section 6). Server logs and the edge proxy's access logs are the host's.

## 2. How long it is kept

- **Order contact data** is kept until you set `ORDER_CONTACT_RETENTION_DAYS` (a number of days; `docs/contracts/config.md`). Unset, which is the default, nothing is anonymised automatically and a production API warns at start. Set to a period your accountant gives you, job 12 `anonymise-orders` erases the contact data of closed orders older than that, one order at a time, and never touches an order that still has an open payment, refund or shipment. The order itself (number, lines, totals, dates, payments, shipments) is an accounting record and stays.
- **Shop sender profile and COD payout setup** belong to the shop and can identify a sole proprietor. Sender settings are kept until changed. Changing COD payout details immediately supersedes the active version. Authorized database maintenance may remove superseded, unreferenced versions only. Order and shipment pins survive shopper anonymisation and restrict deletion even after closure. There is no timed purge or public delete, and neither the bank values nor the internal pins are in the shopper export. Treat database backups containing these details as restricted shop data. Review lawful retention before any live COD activation.
- **Privacy requests** are purged 1095 days after completion and **audit events** after 365 days, by the same job, and only when `ORDER_CONTACT_RETENTION_DAYS` is set. These two periods are proposals. TODO(fluxkit): legal review.
- Sessions, carts, tokens and sent mails expire by their own jobs (`docs/api/jobs.md`).

## 3. Answering a request

A request is due 30 days after it is received (the Personal data screen shows the due date and marks an overdue request).

**A customer with an account** uses "Your data" in their account (`/{locale}/account/data`): "Download my data" gives a JSON file at once (limited to a few a day), "Delete my account" deletes the account after the password and a typed word. Nothing needs to be done by you. A deletion that is refused (an open order, payment, refund or shipment) tells the customer what to wait for. The request is recorded without contact data.

**A guest, or anyone who writes to you**, goes through you (owner only, permission `privacy.manage`):

1. Check that the person controls the address, for example by replying to a mail sent from it. Do not copy documents into the system.
2. Admin, **Personal data, Look up by email**: type the address. The address travels in the request body, never in a page address. The lookup shows the account (if any), the guest orders with that address, the stored mails and open requests, and is recorded in the audit log.
3. **Record the request** (export or erasure) and write in the note how you checked the identity (no personal data in the note).
4. Open the request. The request keeps only a hash of the address, so type the address again.
5. **Export**: "Download the personal data" saves `personal-data-<date>.json` (format `fluxkit.personal-data-export/v1`, `docs/contracts/personal-data-export.md`). It holds personal data: send it only to the person, over a channel you trust, and delete your copy.
6. **Erasure** (cannot be undone):
   - "Preview the erasure" shows what would happen and **what is in the way**: an order awaiting payment or paid and not yet fulfilled, a payment or refund still in progress, a shipment still active, a mail being sent right now. Settle those first (finish or cancel the order, wait, or settle the shipment), then preview again. An admin cannot override a blocker.
   - "Erase..." opens a dialog that says what is deleted, what is kept and what cannot be reached, and asks you to type the shown word. Nothing is sent without it.
   - Deleted: the account with its sessions, cart and tokens, and the stored mails to the address. Erased: the contact data of the person's orders (names, email, phone, addresses except the country, the guest link). Kept: order numbers, lines, totals, dates, payments, refunds, shipments and every journal.
7. **Reject** a request you cannot or must not act on (identity not confirmed, a duplicate, not applicable) with a reason; it is recorded.
8. The **Audit log** (owner only) lists lookups, exports, erasures and request changes with who did them. It holds codes and ids only.

What the screens say after an action is only what the server confirmed. If the connection drops during an erasure the screen says so and reads the request again: a request marked completed is done; otherwise preview again before you try again.

## 4. What erasure cannot reach

- **Processors** (section 6): data already sent to them is theirs to delete. Ask them under their terms.
- **Backups.** Erasure changes the live database only. A backup taken before an erasure still holds the data until it ages out under your host's retention. After restoring a backup, erase again every subject erased since the backup was taken: each completed erasure request keeps the erased order numbers and the customer id in its result (never contact data), so the list can be rebuilt from the requests. There is no tool that re-applies them for you yet. TODO(fluxkit): a re-apply tool or script.
- **Proxy and server logs.** The admin's list searches put an email into a URL (`?q=`, `?recipient=`); configure the edge proxy not to log the query string for `/admin` (`README.md`, deployment notes). The privacy screens themselves never put an address in a URL.
- **Database privileges.** Configure the dedicated API login to keep the owner credentials out of the API container and deny the API table ownership and `TRUNCATE` (privacy plan risk R11). Direct SQL with `UPDATE` can still rewrite erased contact fields. Use the host helper and verify the role before serving traffic. [Database roles](../deployment.md#database-roles)

## 5. Cookies and the legal pages

**Browser storage of the storefront (`sessionStorage`; the one cookie is described below):** `sessionStorage` of the shopper's own tab only for checkout and payment data, never `localStorage`: the checkout and payment attempts (an idempotency key and a salted hash, plus an optional boolean when capacity suppressed the checkout save-address choice; no personal fields), the payment hand-off (the order number and, for a guest, the order's access token, for one payment trip), and since 2026-11-02 the **checkout draft** `fluxkit.checkoutDraft` (review SQ-05): checkout form values (email, name, phone, address, method, pickup point and save-address choice), a timestamp and an owner marker. The marker is the opaque customer UUID, a pseudonymous identifier, or null for a guest. It is not a token or credential. Checkout reads the account afresh on entry or return before restoring a signed-in draft and restores it only if the confirmed account has the same UUID. An inconclusive read leaves the stored draft unread until the session is confirmed. An unmarked legacy draft is discarded because it may contain another account's data. Order placement, observed identity loss or change, an owner mismatch on reload and the one-hour TTL all remove the draft. The mounted checkout also clears contact and delivery fields on identity loss or change. It belongs to the tab, but a browser that restores a closed tab may restore its `sessionStorage` too, so the one-hour limit is what bounds it. It is never sent anywhere by the storefront (the form sends it to the API only when the shopper places the order). It is strictly necessary for the service the shopper asked for (completing the order); a fork that disagrees removes `lib/checkout-draft.ts` and its call sites (the checkout page and the session provider). Guarded by `apps/storefront/src/source-guards.spec.ts`.

**Opt-in demo exception:** only with `STOREFRONT_DEMO_NOTICE=true`, the first-visit dialog writes `localStorage` key `fluxkit_demo_notice_seen` with the fixed value `true` before opening. It persists until the visitor clears site data, holds no personal data and is never sent anywhere. If storage cannot read or remember it, the dialog stays closed; the strip remains. Guarded by `apps/storefront/src/source-guards.spec.ts`.

The shop sets only the cookies it needs for the cart and for signing in, all first-party and `HttpOnly`: `fluxkit_cart` and `fluxkit_customer_session` for shoppers (and `fluxkit_admin_session` for staff). Since design batch B (2026-11-03, ADR 0045, **proposed: owner and legal confirmation needed**) the storefront sets ONE cookie itself: `fluxkit_theme` (`light`, `dark` or `system`; one year; first-party, not `HttpOnly`, no identifier, no personal data), and only when the shopper presses the theme switch in the footer; the root layout reads it to render the chosen theme. `showToggle: false` in `apps/storefront/src/config/theme.ts` removes the switch, ignores the cookie and makes the storefront cookie-free again. The storefront loads no third-party script and has no cookie banner; a guard fails CI if the API sets another cookie (`apps/api/src/privacy/inventory/source-guards.spec.ts`, the whole API tree) or if any non-spec file under `apps/storefront/src` other than the theme switch (`components/theme-switch.tsx`) and its no-script route (`lib/theme-route.ts`) writes `document.cookie`, a `Set-Cookie` header or uses the Cookie Store API, or if those two write anything but `themeCookie(...)` (`apps/storefront/src/source-guards.spec.ts`); `apps/storefront/security-headers.spec.ts` allows the root layout's one read of `fluxkit_theme` and no other cookie access. The cookie page (`/{locale}/legal/cookies`) lists them from one table in `apps/storefront/src/config/legal.ts`. TODO(fluxkit): legal review of the no-banner reading.

The privacy policy, terms of sale and cookie policy are **default texts requiring lawyer review**, with numbered sections in `config/legal.ts` and messages in both locales ([plan](../plans/2026-11-27-legal-texts.md)). `apps/storefront/src/config/demo-content.json` lists them in `legalTexts`; a listed page shows the review box. Before a client launch a lawyer reviews each text, seller details, recipients and retention periods; the fork removes each slug only after that review. Fill `legal-identity.json`: legal name including ФОП / ТОВ, ЄДРПОУ or РНОКПП (`shopTaxId`), address, email, phone, privacy contact and last-updated day. Email/phone may equal `config/contacts.ts`. Build with `STOREFRONT_REQUIRE_LEGAL_TEXT=true`: it refuses listed legal texts, unset identity values and other demo copy. Master's intros are unmarked; the legacy marker remains a release-check backstop and is stripped from displayed intros. Unset seller rows still read "Not provided by the shop yet".

## 6. Processors (placeholders)

The detailed table (what data goes where, the code paths, the transfer questions) is `docs/privacy/processors.md`; a record of processing template is `docs/privacy/ropa-template.md` and a breach procedure skeleton is `docs/privacy/breach-procedure.md`.

Fill this in with the owner's lawyer. Every cell marked UNKNOWN is unknown to the template.

| Service | Receives | Entity, role, data location, transfer mechanism, DPA | Status |
|---|---|---|---|
| Mail providers (Resend and/or Brevo, selected by `EMAIL_PROVIDER` or `EMAIL_FALLBACK_PROVIDERS`) | recipient/sender/reply-to addresses and rendered mail (order contents, tracking number, bearer links); message UUID/category | UNKNOWN for each selected provider, including fallback; Brevo EU database hosting does not establish EU-only processing | TODO(fluxkit): legal review |
| Carrier (Nova Post, when enabled) | recipient names, phone, pickup point or address, the sender profile | UNKNOWN | TODO(fluxkit): legal review |
| Payment provider (Monobank, when enabled) | amount, currency, payment id, the order number as description, basket lines; card data is entered on the provider's page | UNKNOWN | TODO(fluxkit): legal review |
| Hosting | everything: database, files, logs, backups | UNKNOWN (no host chosen) | TODO(fluxkit): legal review |

The export lists every currently configured mail provider in chain order, alongside configured shipping/payment providers. It says who may receive data, not which service actually received a particular message. Include all of them in the shop's completed privacy notice; no keys or account identity are exported.

## 7. Before an EU launch

Ask a lawyer and an accountant: whether the rules apply to your shop and whether an EU representative is needed (O1); processor roles, terms and data locations (O2, O7); the final privacy notice naming every selected primary/fallback email processor, terms and cookie text (O3); which identity check you accept for requests by email (O4); which order fields tax and accounting law require you to keep, and for how long, to set `ORDER_CONTACT_RETENTION_DAYS` (O5); whether a record of processing or a notification to an authority is required (O6); your breach contacts and procedure (O8).


## Ephemeral rate-limit counters

With `RATE_LIMIT_STORE=redis`, Redis holds security counters (legitimate interest, abuse prevention), isolated by database name. Subject keys are HMAC-SHA256 of the normalized address (IPv6 /64), email or account id using an HKDF-SHA256 key derived from `ORDER_TOKEN_SECRET`, empty salt, info `rate-limit`. They are pseudonymous/linkable with the secret, not anonymous; no raw address, email or id is stored. Values are only numeric counts. Every key expires at the end of its fixed window (at most 24 hours); denied requests do not renew retention. Counters are excluded from subject exports and expire automatically rather than being erased early (which would reopen abuse windows). Restrict Redis access and keep it private. Logs contain only the fixed failure code, never the subject or transport exception. Memory mode and runtime Redis fallback keep bounded local windows only. See [ADR 0055](../adr/0055-shared-state-for-several-instances.md) and the [inventory notes](../../apps/api/src/privacy/inventory/README.md).

## Shared email suppression (ADR 0056 step 1b)

- `email_suppression` keeps a normalized address, opaque UUID, allowlisted reason, source provider and earliest/latest event times (D16). It blocks every provider and auth/reset mail too. `email_webhook_receipt` keeps only provider/event key/address/event and receipt times for eight days; no body, subject, token or vendor text. Job 10 purges receipts independently of outbox retention.
- Owner/manager (`email.manage`) can list masked entries in Email → Suppressions and remove an entry after confirmation. Removal and an IDs-only audit event are atomic; receipts remain to prevent duplicate webhook replay. No automatic resend or remote blocklist removal occurs. Reconcile a genuinely new event and the remote reason before trying delivery again.
- Export includes suppression reason/source/first/last times only in verified address scope: a verified customer or an operator request by address after identity verification. Suppression IDs/event keys/receipts are excluded. Erasure in that same scope deletes the suppression and linked-by-address receipts; an unverified account deletion keeps the global block. No customer foreign-key cascade can bypass this rule.
- Active suppression remains until authorized removal or scoped erasure. Erasure permits future mail and later valid feedback can recreate the block. TODO(fluxkit): legal review — whether a minimal keyed-hash block should survive erasure under legitimate interests, and for how long, remains an owner/legal open item; no exemption is assumed by this implementation. Processor data and backups remain subject to the existing erasure runbook.

## Email routing metadata and usage (ADR 0056 step 2)

- Fallback startup requires the shared suppression guard, applied migration 0017/queryable suppression/receipts and authenticated webhook setup for every provider including primary. Missing/delayed feedback and historical remote blocks still require operator checks. Suppression applies before every attempt, including fallback/auth/test/resend. A block never authorizes switching providers.
- Migration 0018 adds a deferred route and provider cooldown/recovery state; these contain operational provider codes/times/random probe tokens, with no address, rendered body, account identity or secret. A durable ambiguity pin stays on its original provider/UUID across configuration changes. Cancellation stops local retries but cannot recall an earlier submission; manual resend may duplicate it. See the cutover/removal/guarded rollback procedure in [deployment](../deployment.md#ordered-email-fallback-and-usage-adr-0056-step-2).
- Email status compares **retained local accepted sends through each provider, across all accounts**, with configured limits. Daily/monthly periods are UTC. This is a lower bound, not delivery/billing data or remaining balance: cleanup/erasure reduce it, unknown acceptance/other applications are omitted, and account changes are untracked (`credentialHistory=unknown`, change time null). Key rotation preserves provider-code history. The meter never delays erasure, changes retention or drives routing. Defaults: Resend 100/day, 3,000/month; Brevo 300/day, no configured monthly limit; other providers no configured limits. `EMAIL_USAGE_LIMITS` is read-only server configuration; null is not unlimited service.
- TODO(fluxkit): not live-verified — provider quota/refusal/reset behaviour, Brevo inline deduplication/remote queue timing and feedback delivery. Brevo Free can accept queued mail after the local deadline and adds branding; removing branding needs a paid plan. Owner-controlled sends and legal/DPA/retention review remain pending for every processor. The default legal texts require review against the shop’s selected services before launch.
