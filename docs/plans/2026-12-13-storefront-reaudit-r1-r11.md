# storefront-reaudit-r1-r11 — plan

Goal: Fix re-audit findings R1–R11 (`docs/plans/2026-12-10-storefront-reaudit.md`, "New findings"). R7 is closed as "accepted" (Q4 = no), not changed in code. No new theme tokens, no API or schema change, no new dependency, no new i18n key. Checkout changes are UI only: the request body, totals and stores keep their behaviour.

Mode / size: pet · M

Re-located against 7b737306. PR 489 removed none of the findings. Every cited line was checked again (paths under `apps/storefront/src` unless shown):
- R1 `components/cart-page.tsx:684-693`, `lib/cart-model.ts:219-225`: unchanged.
- R2 `components/checkout-summary.tsx:182` (`summaryShown`), copy at `:222`: unchanged.
- R3 `components/checkout-page.tsx:396` and `components/form-parts.tsx:29-45` (`FormErrorSummary`): unchanged. The failure comes from `lib/checkout-attempt.ts:363-364`; the store sets `needsConfirmation` at `lib/checkout-store.ts:262-269`.
- R4 `components/product-purchase.tsx:187-197` (`barNote`): moved from 181-190, still present. PR 489's `hasVariantChoice` only changes when the bar shows, not what it says.
- R5 `components/checkout-page.tsx:489` (was 487), `components/cart-page.tsx:572`. The template shadow is at `packages/theme/src/tokens.css:98` (was 97). The overlay's soft shadow (`clients/heisenberg-ice/files/packages/theme/src/brand-overrides.css:77`) also paints downward, so the fix covers both.
- R6 `components/sticky-buy-bar.tsx:137` (was 101; `line-clamp-2`). The muted note at `:139` is `truncate`.
- R7 `lib/cart-handlers.ts:66` → `lib/cart-store.ts:502`: unchanged. The API orders lines by `cart_item.created_at` (`apps/api/src/cart/cart.repository.ts:194`).
- R8 `messages/uk/payment.json:70` against `:19`: unchanged. `en` (`:68`) is correct.
- R9 `packages/ui/src/checkbox.tsx:34,48`. The option cards are `components/styles.ts:16` (`optionCardFrame`, `has-checked:border-primary`) and `:25` (`optionRadio`, `checked:border-primary`).
- R10 `components/product-purchase-form.tsx:171`, bar at `components/product-purchase.tsx:400` (was 390).
- R11 `clients/heisenberg-ice/files/apps/storefront/src/components/cards/fresh-grid-card.tsx:45,62`: unchanged.

Precedents:
- Pure "should focus move" rules with tables in `lib/cart-model.spec.ts:267-279`: `focusCheckoutReason`, `focusCartHeading` (`cart-model.ts:234`).
- One alert per cause:
  - `refusalShown` hides `StockWarningsView` (`checkout-page.tsx:316-319,348`).
  - The bar's "Review" button focuses `CONFIRM_ALERT_ID` (`checkout-page.tsx:1018-1024`).
  - The summary already opens for a refusal (`checkout-summary.tsx:182`), and the page resets the shopper's choice on a new refusal (`checkout-page.tsx:603-605`).
- Bar notes use existing keys: `product.bar.atLimit`, `product.quantity.*` (`product-purchase.tsx:188-197`). The hint model is `quantityNote` (`lib/add-to-cart.ts:86-106`).
- "Selection is ink" (lane B2): `packages/ui/src/option-picker.tsx:61` (`peer-checked:border-foreground peer-checked:bg-foreground`), `pagination.tsx:43`, `step-indicator.tsx:53`.
- An inner frame on a selected item without layout shift: `product-purchase-gallery.tsx:51`.
- Lane D phone card classes: `components/cards/grid-card.tsx:75,107`.
- `form.setFailure` is a raw `useState` setter, so an updater works (`components/use-form.ts:27,100`).
- Client manifest: `client.json` hashes only the template files it replaces or removes (`scripts/client-apply.mjs:327-341`). `fresh-grid-card.tsx` is a new-only path (`NEW_PATHS`, `client-apply.mjs:48`). Editing it needs no `client.json` change. None of the other template files this plan touches is in `replaces` or `removes`, so there is no drift.

