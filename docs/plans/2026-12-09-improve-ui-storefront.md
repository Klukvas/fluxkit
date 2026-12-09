# Storefront improve-ui audit, round 2 (whole customer storefront)

Status: AUDIT, nothing implemented. No product code was changed. Findings go into the orchestrator's consolidated fix plan together with the
parallel UI Quality and colour/contrast audits of the same day.
Written against: `main` at `76e0ed7c` (PR 458). `origin/main` moved to `8dc5c077` (PR 459, API stock hint only) while this was written; no
storefront file cited here changed. Date: 2026-12-09.

## How the audit was done

- **Skill.** `improve-ui` (proof gate: contract, runtime path, one correction). The orchestrator asked for a whole-storefront pass, a
  ranking by user impact and keyboard-only use, so accessibility and user-flow findings are in scope, and there are more than the skill's
  usual three. Items where the correction is a product decision are listed separately as owner questions, not as findings.
- **Earlier audits read first.** `2026-12-03-storefront-ui-audit.md` (plans A to G, all merged), `2026-11-11-improve-ui-audit*.md`. Nothing
  listed there is repeated. Regression check results are at the end.
- **Template, rendered.** Local `76e0ed7c` on a fresh migrated and seeded `_test` database (`pnpm seed`, coffee demo, 91 products), demo
  shipping methods activated, `SHIPPING_PROVIDERS_ENABLED=fake`, `PAYMENT_PROVIDERS_ENABLED=fake`, COD on, search on, API on 4100,
  `next dev` on 4101. Playwright Chromium, reduced motion, at 375 (touch), 768 and 1440 px; light and dark; `uk` and `en`. Interactive
  flows: product page quantity at the order limit, add to cart, drawer, cart page and checkout with an over-limit line (variant limit
  lowered to 2 under a line of 4) and a short-stock line, a blocked checkout walked to submit, a full guest checkout (pickup point, city
  and branch lookups) and a signed-in checkout to the fake payment hand-off, registration, every account page, the account order page.
  Keyboard: Tab walk of header, product page and footer.
- **Heisenberg Ice, rendered.** The overlay applied in this worktree (`FLUXKIT_CLIENT=heisenberg-ice pnpm client:apply`), same states;
  tree restored afterwards. fluxkitcore.com read only (home, category, product, search, empty cart, delivery page, 404) at 375 light and
  dark and 1440: no sign-in, no cart writes, no forms.
- **Evidence.** Screenshots are in the shared notes folder `side-session-notes/<orchestrator>/improve-ui-2026-12-09-shots/`, cited as
  `T-…` (template), `H-…` (overlay, local), `P-…` (fluxkitcore.com). Every code citation is `path:line` at `76e0ed7c`.
- **Not verified.** iOS Safari and a real on-screen keyboard; screen readers; the guest order page by link (same `OrderDetailsView` as the
  account order page, so the order-page findings apply to it from source).

## Design language

- **Audited surface.** `apps/storefront` customer routes (home, catalog, category, search, product, cart drawer and page, checkout, payment
  hand-off, account and its pages, order pages, shop and legal pages, 404, error), the `packages/ui` primitives they render, and the
  Heisenberg Ice overlay.
- **Design sources.** `docs/contracts/theme-tokens.md` (binding, SemVer). Component doc comments in `packages/ui/src/*.tsx` and
  `apps/storefront/src/components/*.tsx`. Accepted plans whose decisions the code cites: `2026-11-11-improve-ui-account-orders-back-link.md`
  (one "back to my account" link, one place, one style), plan D of `2026-12-03-storefront-ui-audit.md` (pending labels end in "…"), plan B
  of the same file (one look per cart line state), ADR 0072 (order limit: the checkout refuses every over-limit line).
- **Documented decisions used here.**
  - Every cart line problem leads with a `Badge` (`cart-line-notices.tsx`, plan B "line notices").
  - Account pages show "Назад до акаунта" under the page title, underlined (`account.profile.back`).
  - Loading labels on buttons end with "…" (plan D table, last row).
  - The account section menu marks the current section (`account-nav.tsx:15-16`, `aria-current` plus `border-primary`).
- **Governing owners and consumers.** `components/cart-line-notices.tsx` (drawer and cart page), `components/checkout-page.tsx` (bottom
  bar), `components/order-details.tsx` (account and guest order pages), `components/account-nav.tsx` (all account pages),
  `components/account-addresses.tsx`, `lib/phone.ts`, `messages/{uk,en}`, overlay `clients/heisenberg-ice/files/**`.
