# Registration: email and password only, in a modal

Status: APPROVED by the orchestrator 2026-12-02 (migration 0033 and ADR 0068: PR 412 takes 0032 and 0066; the contract change is MINOR, pre-1.0). Branch `feature/register-email-password`, stacked on PR 413 (close icon and password eye)
(the register form uses its `PasswordInput`).

## Goal

Owner (2026-12-02, on `/account/register`): "это должно быть модалой; поля — имейл и пароль".

- Registration opens as a modal over the current page, like sign-in (intercepting route), and still works as a full page
  (`/account/register`) for deep links and before hydration.
- The form asks only for email and password. First name, last name and phone are dropped from the form. The legal consent line stays.
- Switching between sign-in and register stays inside the modal ("Створити акаунт" / "Увійти").

## Existing functionality found

- Sign-in modal: `apps/storefront/src/app/[locale]/@modal/(.)account/login/page.tsx` renders `<SignInModal><LoginForm/></SignInModal>`;
  `@modal/default.tsx`, `page.tsx` and `[...rest]/page.tsx` render nothing; `layout.tsx` passes the slot to `SiteShell`.
  `lib/sign-in-navigation.ts` (`isSignInModalActive`) only recognizes `(.)account/login`. `route-structure.spec.ts` pins the slot layout.
- Today the "Create an account" link inside the modal soft-navigates to the full register page and the modal closes
  (`sign-in-modal.e2e.ts:278`, `customer-account.e2e.ts:30` assert this).
- `POST /store/account/register` (`apps/api/src/customers/account/account.schemas.ts` `registerSchema`) requires `firstName` and `lastName`;
  `account.service.ts` `register()` always validates them. Phone is already optional (`.optional()`, nullable column).
- Schema: `customer.first_name` and `customer.last_name` are `text NOT NULL` (migration `0004`), with CHECK `char_length BETWEEN 1 AND 100`.
  A NULL passes a CHECK, so the checks stay as they are. Latest migration: `0031_cod_bank_profile_pins`.
- No transactional email greets the customer by name; the audit log records no names; checkout takes names from the request body, never
  from the account row. Admin search and sort are by email only.

## Scope

Core (customers, storefront account, admin customers/privacy). No feature flag: the owner wants this as the template's default.

## Data and API changes (red zone, approved by the orchestrator on the owner's request)

1. **Migration `0033_customer_optional_names`**: `ALTER TABLE customer ALTER COLUMN first_name DROP NOT NULL, ALTER COLUMN last_name DROP NOT NULL`.
   Checks unchanged (an empty string stays invalid; "no name" is NULL, never `''`).
   **Down** (`0033_customer_optional_names.down.sql`, hand-written, pattern of `0030`/`0031`): `BEGIN`, lock `customer`, REFUSE with a clear
   message while any row has a NULL name (no invented backfill of personal data), `SET NOT NULL` on both, delete the journal row by `created_at`,
   `COMMIT`. Tested up, down, up, down (new `customer-optional-names-migration.spec.ts`, plus the refusal case).
   The specs that pin "0031 is the latest" or replay the down chain from 0031 get 0033 in front (about 15 specs in `apps/api/src/database`).
2. **`POST /store/account/register`**: `firstName`, `lastName` and `phone` become optional. When sent, the same validation as today
   (1 to 100 characters, core `validatePersonName`; phone pattern). When omitted, stored as NULL. Clients that send them keep working.
3. **Customer response** (`customerResponseSchema`, admin customer summary/detail, privacy admin lookup): `firstName` and `lastName` become
   `string | null`. Existing accounts always have names, so only accounts created without names return null.
   This widens a response type in `docs/contracts/api.md`. Decided: a MINOR change (pre-1.0) with a `CHANGELOG.md` note and a short note in
   `docs/migrations/` for typed clients (no endpoint, field or request shape removed).
4. **`PATCH /store/account`**: names stay optional and become nullable (`null` clears, like phone today), so a nameless customer can save
   just a phone, and the profile form can submit an empty name. A sent string is validated as today.
5. **Personal-data export** (`packages/core/src/privacy/export.ts` `ExportAccountFacts`): `firstName`/`lastName` `string | null`;
   `docs/contracts/personal-data-export.md` updated. Inventory classification (`tables-customer.ts`) is unchanged (same columns, same
   category); `docs/privacy/data-inventory.md` notes the names are optional.
6. **ADR**: ADR 0016 says the profile is first name, last name and optional phone. ADRs are not edited: new short ADR
   `0068-optional-customer-names.md` (supersedes that line of 0016).

## Readers of a customer without a name