Options:
- R1:
  - (a) A sentinel for "cart not read yet": the first loaded cart never moves focus. Matches the audit; pure and testable. Leaves one rare edge: a cart that was unblocked before navigation and that the page's own mount refresh then blocks.
  - (b) A `focusin` listener that remembers whether the checkout link itself had the focus. Exact semantics, but more code and depends on document events.
- R3:
  - (a) Hide the form summary while a cart change waits for confirmation, move focus to the confirm alert, and clear the stale failure once the shopper confirms.
  - (b) Hide it only while the alert is in the DOM. The alert disappears while delivery is re-read (`shippingLoading`), so the summary flickers and focus is lost.
  - (c) Keep the summary and drop the bar text. This goes against A4, where the bar is the guide.
- R4:
  - (a) Existing short keys (`product.quantity.orderLimit`, `stockOnly`, `stockOnlyInCart`), with the muted note at `line-clamp-2` instead of `truncate`.
  - (b) A new short bar key. That is a new i18n key and nothing gains from it.
- R5: one viable option, drop the shadow. An upward shadow token is a public-contract change, and an arbitrary shadow breaks the design guard.
- R6:
  - (a) `line-clamp-3`.
  - (b) No clamp: an unbounded bar over the page.
  - (c) A short bar message with a new key: loses the reason.
- R7:
  - (a) Accept the end position.
  - (b) Reorder on the client for display only: lost on reload, and differs from checkout, whose refusals are keyed by index (`sameLines`).
  - (c) Keep the position on the server: an API or schema change.
- R9 (option cards): one viable option, an inset ink ring. A full ink fill would invert multi-line content (muted text on ink fails contrast), and `bg-muted` is an unmeasured contrast pair.
- R8, R10, R11: one viable option each.

Decision:
- R1 (a). R3 (a). R4 (a). R5 drop the shadow. R6 (a). R7 (a). R9 ink. R11 copy lane D.
- **Q2 (R9): yes, both checked checkboxes and selected radio option cards turn ink.** Why: one rule already holds for chips, pagination and steps. A primary tick next to the primary "Застосувати фільтри" button competes with the action, and a rebrand then gives primary to actions only. Cards show the choice by a thicker frame plus the dot, not by colour alone, which is better for WCAG 1.4.1 than today's ink-to-primary colour swap.
- **Q4 (R7): no, a restored line may come back at the end.** Why: the API orders lines by `created_at` (`cart.repository.ts:194`), so the old place needs an API or schema change that this plan may not make. Undo already moves focus to the restored line (`cart-undo-notices.tsx:145-146`), so the shopper does not lose it.
- **Q8 (R11): accept two lines at 375 px, and approve the overlay change.** Why: forcing one line would cut "Немає в наявності" or let it cover the photo. 390 px and wider already fit on one line. The overlay only copies the lane D fix the template already ships, so Heisenberg matches the template (one line at 390, two at 375). The client's sign-off is assumed under the owner's answer. Record that in HANDOFF, and keep R11 in its own commit so it can be dropped alone.

