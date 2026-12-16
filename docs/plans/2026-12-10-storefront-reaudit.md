# Storefront re-audit after the UX lanes, 2026-12-10

Follow-up (2026-12-13): R1–R6 and R8–R11 implemented, R7 accepted ([fix plan](2026-12-13-storefront-reaudit-r1-r11.md)).

The original audit re-checks the three audits of 2026-12-09
([ui-quality](2026-12-09-ui-quality-storefront.md), [improve-ui](2026-12-09-improve-ui-storefront.md),
[colour and attention](2026-12-09-color-attention-review.md)) after their [consolidated fix plan](2026-12-09-storefront-ux-consolidated.md)
was implemented (PRs 468 to 478, merged and deployed).
Written against: `main` at `628e9459`. Scope: the customer storefront and the Heisenberg Ice overlay. The admin is out of scope.

## How it was done

- Two independent read-only auditors, each in its own worktree, database, Meilisearch prefix and ports:
  - **ui-quality pass**: the `ui-quality` skill; checked every finding and nit of the ui-quality audit.
  - **improve-ui and colour pass**: the `improve-ui` skill plus WCAG contrast of the rendered colours (canvas-resolved, so
    opacity and translucent layers count); checked every finding of the improve-ui audit and of the colour review; keyboard
    Tab walks of header, product page, cart, checkout and footer.
- Both: coffee demo seed, the three demo shipping methods active, manual COD on the pickup point, fake shipping and payment
  providers, search on; `next dev`; Playwright Chromium with reduced motion at 375 px (touch), 768 and 1440, light and dark,
  `uk` and `en`. Problem carts were made by lowering a variant's order limit or stock under an existing line.
- Flows: product page at the order limit, at the stock bound and sold out; drawer; cart and checkout with over-limit and
  short-stock lines; blocked checkout walked to submit; guest checkout (pickup point, city and branch lookups) to the fake
  payment hand-off; signed-in COD and fake-provider orders; registration and every account page; both order pages; Undo;
  route error page (API stopped and restarted); 404; payment hand-off and return.
- Heisenberg Ice: overlay applied in each worktree, the same pages captured, tree restored.
- fluxkitcore.com: guest pages only, read-only (category, product, 404).
- The orchestrator re-opened each new finding below at its cited line.

## Result

- **Original findings: none open, none regressed.**
  - ui-quality: 20 findings, 18 closed, 2 partly; 10 nits, 9 closed, 1 partly.
  - improve-ui and colour: 33 items, 23 closed, 3 partly, 7 deferred by the consolidated plan (OQ-a, C5 glyph, C7 "OK",
    CQ4 to CQ7).
- **New: 11 findings**, none blocks the purchase: 4 friction, 7 polish; 10 template, 1 overlay only.

## Findings originally partly closed

| Item | Left over | Where |
|---|---|---|
| UQ 10 look-alike cards | Closed. Phone grid titles allow four lines in both designs. | `cards/grid-card.tsx:107`; owner question 1 |
| UQ 19 password managers | The reset-password page has no `username` field (it does not know the email) | `account-reset-password.tsx:84,98`; owner question 3 |
| UQ nit, email autocapitalise | Closed. Checkout disables auto-capitalisation and spell checking for email. | `checkout-page.tsx:414-417` |
| OQ-c deadlines | Closed. The order deadline is the only time shown. | `payment-section.tsx:134-138`; owner question 6 |
| OQ-e card badges | Closed. Both cards use the compact badge. Two lines at 375 px are accepted. | `cards/grid-card.tsx:75`; owner question 8 |
| C1 faded CTAs | Closed. Focusable blocked submits are dashed and explain the next step. | `checkout-page.tsx:494,497`; owner question 5 |

The old order spinner was reachable after sign-out. Account orders now show the loading view while the account gate resolves. Guest orders show the missing-order view with exit links.

## New findings

Impact: **F** friction, **P** polish. Scope: **T** template, **O** Heisenberg Ice overlay only.