- **Explicit exceptions.** None documented for the findings below. Checked and kept as deliberate: the checkout preselects the first
  available delivery method (`lib/shipping-model.ts:115`, `checkout-page.tsx:704`); stock-short lines do not block the checkout button
  (`lib/checkout-store.ts:126-127`, plan 2026-11-03); the visible "Кошик оновлено…" status line in the drawer and on the cart page.

## Findings, ranked by user impact

Impact: **B** blocks or confuses the purchase flow, **F** friction, **P** polish. Scope: **T** template (core), **O** overlay only.

| # | Impact | Finding | Evidence | Fix (plan) | Scope | Conf. |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | B | A checkout with an over-limit or short line lets the shopper fill all three sections, and its bottom bar names the wrong blocker: "Виберіть спосіб оплати". The refusal only comes after "Оформити замовлення". | `checkout-page.tsx:470-492`: the visible reason is `BLOCK_KEYS[block]`; `checkoutBlock` (`lib/checkout-store.ts:116-141`) has no quantity case, so with problems and no payment chosen it returns `paymentMethod`. With a quantity problem and no block the reason is only an `aria-describedby` to the alert at the top. The cart page blocks the same cart (`lib/cart-model.ts:197-199`). Rendered: `T-375-checkout-blocked-bar-says-payment.png`, `T-375-checkout-blocked-submit-enabled.png` (all three sections done, button enabled), `T-375-checkout-blocked-after-submit.png` (refused). | Plan 1 | T | High |
| 2 | B | An over-limit cart line is the only line problem with no badge, though it blocks the checkout. The short-stock line beside it leads with "Недостатньо в наявності". | `cart-line-notices.tsx:69-70`: `problem?.kind === "limit"` renders a bare `<p>`; every sibling branch (`:35`, `:49`, `:57`, `:66`, `:73`, `:79`) leads with `<Badge>`. Rendered: `T-375-cart-limit-and-stock.png`, `T-375-drawer-limit-line.png`, `H-375-cart-limit-and-stock.png`. | Plan 2 | T | High |
| 3 | F | The order page opens with a loose line "Спосіб оплати: …" above the funnel step and the `h1`. | `order-details.tsx:184-191`: the `<p>` sits between the comment for `CheckoutSteps` and the element it describes (added by `911d30a7`), outside the order facts `dl` (`:205-214`). Rendered: `T-375-account-order.png` (top). Same view on the guest order page. | Plan 3 | T | High |
| 4 | F | On a phone, the account tab row hides the current tab on "Мої адреси" and "Конфіденційність і дані": the row shows the first three tabs and none is marked. | `account-nav.tsx:30-45`: `overflow-x-auto` row, current tab is the 4th or 5th item and is never scrolled into view. Rendered: `T-375-account-addresses.png`, `T-375-account-data.png` (no underlined tab) vs the profile page (underlined). | Plan 4 | T | High |
| 5 | F | "Мої адреси" is the only account page without "Назад до акаунта" under its title. | `account-addresses.tsx:126-144` (title and add button only). Exemplars: `account-data.tsx:147-152`, `profile-forms.tsx`, `account-orders.tsx`. Contract: `2026-11-11-improve-ui-account-orders-back-link.md`, "Design decision". Rendered: `T-375-account-addresses.png`. | Plan 5 | T | High |
| 6 | F | A stored phone shows raw, "+380501234567", on the order page and in the account overview; the checkout shows the same number as "+380 (50) 123-45-67". | `order-details.tsx:421`, `account-overview.tsx:65` print the stored value. Checkout summary formats it (`lib/checkout-sections.ts:205`, `phoneFieldDisplay`). Rendered: `T-375-account-order.png` (Контакти) vs `T-375-checkout-blocked-submit-enabled.png` (contact summary). | Plan 6 | T | High |
| 7 | P | Plan D's "…" rule missed nine visible button pending labels; two of them use three dots "...". | uk and en: `account.register.submitting`, `account.logout.pending`, `account.password.saving`, `account.forgot.submitting`, `account.verifyNotice.sending`, `account.data.export.pending` ("..."), `account.data.delete.submitting` ("..."), `order.cancel.pending`, `payment.method.saving`. All are button labels (`register-form.tsx:95`, `account-link.tsx:119`, `account-overview.tsx:79`, `profile-forms.tsx:177`, `account-forgot-password.tsx:74`, `account-verify-notice.tsx:51`, `account-data-views.tsx:66,228`, `order-details.tsx:246`, `order-method-change.tsx:137`). | Plan 7 | T | High |
| 8 | P | Heisenberg Ice product page says the same delivery sentence twice, 100 px apart: the trust row "У місті — кур'єр або самовивіз · по Україні — Нова пошта" and the delivery note "У місті — кур'єр або самовивіз; по Україні — Нова пошта." | Overlay `messages-overrides/uk.json` (`trust.delivery` and the delivery summary keys set by plan G). Rendered: `P-1440-product-delivery-twice.png`, `H` product page. | Plan 8 | O | High (problem), copy needs client OK |
| 9 | P | The 404 page is a dead end for a shopper who followed an old product link: one action, "На головну". | `status-views.tsx:37-49`. Every other "nothing here" state in the shop also offers the catalog ("Перейти до каталогу" in the empty cart, empty search, empty orders). Rendered: `T-375-404.png`. | Plan 9 | T | Medium |