| Reader | Today with NULL | Change |
| --- | --- | --- |
| Storefront header `account-link.tsx` ("Account: {name}") | renders "Account: null" | no name: the plain "Account" label (existing key) |
| `login-form.tsx` already-signed-in view ("Signed in as {name}") | "Signed in as null." | fall back to the email |
| `account-overview.tsx` | empty `<dd>` | "Not given" text, like `account.overview.noPhone` (new keys uk/en) |
| `profile-forms.tsx` | crash on submit (`null.trim()`), names required | `?? ""`; names optional; empty sends `null` |
| Checkout prefill `lib/checkout-form.ts` `prefillFromCustomer` | `value={null}` on inputs | `?? ""`; checkout still requires names for the order (unchanged) |
| Admin `customer-view.ts` `fullName` (list and detail) | crash (`null.trim()`) | accept `string | null`; existing "No name given" text |
| Admin privacy `lookup-view.tsx` | "null null" | use `fullName` / "No name given" |
| Privacy export | `null` in JSON | typed `string | null`, documented |
| Emails, audit, search, checkout server | do not read account names | none |

## Storefront modal

- New `@modal/(.)account/register/page.tsx`: same shape as the login interception (`routeLocale`, `ensureStorefrontLocales`,
  `privateMetadata(... "account.register.title")`, `<SignInModal><RegisterForm .../></SignInModal>`).
- `isSignInModalActive` recognizes `login` and `register` (the account gate keeps treating either as the open modal).
- Switching login <-> register inside the modal: both links are intercepted, so the modal stays and swaps its content. The switch links
  REPLACE the history entry (Next `<Link replace>`), so Close/Escape (`router.back()`) still returns to the page under the modal rather
  than to the other form. Without JS the links are plain full-page links, as today.
- `register-form.tsx`: email + password (with the eye toggle) only; `REQUIRED = ["email", "password"]`; the request sends only those two;
  the consent line, the "already have an account" link and the post-registration flow (verification notice, `next`) stay.
  The `account.field.firstName/lastName/phone*` keys stay where the profile and overview still use them; unused ones are removed.
- `route-structure.spec.ts` lists the new intercepted page.

## Tests

- API: `account-register.spec.ts` (register without names stores NULL and returns null; with names unchanged; empty or too long name
  still 400; an explicit `null` name stays a 400, omitting the field is the way to give none), `account-session.spec.ts` (PATCH
  null clears; names optional), admin customers and privacy lookup with a nameless customer, `privacy-export.spec.ts` nameless export,
  `cart-orders-schema.spec.ts` NULL name accepted, the new migration spec, the migration-chain specs.
- api-client: types, `testing/*-shapes`, `contract.spec.ts` against the regenerated `openapi.json`.
- Storefront unit: `account.spec.tsx` (register form fields, profile with null names), account-link / login-form fallback, checkout
  prefill with null names (`lib/checkout-form` spec only; `checkout-page.tsx` is not touched, the checkout-sections branch owns it).
- Admin unit: `customer-view.spec.ts` null names, privacy lookup view.
- Storefront e2e: `customer-account.e2e.ts` (registers by email and password; the header shows "Account" until the shopper adds a name
  in the profile, then "Account: Olena"; checkout prefill still checked after the profile has names), `sign-in-modal.e2e.ts` (switch
  login -> register -> login inside the modal, close returns to the page under it, direct `/account/register` still a full page),
  `privacy.e2e.ts`, `pre-hydration-forms.e2e.ts`, `ux-review-a.e2e.ts` (registration first-pass errors), visual register snapshots
  (`.visual/exceptions.json` for the register page). `e2e/support/api.ts` helpers keep sending names (still accepted).
- Admin e2e: helpers keep sending names; add one nameless customer case to the customers list if cheap.

## Risks

- Response type widening breaks a typed client that assumes a string: mitigated by the CHANGELOG and migration note (contract decision above).
- Down migration refuses once nameless customers exist: deliberate, the message says how to proceed (set names or delete the rows).
- Interception edge cases (refresh inside the modal shows the full page, back/forward between login and register): covered by the
  `replace` links and the e2e above.
- Checkout-sections branch: this plan does not touch `checkout-page.tsx` or the checkout e2e helpers.

## Verification

`pnpm lint`, `typecheck`, `format:check`, `check:boundaries`, `check:env`, `pnpm test` (real Postgres/Redis/Meilisearch, `_test` database),
the migration up/down/up/down spec, `pnpm openapi:export` (fresh file), `pnpm test:e2e` (both suites), `pnpm check:docs`.

## Docs to update

`docs/api/customers.md` (register, PATCH, customer shape, admin list), `docs/api/openapi.json`, `docs/contracts/api.md`,
`docs/contracts/personal-data-export.md`, `docs/migrations/` note, `docs/privacy/data-inventory.md`, `docs/files/api.md` (migration 0033 and
its spec), `docs/files/storefront.md` (register form, new intercepted route), `docs/adr/0068-optional-customer-names.md`, `CHANGELOG.md`,
`docs/HANDOFF.md`.
