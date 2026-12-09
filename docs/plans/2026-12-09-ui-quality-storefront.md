# Storefront UI quality audit (ui-quality), 2026-12-09

Status: AUDIT only. Nothing here is implemented, and no product code was changed. The fixes will be merged with the two
parallel audits (Improve UI: design consistency; designers' review: colour and contrast) into one fix plan.
Written against: `main` at `76e0ed7c` (after PRs 453 and 456 to 458: exact "only N left" and the per-variant order limit).

Scope: everything a shopper sees in `apps/storefront`, the parts of `packages/ui` and `packages/theme` it renders, and the
Heisenberg Ice overlay (`clients/heisenberg-ice/`). The admin is out of scope.

## How the audit was done

- **Source.** The `ui-quality` skill's rules 1 to 9 and its conditional patterns. Two read-only reviewers covered
  (a) catalog, product, cart and drawer, and (b) checkout, order, payment, account, legal and error pages. I re-opened every
  finding kept below at its cited line. The ones marked **R** were also reproduced in a running app.
- **Rendered, template.** `76e0ed7c` built locally. The `fluxkit_uiq42_test` database was migrated and seeded with the
  coffee demo (`pnpm seed`). All three demo shipping methods were activated, with manual COD on the pickup point (fake
  provider, `PAYMENT_COD_ENABLED=true`, max 10 000 ₴). The fake payment provider was used. The API ran on 4200 and
  `next dev` on 4201.
  - Captures were made with Playwright Chromium at 375 px (touch), 768 px and 1440 px, light and dark, `uk` plus one `en` page.
  - Interactive flows ran in the built-in browser at 375 px: the capsule machine (order limit 2), the 2-group machine (stock 1)
    and the knock box (stock 4). One local test order was placed (fake payment). A local test account was registered.
- **Rendered, Heisenberg Ice.** `FLUXKIT_CLIENT=heisenberg-ice pnpm client:apply` was run in this worktree and the same pages
  were captured. The tree was restored afterwards (`git status` clean).
- **fluxkitcore.com.** Read-only, guest pages only: search "лід" and the filter sheet at 375 px. No cart writes, orders,
  forms or account actions.
- **Measurements.** No page overflows horizontally at 375, 768 or 1440 px, in the template or the overlay. Every visible
  control under 44 px was listed. Only inline text links (24 px, exempt) and the 40 px rows named in finding 16 remain.
- **Evidence.** Screenshots are in the shared notes folder `side-session-notes/<orchestrator>/ui-quality-storefront-shots/`.
  - Naming: `T` = template, `H` = Heisenberg Ice local, `P` = fluxkitcore.com.
  - The `dark` shots come from the built-in browser, which follows the app's dark theme.
- **Not verified.**
  - Safe-area insets: rule 4 needs a notched device, because Chromium resolves `env()` to 0. Not tested on iOS Safari.
  - Offline behaviour.
  - Local search: the Meilisearch build never started on the scratch database (`search:reindex` reported
    `documents=0`), so the template catalog showed its "filters unavailable" fallback. Search and filters were checked on
    fluxkitcore.com instead.
  - Cash on delivery as a choice: the only test cart (154 900 ₴) was above the COD maximum, so the checkout correctly
    showed "Оплата при отриманні недоступна для замовлення на таку суму".

## Regressions of earlier fixes

None found. The fixes of the 2026-12-03 audit (plans A to G) hold:
- The 44 px `Button`.
- The navigation pending bar, which deliberately stands in for `loading.tsx`, see `(catalog)/layout.tsx:3-5`.
- Undo on cart removal, with a real restore through `POST /store/cart/items`.
- Drawer and page parity, one status colour map, tabular order amounts, `global-error.tsx`, and the header current page.

Two items the old audit recorded as "re-check after the checkout PRs" are **still open**: finding 2 below (the step-1 bottom
bar) and finding 16 (the payment radios, old finding 12).

## Findings, ranked by user impact

Columns:
- **Rank**: 1 means blocks or confuses the purchase, 2 means friction, 3 means polish.
- **Scope**: `T` is the template (core), `O` the overlay.
- **R**: reproduced at runtime. The others were verified in the source.

| # | Rank | Finding | Flow | Evidence | Fix (tokens and i18n only) | Scope |
|---|---|---|---|---|---|---|
| 1 | 1 | **The quantity field cannot be cleared.** Select-all plus Backspace snaps back to "1", so typing 3 gives "13" (typing 5 gives "15"). In the cart the wrong number autosaves after 500 ms. B2B shoppers type quantities. **R** | product page, cart page (`QuantityInput`) | `packages/ui/src/quantity-input.tsx:85` `if (Number.isFinite(next)) {` on a controlled `value`: an empty field is NaN, so nothing is sent and React restores the old value. Measured on `/uk/p/knock-box`: after Backspace `"1"`, after typing 3 `"13"`. | Keep a local string draft that may be empty. Clamp and commit on blur or Enter, or once the draft is a valid number. Select the text on focus as well. A spec covers clear, retype and blur-on-empty (back to the last valid value). | T |
| 2 | 1 | **Checkout bottom bar on step 1: a faded "Оформити замовлення" with "Виберіть спосіб оплати"** while the shopper is filling in contacts. That instruction cannot be acted on yet. The section's own full-width primary "Перейти до доставки" is on screen at the same time. Still open from the 2026-12-03 audit. **R** | checkout, all steps before payment | `T-375-dark-checkout-step1-bottom-bar.jpg`. `checkout-page.tsx:283-288`: `block` is `"paymentMethod"` while the payment context key is `null`. `:491` `{t(BLOCK_KEYS[block])}`. The section's CTA is at `checkout-section.tsx:127-136`. | While the open section is not `payment`, the bar shows the total and either the open step's hint or nothing. Show the submit as `secondary`, or hide it, until payment is reachable: one primary per view. No new copy is needed if the reason line is simply hidden. | T |
| 3 | 1 | **The bottom bar asks the shopper to press a button that is not on screen.** "…натисніть «Гаразд», щоб продовжити" (and the same for `confirmTotal` and `confirmShipping`). The "Гаразд" and "Підтвердити" buttons live in the summary at the top of the page, and the submit is truly `disabled`. | checkout after a price, total or shipping change | `messages/uk/checkout.json:39` `checkout.blocked.pricesChanged`. `checkout-page.tsx:491`. The buttons are at `checkout-summary.tsx:210,222,237`. | When `block` is one of those three, render the confirm action inside the bar, or a "Переглянути" link that scrolls to the alert and focuses it. The bar's text then matches what the shopper can reach. | T |
| 4 | 1 | **"Спробувати ще раз" on the route error page does nothing after a server error.** `reset` only clears the boundary, so the same server payload throws again. | any page whose server render fails (API outage): catalog, product, order, account | `app/[locale]/error.tsx:17` `onRetry={reset}`. `global-error.tsx:59` already uses `retry ?? reset`. Next 16 passes `retry`, which refreshes and then resets. | Accept `retry?: () => void` and pass `onRetry={retry ?? reset}`, as `global-error.tsx` does. Add a regression spec. | T |
| 5 | 1 | **A cart line at its per-order limit disables "+" without saying why.** This affects both the drawer and the cart page. The product page says "Не більше 2 шт. в одному замовленні", but the cart does not, so a limit looks like a bug or a stock problem. The limit text appears only when the quantity is *above* the limit. **R** | drawer and cart page, new limit feature (ADR 0072) | `T-375-dark-drawer-at-order-limit-no-reason.jpg`. The capsule machine line at 2: `+` disabled, no `aria-describedby`, no text. `lib/cart-model.ts:80` `line.quantity > line.maxOrderQuantity`. `cart-drawer-quantity.tsx:75`. `cart-page.tsx:232` `max={effectiveLineLimit(...)}` without `describedBy`. | When `maxOrderQuantity !== null`, show the existing `product.quantity.orderLimit` text under both steppers (or a new `cart.limit.hint` in uk/en) in `text-sm text-muted-foreground`. Give it an id, and link it from the stepper (`QuantityInput describedBy`, and the drawer group's `aria-describedby`). | T |
| 6 | 1 | **The product page lets the shopper add more than the stock.** A low-stock variant shows only "Залишилось мало", and the stepper has no stock cap. Tapping + three times and "Додати" on a variant with 1 in stock added 3. The drawer then opened with "Недостатньо в наявності · Доступно лише 1 шт." and checkout blocked. In the cart a line at exactly its stock keeps `+` enabled, so the next tap creates the problem again. **R** | product page, then drawer and cart | `T-375-dark-drawer-after-adding-3-of-stock-1.jpg`, `T-375-dark-cart-short-line.jpg`. `/uk/p/espresso-machine-2-group`: stock 1, quantity 3 accepted. `/uk/p/knock-box`: stock 4, the field accepts 13. | Depends on the `maxQuantity = min(reservable, limit)` step named in `docs/HANDOFF.md` section 2, item 000. Once the cart knows the orderable count for every line, cap the cart stepper at it. On the product page, after an add whose resulting line is short, show the cart's "only N" note next to the buy button (inline and in the sticky bar), not only in the drawer. Whether the product page may show the exact count before the add is an owner decision (the owner's "always show N" covers the cart). | T |
| 7 | 1 | **On phones the sticky buy bar hides add failures.** The failure `Alert` is in the inline form, which is off screen while the bar shows. A stock, limit or network failure ends with the bar back to idle. | product page, phone | `product-purchase.tsx:163-166` `barNote` ignores `status.state === "failed"`. The alert is at `product-purchase-form.tsx:231-233`. `card-add-button.tsx:153-154` already pushes a danger toast for the same case. | When the add failed, the bar shows `t(status.messageKey, status.values)` in `text-danger`, or pushes the danger toast as the card button does. | T |
| 8 | 2 | **Focus falls to `<body>` in two cart moments.** First, pressing `+`/`−` up to the bound disables the focused button. Second, removing a line focuses nothing unless the cart becomes empty; the drawer has no handling at all. Keyboard and screen-reader shoppers lose their place in the cart. **R** | product page, cart page, drawer | Measured: `document.activeElement` is `BODY` after `+` reaches 2 on the capsule machine, and after "Видалити" on the cart page. `quantity-input.tsx:66,94` (`disabled=`). `cart-drawer-quantity.tsx:65,75`. `lib/cart-model.ts:230` (focus moves only when `after === 0`). `cart-drawer.tsx:80-82`. | (a) Stepper bounds use `aria-disabled` plus a guard in `onClick` and the `aria-disabled:opacity-50` style. The product add button already does this (`product-purchase-form.tsx:160-161`). (b) After a removal, focus the Undo action of the new toast, else the next line's title link, else the list heading. In the drawer, fall back to `[data-autofocus]`. | T |
| 9 | 2 | **On phones the current account tab is off screen.** The tab row scrolls horizontally, but it does not scroll the current tab into view. On "Мої адреси" and "Конфіденційність і дані" the shopper sees "Мій акаунт · Мої замовлення · Профіль" and no marked tab. **R** | account section, 375 px | `T-375-light-account-data-current-tab-offscreen.png`. Measured: the current tab starts at x=377 (addresses) and x=493 (data) in a 375 px viewport, with `scrollWidth` 718. `components/account-nav.tsx:30` `overflow-x-auto`. | On mount, `scrollIntoView({ inline: "center", block: "nearest" })` on the `aria-current` tab, or set `scrollLeft`, without smooth scrolling under reduced motion. Optionally add an end fade with a token colour to show there is more. | T |
| 10 | 2 | **Similar products cannot be told apart on phone cards.** Titles clamp at two lines, so all seven paper cups read "Паперовий стаканчик…". The difference (wall, colour, volume) is cut off, and B2B buyers pick by exactly that. | catalog, category, search grid at 375 px | `T-375-light-category-titles-clamped.png`. `components/cards/grid-card.tsx:103` and `list-card.tsx:65` `line-clamp-2`. | Owner decision. Option 1: `line-clamp-3` below `sm`. Option 2: show the distinguishing option or attribute line under the title (data-driven, from the product type). Option 1 is the smaller change. Checked overlap with the Improve UI session: this is about readability, not design. | T |
| 11 | 2 | **The payment hand-off page has no spacing at all, and its error state shows two filled primaries.** `py-xl` and `space-y-md` are not theme utilities (only `--spacing` exists), so neither generates CSS. The design guard does not catch named classes that resolve to nothing. | payment hand-off (redirect to provider), error state | `components/payment-handoff-page.tsx:51` `className="py-xl"`, `:52` `space-y-md`. `packages/theme/src/tailwind.css:42` `--spacing: var(--fk-space-unit);` (no `--spacing-xl`/`-md`). Error actions are at `:57` (`linkButton`) and `:64` (primary `Button`). | Use `py-8` and `flex flex-col gap-4`, and make retry `variant="secondary"`. Follow-up for the guard: fail on spacing utilities with a named suffix the theme does not define. | T |
| 12 | 2 | **Order and confirmation page: "Спосіб оплати: …" renders above "Крок 3 з 3" and the order heading.** **R** | order confirmation, guest and account order page | `T-375-dark-order-payment-line-above-steps.jpg`. `components/order-details.tsx:185-189`, inserted between the funnel comment (`:184`) and the element it describes. | Move it into the status `<dl>` as a `dt`/`dd` row ("Спосіб оплати"), next to Status and Placed. | T |
| 13 | 2 | **Undo of an over-limit line fails.** Undo re-adds the old quantity, and the API refuses adds above the limit (ADR 0072, decision 3), so the shopper gets a danger toast and the line is gone. | cart and drawer, Undo after removal | `lib/cart-handlers.ts:62` `store.restoreRemovedLine(variantId, line.quantity, isValid)`, which is additive. | Restore `min(line.quantity, effectiveLineLimit(line.maxOrderQuantity))`. Name the reduced quantity in the Undo result notice, or retry at the limit on `quantity_limit`. | T |
| 14 | 2 | **Product page limit state is inconsistent after an add reaches the limit.** The stepper shows 1 with `+` enabled while the note says nothing more can be added. The limit notes are outside the live region, so they are not announced. The page keeps the page-load limit after the server answers with a different one. **R** (stepper) | product page, limited variant | `T-375-dark-product-at-limit-message.jpg`. `product-purchase-form.tsx:154` `max={Math.max(MIN_LINE_QUANTITY, room)}` (room 0 shows as 1). The notes are at `:186-221`, outside `role="status"` at `:227`. The stale limit is at `product-purchase.tsx:143`. | At `room === 0`, disable the stepper (`aria-disabled`, see finding 8) and keep the note. Render the notes inside an always-mounted polite region. Prefer the server problem's `limit` value over the page-load value. | T |
| 15 | 2 | **The drawer's blocked-checkout reason has no way to the problem line.** It says "Змініть 1 товар, щоб продовжити." The cart page adds "Перейти до першого". | drawer with a short or over-limit line | `cart-drawer-view.tsx:150`. Compare `cart-page.tsx:606` `cart.checkout.firstLine`. | Add the same first-line link, which scrolls that line into view inside the drawer and focuses its stepper. | T |
| 16 | 3 | **Rows under the project's 44 px convention, and three radio styles in one checkout.** The rows pass WCAG 2.5.8 AA. Old finding 12 is still open and wider than recorded. | header search suggestions, checkout pickup and city lookup, saved addresses, order page provider choice | 40 px: `search-box.tsx:145` and `lookup-combobox.tsx:145` (`px-3 py-2`; measured 40 px on "Відділення 1"), `saved-address-choice.tsx:25,33` (`px-2 py-2`). About 24 px: `payment-section.tsx:177` (order page provider radios, no `min-h-11`). Bare radios at `payment-method-choice.tsx:38-46`, against the delivery cards at `delivery-section.tsx:94,104`. | `flex min-h-11 items-center` on the option rows. Give the payment radios, the order provider radios and the saved-address choice the delivery option-card classes (`border-2 … has-checked:border-primary`, `size-5 accent-primary`). Drop the extra `role="radiogroup"` inside the `<fieldset>` (`payment-section.tsx:173`). | T |
| 17 | 3 | **Some loading placeholders do not match the final layout,** so the page jumps when data lands. | checkout payment section, order confirmation right after placing | `payment-method-choice.tsx:132` is one `h-12` bar, replaced by two or three 44 px rows plus notes. `guest-order-page.tsx:76-80` is a spinner plus `h-32`, replaced by steps, heading, status list, save-link callout and payment block. | Use two `h-11` row skeletons plus a note line. Shape the confirmation skeleton like those blocks, with the existing 200 ms reveal (`lib/loading-reveal.ts`). | T |
| 18 | 3 | **In the orders list only the order number is tappable,** inside a bordered card that looks fully tappable. | account → orders | `account-orders.tsx:77-82` (link on the title text, about 28 px). | Make the whole card the target: `relative` on the card and a stretched `::after` on the link. | T |
| 19 | 3 | **Password managers cannot tie a new password to the account,** so iOS and Android often do not offer to update the saved login. | profile → password change, reset password | `profile-forms.tsx:151-175` and `account-reset-password.tsx:77-101`: `new-password` without an `autocomplete="username"` field. | Add a read-only (or visually hidden, not `display:none`) `<input autoComplete="username" value={email}>` in each form. | T |
| 20 | 3 | **Order cancel is confirmed with a filled primary button,** the same look as "Оплатити зараз" on the same page. Address delete already uses the danger tone. | order page, cancel | `order-details.tsx:241-246` `<Button onClick={onConfirmCancel}>`. Compare `account-addresses.tsx:240`. | `variant="danger"` (token `danger`). | T |

Lower-impact items (nits), for the consolidated plan:
- **Checkout bar total.** No `tabular-nums`, although it changes with the delivery method. `checkout-page.tsx:464`. Fix: add `tabular-nums`.
- **Email fields.** No `autoCapitalize="off" spellCheck={false}`. Locations: `checkout-page.tsx:388-395`, `login-form.tsx:75-77`,
  `register-form.tsx:84`, `account-forgot-password.tsx:67-69`. Android keyboards capitalise without them.
- **Dialogs.** `sign-in-modal.tsx:57` and `packages/ui/src/dialog.tsx:80` use `shadow-card`, but the contract assigns
  `shadow-overlay` to surfaces over the page. This extends the old finding 8.
- **Pickup-point search.** It drops the abort signal (`delivery-section.tsx:292`), so superseded requests still run to the
  end. The answer is discarded correctly; pass `signal`.
- **Address legend.** `checkout-address-fields.tsx:52-53` puts an `h2` inside a `legend` under the Delivery `h2`. Use `h3`.
- **Payment return page.** Its secondary links have no focus ring (`payment-return-page.tsx:147`).
- **Filter sheet.**
  - It has no "clear all" inside (`P-375-light-search-filters-sheet.jpg`: only close and "Застосувати фільтри").
  - It has no top safe-area padding (`globals.css:350-351`; 0 today, because `viewport-fit` is deliberately not set).
- **Range filter placeholders.** They are not locale-formatted (`search-filters.tsx:103`, "1.5" in `uk`).
- **Header search toggle.** It is an `<a aria-expanded>`, announced as a link (`header-search-toggle.tsx:46-51`). Add
  `role="button"` after hydration.
- **Drawer line title link.** It has no minimum hit box (`cart-drawer-view.tsx:227`). Match the page's `inline-flex min-h-6`.

### Heisenberg Ice overlay

- No overlay-only UI quality defect was found. Every page captured with the overlay has no overflow and no control under
  44 px except inline links (`H-375-light-home.png`, `H-375-light-product-limit.png`).
- The overlay replaces none of the components in findings 1 to 20, so every fix is a core fix that reaches fluxkitcore.com
  when deployed.
- The overlay's `checkout-preferences.ts` (save address ticked by default) is unaffected.
- Plan G's single delivery story is in place: the trust row and the delivery note both say "У місті — кур’єр або самовивіз;
  по Україні — Нова пошта".

## ui-quality review lines

```
major packages/ui/src/quantity-input.tsx:85 — controlled number field ignores an empty value; select-all + Backspace snaps back to "1", typing 3 gives "13", the cart autosaves it → local string draft, commit on blur/Enter/valid number
major apps/storefront/src/components/checkout-page.tsx:491 — bar shows a disabled submit + "Виберіть спосіб оплати" during contact/delivery steps, next to the step's primary; "натисніть «Гаразд»" names a button scrolled out of view → hide the reason before payment, submit secondary until reachable; confirm action inside the bar
major apps/storefront/src/app/[locale]/error.tsx:17 — onRetry={reset} cannot recover a failed server render → onRetry={retry ?? reset}
major apps/storefront/src/lib/cart-model.ts:80 — limit text only when quantity > limit; at the limit + is disabled with no reason (drawer, cart page) → always-on "Не більше N шт." hint linked via aria-describedby
major apps/storefront/src/components/product-purchase.tsx:163 — sticky bar note ignores a failed add; the inline Alert is off screen → failure text in the bar or a danger toast
major apps/storefront/src/components/product-purchase-form.tsx:154 — no stock cap and no exact count on the product page; 3 of a stock-1 variant are added, checkout then blocks → after the HANDOFF min(reservable, limit) step, cap the cart stepper and echo the cart's "only N" next to the buy button
minor packages/ui/src/quantity-input.tsx:94 — disabling the pressed stepper button drops focus to <body> (also cart-drawer-quantity.tsx:75; removal: cart-model.ts:230, cart-drawer.tsx:80) → aria-disabled + guard; focus Undo/next line after removal
minor apps/storefront/src/components/account-nav.tsx:30 — current tab off screen at 375 px (x=377/493) → scroll the aria-current tab into view on mount
minor apps/storefront/src/components/payment-handoff-page.tsx:51 — py-xl / space-y-md generate no CSS; two filled primaries on error → py-8, flex gap-4, secondary retry
minor apps/storefront/src/components/order-details.tsx:185 — payment-method line above the step indicator and h1 → row in the status <dl>
minor apps/storefront/src/lib/cart-handlers.ts:62 — Undo re-adds an over-limit quantity the API refuses → restore min(quantity, limit)
minor apps/storefront/src/components/payment-method-choice.tsx:132 — one h-12 skeleton for 2–3 rows + notes; guest-order-page.tsx:76 spinner + h-32 for a full order layout → shaped skeletons after 200 ms
minor apps/storefront/src/components/lookup-combobox.tsx:145 — 40 px options (also search-box.tsx:145, saved-address-choice.tsx:25; ~24 px payment-section.tsx:177) → min-h-11
minor apps/storefront/src/components/checkout-page.tsx:464 — bar total updates without tabular-nums → tabular-nums
nit apps/storefront/src/components/account-orders.tsx:77 — only the order number is a link inside a card-shaped target → stretched link
+9 more truncated (findings 10, 12, 14, 15, 19, 20 and the nits above)
```

### Checked and passing, with evidence

- **Rule 1, skeletons.**
  - The navigation pending bar shows after the reveal delay, and its sweep is off under reduced motion (`navigation-feedback.tsx`, `globals.css:126-133`).
  - The checkout skeleton is in `checkout-loading.tsx`.
  - The cart line skeleton is shared by the page and the drawer.
  - The orders list Suspense fallback is its own skeleton (`account-orders.tsx:278-283`).
- **Rule 2, Undo.**
  - **R:** the toast "Товар видалено · Скасувати" restores through `POST /store/cart/items`.
  - The 8 s timer pauses on hover and focus (`toast.tsx:116-132`).
  - The action is announced (`cart-undo-notices.tsx:163`).
  - Hard deletes confirm instead: the address delete uses `ConfirmDialog tone="danger"`; erasure needs the password plus a typed word (**R**, `T-375-light-account-data-current-tab-offscreen.png`).
- **Rule 3, targets.**
  - **R:** no control under 24 px on any page.
  - 44 px holds for the `Button`, the steppers, the city chips, the filter rows (**R** on fluxkitcore.com, 44 px), the section headers and the header icons.
  - The password eyes are 40 px with a `::after` overlay.
- **Rule 4, safe area.** `.fk-bottom-bar` pads `max(0.75rem, env(safe-area-inset-bottom))` (`globals.css:376-378`); it carries the buy bar, the cart bar, the checkout bar and the filter Apply bar. Unverified: needs a device.
- **Rule 5, tabular numbers.** `QuantityInput`, the buy bar, the drawer subtotal, the free-shipping bar, the summaries, the countdown and the order amounts. The one gap is in the nits.
- **Rule 6, one-time codes.** Not applicable: email verification and password reset use link tokens.
- **Rule 7, double submit.**
  - Checkout: the submitting ref, `disabled` plus `aria-busy`, and the `Idempotency-Key` per request hash.
  - Product add: the `inFlight` ref plus `aria-disabled`.
  - Forms: `use-form.ts:66,75`.
  - Erasure: `disabled={pending}`.
- **Rule 8, motion.** Drawer, dialog and toast use CSS transitions, which are retargetable. Reduced motion zeroes durations. The checkout chevron is `motion-safe`, and the spinners use `motion-reduce:animate-none`.
- **Rule 9, states.**
  - **R:** an empty submit on sign-in focuses the first invalid field and shows an error summary.
  - The lookup has empty, error-with-retry and stale states, plus a live region.
  - Search unavailable falls back to "Фільтри тимчасово недоступні" with retry (**R**, local).
  - A failed submit keeps the typed input.
- **Inputs, R.**
  - Contact: `email`/`email`; phone `tel`/`tel`/`tel` with a labelled country select ("Країна телефону"). Autofill of `+380671234567` lands as `(67) 123-45-67` under +380.
  - Names: `given-name`/`family-name`.
  - Address: `address-level1/2`, `postal-code`, `address-line1/2`.
  - Passwords: `current-password` and `new-password`.
  - Quantity: `inputmode=numeric`.
  - Search: `type=search`, `enterkeyhint=search`.
- **Focus and keyboard, R.**
  - "Перейти до доставки" moves focus to the next section header.
  - A city chip fills the city and focuses the branch field.
  - Arrow Down plus Enter picks a branch.
  - The filter sheet traps Tab, closes on Escape and returns focus to the trigger (source).
- **Optimistic quantity.** `quantity-autosave.ts` rolls back on failure.
- **Order limit on the product page, R.** The stepper stops at 2 with a persistent note. A second add shows "У кошику вже 2 шт…" and marks the button `aria-disabled`.

### Skip lines

- Skipped: command menu and shortcut hints. No surface has 10 or more actions, and there are no shortcuts.
- Skipped: predictive back. This is web only.
- Skipped: nested hover menus. The header menus are click-to-open `<details>`.
- Skipped: stale-while-revalidate. There is no SWR or TanStack Query; the cart store uses "last request wins".
- Skipped: view transitions. No `view-transition-name` is used.
- Skipped: continuous corners. The radii are role tokens; `corner-shape` would only be a progressive enhancement.
- Skipped: swipe-to-dismiss sheet. The drawer and the filter sheet close with a button, Escape and the backdrop. A swipe is a nice-to-have, not a defect.
- Skipped: BlurHash/LQIP. The image boxes reserve their aspect ratio.

## Suggested grouping for the consolidated fix plan

| Group | Findings | Owner files | Notes |
|---|---|---|---|
| Q1 Quantity control | 1, 8a, 14 | `packages/ui/src/quantity-input.tsx`, `cart-drawer-quantity.tsx`, `product-purchase-form.tsx` | Shared primitive (the admin consumes it too); a unit spec per behaviour |
| Q2 Order limit and stock in the cart | 5, 6, 13, 15 | `lib/cart-model.ts`, `cart-line-notices.tsx`, `cart-page.tsx`, `cart-drawer-view.tsx`, `cart-handlers.ts` | 6 waits for the HANDOFF `min(reservable, limit)` step; uk/en keys only if a new hint key is chosen |
| Q3 Checkout bottom bar | 2, 3, nit `tabular-nums` | `checkout-page.tsx`, `checkout-summary.tsx` | Checkout surface: plan note first (AGENTS.md section 7) |
| Q4 Error and payment pages | 4, 11, 12, 17, 20 | `app/[locale]/error.tsx`, `payment-handoff-page.tsx`, `order-details.tsx`, `guest-order-page.tsx`, `payment-method-choice.tsx` | Payment pages are UI only, with no change to payment logic |
| Q5 Product buy bar | 7 | `product-purchase.tsx` | |
| Q6 Navigation and lists | 8b, 9, 10, 16, 18 | `account-nav.tsx`, `cart-model.ts`, `cart-drawer.tsx`, cards, lookup and search rows, radios | 10 needs the owner's choice |
| Q7 Forms polish | 19, email nits, legend, dialogs shadow | auth and profile forms, `packages/ui/src/dialog.tsx` | |

Q1 and Q2 both touch the cart steppers: build Q1 first.