Steps (three work packages on disjoint files, which can run in parallel; then the orchestrator's docs and visual step):

**WP-A: cart and checkout** (`cart-page.tsx`, `cart-model.ts`, `checkout-page.tsx`, `checkout-summary.tsx`, `checkout-store.ts` and their specs and e2e)
1. R1 `lib/cart-model.ts:214-225`.
   - Widen `before` to `ReturnType<typeof checkoutBlock> | "unread"`. `"unread"` returns false. Update the doc comment.
   - In `components/cart-page.tsx:684-693`:
     - Compute `shownBlock = state.cart === null ? "unread" : block`.
     - Initialise the `previousBlock` ref with `shownBlock` and store `shownBlock` in the effect, which depends on `[shownBlock]`.
   - The m5 path (link focused → save → flagged) keeps working.
2. R2 `components/checkout-summary.tsx:182`.
   - `summaryShown = props.summaryOpen ?? (refusals.length > 0 || hasPriceChange(cart) || block === "confirmTotal")`.
   - In `checkout-page.tsx:603-605`, also reset `summaryOpen` to `undefined` when `checkoutState.needsConfirmation` or `hasPriceChange(cart)` turns true. Same rule as a refusal: a fresh cause reopens; a later toggle by the shopper wins.
   - The copy at `:222` stays: with the summary open, the marked lines sit below the alert.
3. R3, the helper: `lib/checkout-store.ts`, next to `checkoutBlock`, add pure `cartChangeAwaitsConfirmation(failure, state, cart)`. It is `failure?.messageKey === "errors.cart_changed" && cart !== null && (state.needsConfirmation || hasPriceChange(cart))`.
   - A `cart_changed` without a cart in the 409 (fallback path, no alert) keeps its summary.
4. R3, the page: `components/checkout-page.tsx`.
   - At `:396`, render `FormErrorSummary` with `failure={hide ? null : failure}`.
   - In `CheckoutPage`, the container (`CheckoutPageView` has early returns, so no hook can go there), add an effect. It runs on failure, checkout, cart or shipping state changes. While the helper is true, it focuses `CONFIRM_ALERT_ID` once per failure object, once that alert exists: `scrollIntoView({block:"center"})` then `focus({preventScroll:true})`, as in `BarReason`.
   - `onAcknowledge` (after `checkout.acknowledge()` resolves) and `onConfirmTotal` (`:921-922`) call `form.setFailure(c => c?.messageKey === "errors.cart_changed" ? null : c)`, so the stale red summary never reappears.
   - Keep `errors.json:17` as it is.
5. R5: remove `max-md:shadow-overlay` at `cart-page.tsx:572` and `max-lg:shadow-overlay` at `checkout-page.tsx:489`. The top border stays.

**WP-B: product page and buy bar** (`lib/add-to-cart.ts`, `product-purchase.tsx`, `product-purchase-form.tsx`, `sticky-buy-bar.tsx` and their specs and e2e)
6. R4 `lib/add-to-cart.ts`: add pure `stepperBoundNote({ quantity, room, orderLimit, inCart, stock, stockBound })`. It returns `{ messageKey, values } | null`:
   - `null` when `quantity < room`.
   - `stockBound` set: `product.quantity.stockOnly` / `stockOnlyInCart`.
   - A short cart line with a count: `stockOnlyInCart {count: available, inCart}`.
   - `orderLimit` set: `product.quantity.orderLimit {count: orderLimit}`.
   - Otherwise `null` (the 999 line limit keeps the chosen values).
   - In `product-purchase.tsx:188-197`, the purchasable branch uses that note, else `chosen`.
7. R4 and R6 `components/sticky-buy-bar.tsx:136-140`: the danger note becomes `line-clamp-3`, the muted note becomes `line-clamp-2` (was `truncate`). Update the `note` prop doc (`:88`).
8. R10: set `unavailable={!purchasable && status.state !== "added"}` in both places:
   - `product-purchase-form.tsx:171`; keep `aria-disabled` as it is.
   - `product-purchase.tsx:400`.

**WP-C: shared UI, copy and overlay** (`packages/ui/src/checkbox.tsx`, `components/styles.ts`, `messages/uk/payment.json`, the client card and their specs)
9. R8 `messages/uk/payment.json:70`: «Сплатити» → «Оплатити зараз». `en` is unchanged.
10. R9:
    - `packages/ui/src/checkbox.tsx`: `:34` becomes `checked:border-foreground checked:bg-foreground`; the tick at `:48` becomes `stroke-background`; update the comment at `:33`.
    - `components/styles.ts`:
      - `:16`: `has-checked:border-primary` → `has-checked:ring-2 has-checked:ring-inset has-checked:ring-foreground` (`ring-foreground` is a token class).
      - `:25`: `checked:border-primary` → `checked:border-foreground`.
      - Update the comments at `:9-14` and `:20-23`.
    - The admin also uses `Checkbox` (12 files) and turns ink too. Say so in CHANGELOG.
11. R11 (own commit) `clients/heisenberg-ice/files/.../fresh-grid-card.tsx`:
    - `:45`: `line-clamp-2` → `line-clamp-3 sm:line-clamp-2`.
    - `:62`: add `max-sm:px-1.5 max-sm:text-xs` (keep `max-w-full`).
    - No `client.json` change: new-only path, base hashes untouched. Run `pnpm client:apply --check --all` to prove it.

**Orchestrator: docs and visual**
12. Docs:
    - `CHANGELOG.md`: one line per user-visible change (R1–R6, R8–R11). No schema line.
    - `docs/HANDOFF.md`: replace line 171 and update "Last updated".
    - `docs/plans/2026-12-10-storefront-reaudit.md`: status of R1–R11; Q2, Q4 and Q8 answered.
    - Descriptions in `docs/files/storefront.md` and `apps/storefront/README.md` only where they now read wrong (grep `focusCheckoutReason`, `optionCard`, `sticky-buy-bar`).
    - `clients/heisenberg-ice/README.md` only if it describes the card.

Out of scope: Q1, Q3, Q5, Q6 and Q7 and their items (UQ 10 titles, the reset-password username, the C1 faded submit, the order-page times, the double limit text); the dead spinner branch in `guest-order-page.tsx:77-82`; the gallery thumbnail's primary selection border (`product-purchase-gallery.tsx:51`); the fixed buy bar's own shadow (it paints off screen); keeping the restored line's position (R7); splitting `checkout-page.tsx`.

Test plan:
- Unit (vitest):
  - `lib/cart-model.spec.ts`: `focusCheckoutReason` gains `"unread"` → false; the existing table stays.
  - `lib/checkout-store.spec.ts`: a `cartChangeAwaitsConfirmation` table: other key, no confirmation, needsConfirmation, price flag, null cart.
  - `components/checkout.spec.tsx` (near `:658`):
    - A price-changed cart with `summaryOpen` undefined renders `aria-expanded="true"` and no `max-lg:hidden`; `summaryOpen: false` still wins.
    - With a `cart_changed` failure plus `needsConfirmation`, there is no `§account.form.errorTitle`.
    - Without confirmation, the summary shows.
  - `components/cart-page.spec.tsx` / `checkout.spec.tsx`: the bar class strings contain no `shadow-overlay`.
  - `lib/add-to-cart.spec.ts`: a `stepperBoundNote` table: below bound, order limit, stock bound with and without cart, short line, no limit.
  - `components/sticky-buy-bar.spec.tsx:81-84`: `line-clamp-3` danger, `line-clamp-2` muted.
  - `order-limit.spec.tsx` (or wherever `ProductPurchaseForm` renders): `added` + not purchasable → no unavailable classes.
  - `packages/ui/src/form.spec.tsx:97`: `checked:bg-foreground`, tick `stroke-background`.
  - `payment.spec.tsx:297` and `payment-method-choice.spec.tsx:132`: `has-checked:ring-foreground`.
  - `payment-handoff-page.spec.tsx`: regression test that uk `payment.handoff.noEntry` contains «`payment.pay`».
  - `clients/heisenberg-ice/files/.../fresh-design.spec.tsx:155-206`: assert the title and badge classes (runs in the Client build job).
- E2E (Playwright, `apps/storefront/e2e/tests`):
  - `cart-line-states.e2e.ts:62` (over-limit cart, `page.goto`), at 375×812 and 1440: after hydration, `#cart-checkout-reason` is not focused and `scrollY === 0`; the first Tab lands in the header.
  - `cart-changes.e2e.ts:22-50` (409 `cart_changed`): "Please fix the following" is not visible, `#checkout-confirm-alert` is focused, and it is still absent after OK.
  - `checkout-bar.e2e.ts:33` (375 px): the summary toggle has `aria-expanded="true"` and "Was … now …" is visible.
  - `product-purchase-states.e2e.ts:94` (phone, demo-chisel): add 2 of the limit 3, then the bar note reads "At most 3 per order." with both steppers disabled. The existing refusal test keeps `.text-danger`. The WCAG 2.4.11 test (`:132`) must stay green.
  - Run the full `pnpm test:e2e` because of R9: the e2e files touching `checkbox`/`radio` (`ui-polish`, `design-a`, `design-b`, `catalog-facets`, `payment-choice`, `saved-addresses`).
- Live checks (`next dev`, coffee demo, uk and en, light and dark):
  - 375: reload a problem cart (no jump); a price change at checkout (summary open, one red alert gone, confirm focused); the bar at the order limit; the bar's network failure on 3 lines; the bottom of the cart and checkout bars (no stripe); filter-sheet ticks ink; option cards; the uk hand-off text; Heisenberg cards with the overlay applied, then the tree restored.
  - 768: cart bar; checkout bar (sticky below `lg`).
  - 1440: first Tab on the cart; checkout radios and the save-address checkbox.
- Visual expectation:
  - Computed styles are recorded at 1280, where the bar shadows (`max-md`/`max-lg`) do not apply. Expected result: identical.
  - Possible difference: `checkout`/`form.radio` border colours, if a checked option radio is the first visible radio (R9). Declare it only if the report lists it: `--strict` fails on an exception that matched nothing.
  - Screenshot differences (cart and checkout at 390 for R5) are already covered by the `"page": "*"` `page.body` screenshot masks in `.visual/exceptions.json:98-118`.
  - Run `bash scripts/visual-compare.sh origin/main` and paste `summary.txt`.
- Proving nothing else broke:
  - `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm check:boundaries`, `pnpm test` (theme design guard and contrast scan included), `pnpm test:e2e`.
  - `pnpm client:apply --check --all`.
  - The CI Client build (heisenberg-ice) job and `visual`.

Risks / open questions:
- R1 (a) leaves the stale-then-blocked case after navigation (focus may still jump once). Option (b) is the fallback if QA sees it.
- R3:
  - While delivery is re-read after a cart change without price flags, nothing is focused for a moment, until the confirm alert renders.
  - `setFailure(null)` must not upset `useCheckoutSections` (it reads `failure`/`dismissedFailure`); covered by `checkout-sections.e2e.ts`.
- R6: a 3-line danger note makes the bar about 1.25rem taller than `scroll-padding-bottom: 9rem` (`globals.css:338`) for as long as the failure shows. Accepted: the bar is a pointer-only shortcut, and the idle state is unchanged.
- R9 changes the admin's checkboxes (shared `@fluxkit/ui`). The admin is not in the `visual` job; admin e2e must stay green.
- R11 rests on the owner's answer to Q8 for the client. If the client must be asked first, drop R11's commit; nothing else depends on it.
- R4: "At most N per order." does not say how many are already in the cart. The inline form still says it; a precise text would need a new key (rejected).
- Plan-file gate (AGENTS 7): R3 touches the checkout UI. Save this plan as `docs/plans/2026-12-13-storefront-reaudit-r1-r11.md` and have it approved before WP-A starts.

No files were edited.
---
## Council amendments (2026-12-13, binding; they override the steps above where they differ)

Council: architect (opus) approve-with-changes; scope & simplicity (sonnet) approve-with-changes. Both prefer R1 (a), R3 (a), R4 (a), R6 (a), R7 (a). Q2 yes, Q4 no, Q8 accept two lines at 375 + overlay change.

1. R2: `summaryShown = props.summaryOpen ?? (refusals.length > 0 || hasPriceChange(cart))`. Drop `block === "confirmTotal"` unless a test shows a total-only change without the price flag. Extend the EXISTING reset effect at `checkout-page.tsx:603-605` so it also resets `summaryOpen` when `needsConfirmation` or `hasPriceChange(cart)` turns true; no second effect.
2. R3: put the logic in a small hook `apps/storefront/src/components/use-confirm-alert-focus.ts` (precedent `use-checkout-sections.ts`; `checkout-page.tsx` is already >1000 lines). The hook takes failure, needsConfirmation, cart, setFailure and returns `hideFormSummary: boolean` (= `failure?.messageKey === "errors.cart_changed" && cart !== null && (needsConfirmation || hasPriceChange(cart))`). When that becomes true it focuses `#CONFIRM_ALERT_ID` once (as soon as the element exists; `scrollIntoView({block:"center"})` then `focus({preventScroll:true})`, same as the Review button at `:1018-1024`). When it goes from true to false it clears a stale `cart_changed` failure with `setFailure(c => c?.messageKey === "errors.cart_changed" ? null : c)` — this replaces the handler edits in `onAcknowledge`/`onConfirmTotal`. No exported helper in `checkout-store.ts`; no separate helper unit table. One `checkout.spec.tsx` case (no `errorTitle` with `cart_changed` + needsConfirmation; shown without) + the e2e in `cart-changes.e2e.ts` (summary hidden, alert focused, still hidden after OK).
3. R4: no new `stepperBoundNote` model. Small pure function (in `product-purchase.tsx` or `lib/add-to-cart.ts`) built from the existing `hint` (`quantityNote`): `hint?.kind === "stockOnly"` → `stockOnly` / `stockOnlyInCart` (same choice as `product-purchase-form.tsx:244-246`); else `shownQuantity >= room && orderLimit !== null` → `product.quantity.orderLimit {count}`; else `chosen`. The "short cart line" branch is unreachable (`addRoom` gives such a line room 0) — leave it out. Small table test.
4. R5: no unit asserts for the removed shadow class; R5 is not captured by the visual harness (cart/checkout only at 1280) — check live at 375/768.
5. R6/R4: the muted note becomes `line-clamp-2`, which lets the idle chosen-values note wrap to 2 lines; the "idle state unchanged" risk text is wrong. QA measures the bar at 375 with the longest demo option summary against `scroll-padding-bottom: 9rem`.
6. R8: no new spec for the copy fix.
7. R9 contract docs (non-breaking, no token renamed): update `docs/contracts/theme-tokens.md` (~:311 drop "selected delivery card" from primary users; ~:321-322 checkbox uses `foreground`/`background`) and `docs/files/ui.md:13`. CHANGELOG: "Checkbox and option-card selection now use `foreground` (was `primary`) in storefront and admin; admin native radios/checkbox (`accent-primary`) unchanged". HANDOFF: follow-up line "admin native `accent-primary` radios/checkbox → `accent-foreground`" (out of scope).
8. Visual: drop the "already covered by exceptions.json:98-118" sentence (only entries this tree adds count, `apps/storefront/e2e/README.md:146`). If R9 shows a difference, add a NEW entry with this PR's reason (replace an older entry with the same page/theme/selector/property instead of duplicating).
9. R11 (orchestrator decision): the owner's explicit "Да, чини R1–R11" (2026-12-13) covers R11; the Heisenberg Ice overlay is the owner's client and already public (ADR 0065). The change only ports the template's lane D phone fix. Keep it in its own commit so it can be reverted alone.
10. Plan file: copy this plan (with amendments) to `docs/plans/2026-12-13-storefront-reaudit-r1-r11.md` (AGENTS §7 gate; approved by the council in pet mode).
11. R1 e2e: the first Tab after hydration lands on the "Skip to main content" link (`site-shell.tsx:64`), which comes before the header; assert that (plus: the blocked-checkout reason is not focused, `scrollY` stays 0) at 375 and 1440.