| Id | Impact | Scope | Finding | Where | Resolution |
|---|---|---|---|---|---|
| R1 | F | T (and O) | Opening or reloading the cart with a problem line moves focus to the blocked-checkout reason and scrolls down (404 px at 375, 663 px at 768); at 1440 the first Tab skips the header and lines. `focusCheckoutReason` treats the not-yet-loaded cart (`null`) as "the link was there". Arriving from the drawer is correct. Present since PR 215; found by both auditors. | `cart-page.tsx:684-693`, `lib/cart-model.ts:219-225` | Implemented. Only changes to a loaded cart move focus. |
| R2 | F | T | On phones, after a price change the alert says "Перевірте позначені товари нижче", but the marked lines are inside the collapsed "Ваше замовлення" summary above the alert | `checkout-summary.tsx:182` opens only for stock refusals; copy `:222` | Implemented. A price or total change opens the summary. |
| R3 | F | T | A price change also shows the red "Виправте, будь ласка, помилки" form summary with no field errors: one cause shown three times (summary, warning alert, bar), against plan A4's one alert per cause | `checkout-page.tsx:396`, `form-parts.tsx:35`, `messages/uk/errors.json:17` | Implemented. The confirmation receives focus and replaces the form summary. |
| R4 | F | T | The phone sticky buy bar disables both steppers at the order limit without a reason while the quantity can still be added (`purchasable`), so its note shows the chosen option; the limit text is only in the inline form, off screen | `product-purchase.tsx:181-190` | Implemented. The bar explains stock and order bounds. |
| R5 | P | T | The sticky checkout and cart bars' 6 px ink shadow paints a black stripe under the bar when it rests at the end of the form (since 2026-12-04) | `checkout-page.tsx:487`, `cart-page.tsx:572`, `packages/theme` `tokens.css:97` | Implemented. Both bars retain only the top border. |
| R6 | P | T | The bar's add-failure note is cut after two lines ("…Перевірте з'єднання та…"), from the fix of UQ 7 | `sticky-buy-bar.tsx:101` | Implemented. Failures have three lines. |
| R7 | P | T | Undo puts the restored line at the end of the cart instead of its old place | `lib/cart-handlers.ts:66` → `cart-store.ts:502` | Accepted. Undo can restore the line at the end. |
| R8 | P | T | The `uk` hand-off text says press «Сплатити», but the button is «Оплатити зараз» (`en` is right) | `messages/uk/payment.json:70` vs `:19` | Implemented. The instruction names «Оплатити зараз». |
| R9 | P | T | The drawn checkbox shows selection with a primary fill, against lane B2's "selection is ink, action is primary": red ticks above the red "Застосувати фільтри" in the filter sheet. Selected radio option cards also use primary. | `packages/ui/src/checkbox.tsx:34,48`; option cards | Implemented. Checkboxes and selected option cards use ink. |
| R10 | P | T | After an add that uses the last room, "✓ Додано" shows in the unavailable look (dashed, muted) for 2.5 s | `product-purchase-form.tsx:171`; sticky bar `product-purchase.tsx:390` (source only) | Implemented. The successful add keeps its done style. |
| R11 | P | O | Lane D's phone-card changes did not reach the Heisenberg Ice card: titles cut at 2 lines and the full-size badge wraps to 2 lines (48 px) over the photo at 375 | `clients/heisenberg-ice/files/apps/storefront/src/components/cards/fresh-grid-card.tsx:45,62` | Implemented. The overlay uses the template phone title and badge sizes. |

Checked and passing on the new surfaces: the order-limit hint and "Доступно лише N шт." (contrast 6.08 to 9.44, described by
`aria-describedby`, polite live region); the unavailable button (5.51 to 8.19) and blocking badges in oxblood (7.82 to 8.87);
primary hover (5.57 to 10.47); drawn radios and option cards with a card focus ring; focus to the next line title after a
removal; Tab order of header, product page, checkout and footer; no Tab stop under a sticky bar at 375; no horizontal overflow
at 375, 768 or 1440 in either tree.

## Owner questions

1. **Look-alike cards (UQ 10).** Show the distinguishing option or attribute value under the card title? **Answer:** Allow four title lines on narrow grid cards. The listing summary already includes the split value in the title.
2. **Selection colour on controls (R9).** Make checked checkboxes and selected radio option cards ink, like chips, pagination and steps? **Answer:** Yes. Both use foreground.
3. **Reset-password username (UQ 19).** Add the email to the reset-token answer (an API change) or accept the gap?
4. **Undo position (R7).** Must a restored line return to its old place? **Answer:** No. The restored line may appear at the end.
5. **Checkout "not yet" submit (C1 rest).** While contact or delivery is open: the unavailable look with a reason, hide it until payment, or keep it faded? **Answer:** Show the dashed unavailable button with a short instruction to complete the steps above.
6. **Two times on the order page (OQ-c rest).** Keep both, or show the payment-link expiry only when it is meaningfully earlier than the order deadline? **Answer:** Show only the order deadline. The small gap before link expiry gives the shopper no additional action.
7. **Limit said twice on the product page.** At the limit it shows "Не більше 4 шт. в одному замовленні." and the note that the cart already holds 4 (older than these PRs). Hide the first once the note shows? **Answer:** Yes. The cart note includes the maximum when the line reaches or exceeds it.
8. **Card badge at 375 (OQ-e rest, R11).** Accept two lines at 375 or force one line; and approve the overlay card change for Heisenberg Ice? **Answer:** Two lines at 375 px are accepted. The owner approves the overlay change.

## Not verified

- iOS Safari, WebKit, a real on-screen keyboard, safe-area insets, screen readers, forced colours, zoom, offline behaviour.
- A production build: everything ran under `next dev`.
- From source only: the sticky buy bar's "added" and sold-out states, the search-pending skeleton, the gallery thumbnail ring
  (demo products have one image), the cart price-changed state, the server's checkout refusal (the client now blocks first),
  the order page's provider radios (one provider loaded), the "server limit wins" part of UQ 14.
- Heisenberg Ice with its own catalog: the overlay was captured over the coffee demo data.
- A payment hand-off with a form-post provider (the fake provider has none).