### Owner questions (rendered, not findings: the correction is a product decision)

- **Delivery price before the delivery step.** The cart says "Доставка розраховується при оформленні замовлення" with "Разом 1 178,00 ₴";
  the checkout opens with "Доставка 90,00 ₴, Разом 1 268,00 ₴", because the first method (courier) is preselected
  (`T-1440-checkout-preselected-delivery.png`, `T-1440-cart.png`). Choosing pickup later drops it back. Keep the preselection, or show
  `checkout.summary.shipping.notChosen` / `checkout.summary.total.pending` (both keys exist) until the shopper opens Delivery?
- **Should a deterministic over-limit line disable "Оформити замовлення"?** Plan 1 fixes the message. Disabling the button is behaviour:
  ADR 0072 says the checkout refuses every over-limit line, so disabling it for `limit` problems loses nothing; stock lines stay
  server-judged by the 2026-11-03 decision.
- **Two payment deadlines three minutes apart on the order page.** "Якщо замовлення не буде оплачено до … 05:29, його буде скасовано" and
  "Останнє посилання на оплату діє до … 05:26" (`T-375-account-order.png`), plus two near-identical statuses "Очікує оплати" (order) and
  "Очікуємо оплату" (payment). One deadline and one status in the default view?
- **Catalog toolbar below `lg`.** The visible "Сортування" label stacks above the sort control only, so the row has a floating label over
  one of two controls (`T-375-catalog.png` top; `sort-menu.tsx:86-87`). Inline label, hidden label, or keep?
- **Availability badges wrap on phone cards.** "Залишилось мало" breaks into two lines and covers about a third of the image at 375 px
  (`T-375-catalog.png`, fluxkitcore.com `/uk/c/ice`). Shorter copy, smaller badge, or allowed?

### Checked and passing

- No horizontal overflow on any captured page (template and overlay, 375/768/1440).
- Keyboard: skip link first, then header (logo, categories, search, language, theme, cart, account), breadcrumbs, product options (one tab
  stop per radio group), quantity, add to cart, trust links, accordions, footer; every stop showed a focus ring.
- Product page order limit: "Не більше 4 шт. в одному замовленні." under the CTA, plus button disabled at the limit, in the template and
  the overlay. Cart page lists the problem lines in its blocked bar with "Перейти до першого".
- Checkout city and branch lookups at 375: the suggestion list opens above the sticky bar.
- Regression check of the 2026-12-03 plans (what was rendered): `Button` md is 44 px (login, register, profile submits; none in the
  under-44 px list), "Назад до моїх замовлень" and "Назад до акаунта" are underlined, the drawer reuses the page's line notices,
  footer contact rows are evenly spaced, the overlay tells one delivery story (now twice on one screen, finding 8). Not re-rendered:
  order status colours in a non-empty orders list, link-button hover. No regression found.

---

## Plan 1: The checkout bottom bar names the real blocker when cart lines must change

Written against: `76e0ed7c`.

### Evidence chain

- Surface: `/{locale}/checkout` with a cart line over its order limit (ADR 0072) or above the stock (`lineQuantityProblem`).
- Problem: the alert at the top ("Деякі товари не можна замовити в такій кількості", `StockWarningsView`) says the order cannot be placed
  until the cart changes. The bottom bar under the place-order button says "Виберіть спосіб оплати" while payment is not chosen, and
  nothing once it is. The shopper fills contact, delivery and payment, presses the enabled button and gets the refusal
  (`T-375-checkout-blocked-*.png`).
