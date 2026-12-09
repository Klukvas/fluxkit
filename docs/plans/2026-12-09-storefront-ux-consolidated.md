# Storefront UI, UX and user-flow fix plan (consolidated, 2026-12-09)

Status: PLAN, approved by the owner 2026-12-09 (answers at the end). Nothing implemented yet. Items that depended on an owner answer are marked **(Q n)**.

## Goal

Make the customer storefront (template and the Heisenberg Ice overlay; not the admin) convenient end to end for an ordinary shopper:
nothing that blocks or confuses the purchase, no friction in the common flows, one colour language for "act", "selected", "must fix" and
"worth knowing".

## Sources (existing functionality found)

Three independent audits of the same day, all against `main` at `76e0ed7c` (stock hint and order limit merged; PR 459 merged since,
API only):

| Audit | File (PR) | Lens |
|---|---|---|
| UI Quality | `2026-12-09-ui-quality-storefront.md` (PR 460) | states, focus, targets, forms, motion; 20 findings + nits |
| Improve UI | `2026-12-09-improve-ui-storefront.md` (PR 461) | consistency with the shop's own design decisions; 9 findings with plans |
| Colour and attention | `2026-12-09-color-attention-review.md` (PR 462) | palette, semantic colour, WCAG and colour vision; C1 to C11 |

Ids below: `Q#` = UI Quality finding, `I#` = Improve UI finding/plan, `C#` = colour change. Each source file holds the evidence
(`file:line`, screenshots, ratios) and the detailed fix; this plan does not repeat it. No regressions of the 2026-12-03 audit were found.
All three agree: no horizontal overflow, no enabled text below AA, both dark themes are designed.

## Overlapping findings, merged

| Topic | Merged from | One fix |
|---|---|---|
| Checkout bottom bar names a blocker the shopper cannot act on | Q2, Q3, I1, C2 (reason colour) | Bar shows the real first blocker: cart lines first (link to cart), then the open step; the price/shipping confirm action inside the bar |
| Order page: "Спосіб оплати" above the step indicator | Q12, I3 | Row in the facts `dl` |
| Phone account tab row hides the current tab | Q9, I4 | Scroll the `aria-current` tab into view |
| Cart line at or over the order limit looks unexplained | Q5, I2, C2 | Always-on limit hint at the limit; warning→danger badge when over (blocking) |
| Blocked CTA looks enabled / illegible | C1, Q2 | `unavailable` button look, `opacity-50` only for busy |

## Fix PRs and lanes

Lanes run in parallel sessions; inside a lane PRs go in order. Path ownership keeps lanes from touching the same files.

### Lane A: purchase flow (sequential)

| PR | Items | Owned paths (main ones) |
|---|---|---|
| A1 Quantity control | Q1 (field cannot be cleared: typing 3 gives 13, cart autosaves it), Q8a (`aria-disabled` bounds keep focus), Q14 stepper at `room === 0` | `packages/ui/src/quantity-input.tsx` (+ spec), `cart-drawer-quantity.tsx` |
| A2 Cart line states | Q5 limit hint at the limit (drawer + page, `aria-describedby`), I2 limit badge, C2 blocking stock badges `danger` / low stock stays `warning`, Q6 cart stepper capped at `maxQuantity` (PR 459 gives it), Q13 Undo restores `min(quantity, limit)`, Q15 drawer "Перейти до першого", Q8b focus after removal, C1 adoption on cart and drawer CTAs | `cart-line-notices.tsx`, `cart-model.ts`, `cart-page.tsx`, `cart-drawer*.tsx`, `cart-handlers.ts`, `messages/*/cart.json` |
| A3 Product page | Q7 sticky bar shows add failures, Q14 limit notes in a live region and server limit wins, Q6 product-page part **(Q3)**, sold-out "+" disabled (C1), focus not obscured by the sticky buy bar (WCAG 2.4.11, `scroll-padding-bottom`), C10 active gallery thumbnail outline, C1 adoption | `product-purchase*.tsx`, `sticky-buy-bar.tsx`, `product-purchase-gallery.tsx`, `globals.css` (scroll padding only) |
| A4 Checkout bar and summary | Q2, Q3, I1, C2 checkout part (stock alert `danger`, reason colour), bar total `tabular-nums`, one alert per refusal cause, submit `unavailable`/disabled while a line problem is known **(Q2)** | `checkout-page.tsx`, `checkout-summary.tsx`, `messages/*/checkout.json`. Checkout: AGENTS.md section 7, this plan is its plan note; no change to order or payment logic |

A2 to A4 start after A1 and after B1 (they use the `unavailable` button).

### Lane B: colour foundations (core)

| PR | Items | Owned paths |
|---|---|---|
| B1 Buttons, alerts, hover, guard | C1 `unavailable` button variant/prop (additive, `packages/ui`), C6 AA hover via `color-mix` toward `foreground` (CSS class, not an arbitrary value), C11 contrast guard sees `/<n>` modifiers and checks text at 4.5, C3 `info` alert border = ink (+ `docs/contracts/theme-tokens.md` reason line, `payment-return-page.tsx` tone map), C8 placeholders `text-muted-foreground`, C9 Undo toast emphasis swap and free-shipping fill `success` | `packages/ui/src/{button,alert,toast,styles}.tsx`, `packages/ui/src/motion.css`, `packages/theme/src/contrast.spec.ts`, `payment-return-page.tsx`, `cart-undo-notices.tsx` (C9 only) |
| B2 Selection is ink, action is primary | C7: selected option chip, current page, current step ink fill; header "Шукати" `secondary`; completed step check glyph; C10 search-pending skeleton instead of `opacity-60` | `option-picker.tsx`, `pagination.tsx`, `step-indicator.tsx`, `search-box.tsx`, `search-island.tsx` |
| B3 Template tokens | C4 template `danger` → `#8d1925` / `#ff8fa3` **(Q1)**, C10 template dark `warning` → `#f5b041`; `email-theme.ts`, values table in `docs/contracts/theme-tokens.md`, `CHANGELOG.md` | `packages/theme/src/tokens.css`, `email-theme.ts` |