- Design evidence: the cart page, same cart, same funnel, blocks its link and names the fix: "Змініть 2 товари, щоб продовжити. Перейти до
  першого" (`cart-page.tsx` blocked bar; `lib/cart-model.ts:197-199` returns `"quantity"`). The checkout's own reason line exists for this
  purpose (`checkout-page.tsx:485-492`, `id="checkout-blocked-reason"`).
- Owner: `apps/storefront/src/components/checkout-page.tsx` (bottom bar), messages `checkout.json`.
- Scope: checkout bottom bar (phone sticky and desktop), uk and en.
- Uncertainty: none for the message. Disabling the button is an owner question (see the list above).

### Design decision

While `quantityProblemLines(cart)` is not empty, the bar's reason line shows a quantity reason with a link to the cart, in place of any
later-step reason (payment, shipping method). The quantity problem comes first because no later step can fix it.

### Reuse

- `quantityProblemLines` (`lib/cart-model.ts`), already imported in `checkout-page.tsx:32`.
- `checkout.goToCart` ("До кошика" / en equivalent) for the link; `localizedHref(locale, "/cart")`.
- The reason `<p id="checkout-blocked-reason" role="status" className="text-sm text-muted-foreground">`.
- Exemplar: the cart page's blocked bar text and "Перейти до першого" link.

### Changes

1. `apps/storefront/src/messages/uk/checkout.json`, `…/en/checkout.json`
   - Change: add `checkout.blocked.quantity`: uk "Спершу змініть товари в кошику.", en "Change the items in your cart first."
2. `apps/storefront/src/components/checkout-page.tsx:470-492`
   - Change: compute `const quantityBlocked = quantityProblemLines(cart).length > 0`. Render the reason line when
     `quantityBlocked || (block !== null && block !== "empty")`; when `quantityBlocked` and `block` is `null`, `"paymentMethod"` or
     `"shippingMethod"`, its text is `t("checkout.blocked.quantity")` followed by a `Link` to the cart (`t("checkout.goToCart")`,
     underlined like the cart page's link). Earlier blocks (`loading`, `cartUpdating`, `notPurchasable`, price and shipping
     confirmations) keep their own text. `aria-describedby` points at `checkout-blocked-reason` whenever that line renders.
   - Preserve: `disabled` and `aria-disabled` logic exactly as now (the owner decides about disabling); the top alert; desktop placement.
   - Verify: with an over-limit line the bar says "Спершу змініть товари в кошику. До кошика" before and after payment is chosen.
3. `apps/storefront/src/components/checkout.spec.tsx`
   - Change: a case with a `limit` problem and no payment method: the markup contains `§checkout.blocked.quantity` and not
     `§payment.method.required`; a case with no problem keeps `§payment.method.required`.

### Scope

- Inherit: checkout page in every theme and the overlay.
- Verify: `apps/storefront/e2e` checkout specs that assert the reason text.
- Exclude: the cart page, the server refusal, button disabling.

### Validation

- Product: a shopper with an over-limit line is told on the checkout, next to the button, to go back to the cart.
- Interface: 375 and 1440, uk and en, with a limit line, with a stock line, with both, and with none.
- System: no new component; the existing reason line and link styles.
- Repository: `pnpm --filter @fluxkit/storefront test` → green; `pnpm lint` → green.

### Stop conditions

- Stop if the checkout's quantity handling has changed since `76e0ed7c` (re-read `checkout-store.ts:116-141`).

### Design documentation

- None.

---

## Plan 2: An over-limit cart line leads with a warning badge like every other line problem

Written against: `76e0ed7c`.

### Evidence chain

- Surface: cart page and cart drawer, a line whose quantity is above `maxOrderQuantity`.
- Problem: the line shows only "Не більше 2 шт. в одному замовленні. Зменште кількість до 2." in body text; the stock-short line under it
  starts with the warning badge "Недостатньо в наявності" (`T-375-cart-limit-and-stock.png`, `H-375-cart-limit-and-stock.png`). Both block
  the checkout; only one looks like a problem.
- Design evidence: `cart-line-notices.tsx` (plan B, "one look per cart line state"): price change `:35`, unavailable `:49`, out of stock
  `:57`, stock `:66`, low stock `:73`, out of range `:79` all render `flex flex-wrap items-center gap-2` with a `Badge` first. The
  limit branch `:69-70` is the only one without.
- Owner: `apps/storefront/src/components/cart-line-notices.tsx`.
- Scope: drawer and cart page (both render `CartLineNotices`).
- Uncertainty: the badge wording is new copy (below); the orchestrator confirms it with the copy pass.

### Design decision

The limit branch renders like the stock branch: a `warning` badge, then the existing sentence.

### Reuse

- `Badge variant="warning"`; the class string of the stock branch (`:65`).
- Message `cart.limit.exceeded` (unchanged).

### Changes

1. `apps/storefront/src/messages/{uk,en}/cart.json`
   - Change: add `cart.limit.badge`: uk "Перевищено ліміт", en "Over the order limit".
2. `apps/storefront/src/components/cart-line-notices.tsx:69-70`
   - Change: `<p className="flex flex-wrap items-center gap-2 text-sm text-foreground"><Badge variant="warning">{t("cart.limit.badge")}</Badge><span>{quantityProblemText(t, problem)}</span></p>`.
   - Preserve: the `aria-live` wrapper and the branch order.
   - Verify: drawer and page show the badge on the limit line.
3. The cart line notices spec (`cart-line-notices` or `cart.spec.tsx`, whichever covers the limit branch): assert `§cart.limit.badge`.

### Scope

- Inherit: drawer, cart page, overlay.
- Verify: the visual harness (`bash scripts/visual-compare.sh`) shows a declared diff only on the limit line state.
- Exclude: the checkout summary's refused-line text.

### Validation

- Interface: 375 and 1440, light and dark, uk and en; a line both short and over the limit still shows one notice
  (`lineQuantityProblem` picks it).
- Repository: `pnpm --filter @fluxkit/storefront test`, `pnpm lint` → green.

### Stop conditions

- Stop if `lineQuantityProblem` gained new kinds; each kind needs its badge decided.

### Design documentation

- None.

---

## Plan 3: The order page shows the payment method among the order facts

Written against: `76e0ed7c`.

### Evidence chain

- Surface: `/{locale}/account/orders/{number}` and the guest order page (`OrderDetailsView`).
- Problem: "Спосіб оплати: Тестовий платіжний провайдер …" is the first line of the page, above "Крок 3 з 3" and the `h1`
  (`T-375-account-order.png`).
- Design evidence: `order-details.tsx:184-191`. The comment at `:184` ("The last funnel step while the order still waits…") describes
  `CheckoutSteps` at `:189-191`; the payment line was inserted between them. The page's facts live in the `dl` at `:205-214` as
  `dt w-40 text-muted-foreground` / `dd` rows ("Статус", "Оформлено").
- Owner: `apps/storefront/src/components/order-details.tsx`.
- Uncertainty: none.

### Design decision

Move the payment method into the facts `dl` as a third row after "Оформлено": `dt` `t("payment.method.label")`, `dd`
`t(paymentMethodKey(order.paymentMethod))`, rendered only when `order.paymentMethod != null` (as now).

### Reuse

- The row markup of "Оформлено" (`:210-213`); keys `payment.method.label`, `paymentMethodKey`.

### Changes

1. `apps/storefront/src/components/order-details.tsx`
   - Change: delete the `<p>` at `:185-188`; add the `dl` row. Keep the comment directly above `CheckoutSteps`.
   - Preserve: the step indicator condition, the heading focus target, the live region.
   - Verify: the page starts with the step indicator (awaiting payment) or the `h1`.
2. `order-details` spec: the payment method text is inside the facts list and after the heading.

### Scope

- Inherit: account order page, guest order page, every payment method including COD.
- Exclude: the payment section and `order-method-change.tsx`.

### Validation

- Interface: awaiting-payment, paid, cancelled and COD orders at 375 and 1440.
- Repository: `pnpm --filter @fluxkit/storefront test` → green.

### Stop conditions

- Stop if the order page's top layout changed since `76e0ed7c`.

### Design documentation

- None.

---

## Plan 4: The phone account tab row shows the current section

Written against: `76e0ed7c`.

### Evidence chain

- Surface: every signed-in account page below `lg`.
- Problem: at 375 px the row shows "Мій акаунт · Мої замовлення · Профіль". On "Мої адреси" and "Конфіденційність і дані" the current
  tab is off-screen to the right, so no tab is marked (`T-375-account-addresses.png`, `T-375-account-data.png`).