Visual comparison will report diffs for B1 to B3; each PR declares them in `.visual/exceptions.json`.

### Lane C: account, order and error pages

| PR | Items | Owned paths |
|---|---|---|
| C1 Order and account | Q12/I3 payment method row, Q20 cancel confirm `danger`, I6 stored phone formatted like the checkout, Q9/I4 current tab in view, I5 addresses back link, Q18 whole order card tappable, Q19 hidden `username` field for password managers, I7 pending labels end with "…", email fields `autoCapitalize="off" spellCheck={false}`, address legend `h3`, one payment deadline and one status in the default order view | `order-details.tsx`, `account-*.tsx`, `profile-forms.tsx`, `login-form.tsx`, `register-form.tsx`, `lib/phone.ts`, `messages/*/{account,order,payment}.json` |
| C2 Errors and payment pages | Q4 route error retry uses `retry ?? reset`, Q11 payment hand-off spacing (`py-xl`/`space-y-md` generate no CSS) and one primary + design-guard rule for undefined named spacing utilities, Q17 skeletons shaped like the final layout, I9 404 offers the catalog | `app/[locale]/error.tsx`, `payment-handoff-page.tsx`, `guest-order-page.tsx`, `payment-method-choice.tsx`, `status-views.tsx`, `packages/theme/src/design-guard.spec.ts` |

### Lane D: lists, targets and small polish (after A2, it shares the drawer)

Q10 card titles 3 lines below `sm`, availability badges do not wrap on phone cards, catalog sort label visually hidden below `lg`,
Q16 option rows `min-h-11` and the delivery option-card look for payment, order-provider and saved-address radios, filter sheet
"clear all", locale-formatted range placeholders, header search toggle `role="button"`, drawer title link hit box, dialogs
`shadow-overlay`, pickup search passes `signal`, payment return links get a focus ring, native checkbox/radio use `border-input`.

### Lane E: Heisenberg Ice overlay **(Q4)**

I8 trust row says a short claim ("Доставка містом і по Україні"), the note keeps the full sentence; C10 delivery-step titles
`text-foreground`; C5 light `danger` → `#8a1619` (+ overlay `email-theme.ts`). `client.json` hashes updated; `pnpm client:apply --check --all`.

## Orchestrator decisions (ordinary design choices, recorded here)

- Keep the preselected delivery method at checkout (fewer taps for repeat B2B buyers); the cart already says delivery is calculated at
  checkout.
- One payment deadline (the order's cancel deadline) and one status in the default order view; the payment link expiry moves to the
  payment block.
- Card titles: 3 lines below `sm` (smaller change than an option line; revisit if long titles still collide).
- Availability badge on cards: `whitespace-nowrap`, compact size; copy unchanged.
- Catalog sort label: visually hidden below `lg`, visible on desktop.
- Cart count badge stays `danger` (owner's choice of 2026-11-02).
- No second ice-blue hue for Heisenberg Ice and no `--fk-color-sale` token now.
- Heisenberg Ice dark announcement bar: unchanged.
- Blocking badges are outlined `danger` with a glyph; filled `danger` stays the discount badge.

## Risks

- B1 changes `packages/ui`, which the admin also uses: the `unavailable` prop is additive and the hover change applies to admin buttons
  too (it raises contrast). Admin e2e must stay green.
- A4 touches the checkout page: UI only; the server stays the judge of stock, limits and totals.
- B3 changes how the template looks (red family). Clients that override `danger` (Heisenberg Ice does) are unaffected.

## Verification (every PR)

`pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm check:boundaries`, `pnpm test` for touched packages including
`pnpm --filter @fluxkit/theme exec vitest run` (design and contrast guards), storefront e2e for touched flows with a unique port block,
the visual comparison with declared exceptions, and the admin e2e for B1. Look at 375 and 1440 px, light and dark, `uk` and `en`,
template and overlay applied.

## Docs to update

`docs/contracts/theme-tokens.md` (B1 reason line, B3 values), `CHANGELOG.md`, `docs/files/*` for new files, `docs/HANDOFF.md`, overlay
`README.md` for lane E.

## Owner questions

Answered by the owner on 2026-12-09: **all four as recommended.** Q1 yes (oxblood `danger`), Q2 yes (submit unavailable while a line
problem is known), Q3 yes (product page caps at the orderable count and shows N; the store product API gains an additive per-variant
orderable count when stock is low or short, the same rule as the cart's `maxQuantity`), Q4 yes (lane E now; the client reviews on the
test shop).

1. **Template error colour (C4).** Move the template's `danger` from tomato `#b83224` to oxblood `#8d1925` (dark `#ff8fa3`)? It separates
   errors from the red brand action and from `warning` for deuteranopes; the discount badge, cart count and mail danger follow.
   Recommended: yes.
2. **Checkout submit with a known line problem.** Make "Оформити замовлення" unavailable (focusable, `aria-disabled`) while a line is over
   its order limit or above the stock, instead of letting the shopper fill three sections and be refused? Recommended: yes.
3. **Product page stock.** Cap the product page stepper at the orderable count and say "Доступно лише N шт." when the shopper reaches it
   (the cart already shows N)? Recommended: yes.
4. **Heisenberg Ice overlay (lane E).** Darker light red, a shorter trust-row claim and ink delivery-step titles change the client's
   design and copy. Do them now, or wait for the client's sign-off? Recommended: do them now, the client reviews on the test shop.