- Design evidence: `account-nav.tsx:13-16` ("a row of tabs … that scrolls sideways when it does not fit", current tab marked with
  `aria-current` and `border-primary`). The marker only works when the tab is in view.
- Owner: `apps/storefront/src/components/account-nav.tsx`.
- Uncertainty: none.

### Design decision

On mount and when `current` changes, scroll the current tab into view inside the row, without moving the page.

### Reuse

- The existing link with `aria-current="page"`.

### Changes

1. `apps/storefront/src/components/account-nav.tsx`
   - Change: in the client component that renders `AccountNavView`, a `useEffect` keyed on `current` finds the `ul`'s
     `[aria-current="page"]` link and calls `scrollIntoView({ block: "nearest", inline: "nearest" })`; skip when the row does not
     overflow (`scrollWidth <= clientWidth`), which also covers the `lg` side menu. With reduced motion the default behaviour is instant.
   - Preserve: link semantics, the `lg` vertical menu, no page scroll.
   - Verify: at 375 px "Мої адреси" and "Конфіденційність і дані" are visible and underlined on their pages.
2. `apps/storefront/e2e`: an account spec at 375 px asserts the current tab is within the viewport on `/account/data`.

### Scope

- Inherit: all five account pages.
- Exclude: the header account menu.

### Validation

- Interface: 375 and 768 px, uk and en (en labels are longer), light and dark.
- Repository: `pnpm --filter @fluxkit/storefront test`, `pnpm test:e2e` (account specs) → green.

### Stop conditions

- Stop if the owner prefers a wrapping row; that is a different design.

### Design documentation

- None.

---

## Plan 5: "Мої адреси" gets the account back link

Written against: `76e0ed7c`.

### Evidence chain

- Surface: `/{locale}/account/addresses`.
- Problem: the page has its title and "Додати адресу" but no "Назад до акаунта"; Orders, Profile and Privacy have it under the title.
- Design evidence: `2026-11-11-improve-ui-account-orders-back-link.md`, "Design decision": the account area shows its back link in one
  place, one style, one wording. Exemplar `account-data.tsx:147-152`.
- Owner: `apps/storefront/src/components/account-addresses.tsx:126-144`.
- Uncertainty: none.

### Design decision

Under the `h1`, before the notices, render the same link as the exemplar.

### Reuse

- `account.profile.back`; `self-start underline underline-offset-4`; `localizedHref(locale, "/account")`.

### Changes

1. `apps/storefront/src/components/account-addresses.tsx`
   - Change: keep the `header` row (title plus add button); directly after it, the back `Link` with the exemplar classes.
   - Preserve: heading focus after delete, add button state.
   - Verify: the link renders in every state (loading, empty, list, editor open).
2. The addresses spec: the link to `/account` with `§account.profile.back` is present.

### Scope

- Exclude: the empty-state presentation (plain paragraph vs `EmptyState`), which no contract decides.

### Validation

- Interface: 375 and 1440. Repository: `pnpm --filter @fluxkit/storefront test` → green.

### Stop conditions

- None.

### Design documentation

- None.

---

## Plan 6: Stored phones show in the same format as the checkout

Written against: `76e0ed7c`.

### Evidence chain

- Surface: order page "Контакти" (account and guest), account overview "Телефон".
- Problem: "+380501234567" (`T-375-account-order.png`); the checkout's contact summary shows "+380 (50) 123-45-67".
- Design evidence: `lib/checkout-sections.ts:205` formats with `phoneFieldDisplay`; the profile form reads stored values with
  `phoneFieldText(customer.phone ?? "", checkoutConfig.phoneDefaultCountry)` (`profile-forms.tsx:194`).
- Owner: `lib/phone.ts` (helpers exist), `components/order-details.tsx:421`, `components/account-overview.tsx:65`.
- Uncertainty: none. Invalid legacy values fall back to the stored text (`phoneFieldText` keeps digits).

### Design decision

Display a stored phone as `phoneFieldDisplay(phoneFieldText(stored, country), country)` with `country = checkoutConfig.phoneDefaultCountry`.

### Reuse

- `phoneFieldText`, `phoneFieldDisplay` (`lib/phone.ts:515,534`); `checkoutConfig` (`config/checkout.ts:49`).

### Changes

1. `apps/storefront/src/lib/phone.ts`: export `storedPhoneDisplay(stored: string, country: CountryCode): string` composing the two
   helpers; unit test for a UA number, a Polish number and an invalid legacy value.
2. `order-details.tsx:421` and `account-overview.tsx:65`: render `storedPhoneDisplay(…)`; keep the "Не вказано" fallback and the erased
   contact handling.

### Scope

- Inherit: account and guest order pages, account overview.
- Exclude: e-mails and the admin.

### Validation

- Interface: 375, uk and en. Repository: `pnpm --filter @fluxkit/storefront test` → green.

### Stop conditions

- Stop if `phone.ts` helpers changed meaning (re-read `:505-537`).

### Design documentation

- None.

---

## Plan 7: Every button pending label ends with "…"

Written against: `76e0ed7c`.

### Evidence chain

- Problem and evidence: finding 7. Plan D's rule ("trailing … like `cart.line.saving`") was applied to three keys only.
- Owner: `apps/storefront/src/messages/{uk,en}/account.json`, `order.json`, `payment.json`.

### Changes

1. uk and en, these keys get a trailing "…" (replace "..." with "…" where present): `account.register.submitting`,
   `account.logout.pending`, `account.password.saving`, `account.forgot.submitting`, `account.verifyNotice.sending`,
   `account.data.export.pending`, `account.data.delete.submitting`, `order.cancel.pending`, `payment.method.saving`.
   - Preserve: wording otherwise; spinner labels and screen-reader-only loading texts (`*.loading`) are not button labels and stay.
2. Check the overlay `messages-overrides` for the same keys (none at `76e0ed7c`).

### Validation

- Repository: `pnpm --filter @fluxkit/storefront test` (message parity specs) → green.

### Stop conditions

- None.

### Design documentation

- None.

---

## Plan 8: Heisenberg Ice says its delivery story once per product page (overlay only)

Written against: `76e0ed7c`.

### Evidence chain

- Surface: product page, overlay applied (fluxkitcore.com, `P-1440-product-delivery-twice.png`).
- Problem: the trust row's first item and the "Доставка й повернення" note under it carry the same sentence.
- Design evidence: template keeps them distinct: a short claim in the trust row ("Доставка по всій країні") and the detail in the note.
- Owner: `clients/heisenberg-ice/files/apps/storefront/src/messages-overrides/{uk,en}.json` (`trust.delivery`).

### Design decision

The trust row item becomes a short claim again; the note keeps the full sentence.

### Changes

1. Overlay `messages-overrides/uk.json`: `trust.delivery` → "Доставка містом і по Україні" (proposal; the client confirms wording). en
   to match. Update the overlay's `client.json` hashes as `pnpm client:apply --check --all` requires.

### Validation

- Repository: `pnpm client:apply --check --all` → green; apply in a fresh tree and look at home and product page at 375.

### Stop conditions

- Stop if the client wants the full sentence in the trust row; then shorten the note instead (one or the other, not both).

### Design documentation

- None.

---

## Plan 9: The 404 page offers the catalog

Written against: `76e0ed7c`.

### Evidence chain

- Surface: `/{locale}/<unknown>` and removed product links (`app/[locale]/not-found.tsx` → `NotFoundView`).
- Problem: one action, "На головну".
- Design evidence: the shop's other "nothing here" states pair their message with "Перейти до каталогу" (`cart.empty.action`, the empty search,
  `checkout.empty.action`); `ErrorView` already pairs a primary with `secondaryLinkButton` (`status-views.tsx:27-32`).
- Owner: `apps/storefront/src/components/status-views.tsx:37-49`.

### Design decision

Keep "На головну" as the primary link and add "Перейти до каталогу" as a `secondaryLinkButton` beside it, in a
`mt-2 flex flex-wrap gap-3` row like `ErrorView`.

### Changes

1. `status-views.tsx`: `NotFoundView` takes `catalogHref`; `not-found.tsx` passes `localizedHref(locale, "/catalog")`. Label: reuse
   the existing catalog action key (`cart.empty.action`, "Перейти до каталогу") or add `notFound.catalog` with the same text if
   cross-namespace reuse is not allowed by the message specs.

### Validation

- Interface: 375 and 1440, light and dark. Repository: `pnpm --filter @fluxkit/storefront test` → green.

### Stop conditions

- Stop if the owner wants a search box on the 404 instead; that is a larger design.

### Design documentation

- None.
