# Storefront UI audit fixes (2026-12-10)

Goal: fix the 7 findings of the 2026-12-10 storefront UI audit (`/ui-audit`: design-system, interaction-quality and AI-slop lenses; admin excluded) in one PR on `fix/storefront-ui-audit-fixes`. The owner chose "all major and minor". No new tokens, no API or schema change, no new i18n keys. Checkout is touched in its UI only (items 4 and 6); request body, totals and stores are unchanged.

Mode / size: pet · M. Decisions on items 3, 4, 5 and 7 by the plan council (owner's standing delegation, 2026-11-11).

## Findings

| # | Severity | Where | Problem |
|---|----------|-------|---------|
| 1 | major (design) | `components/legal-page.tsx:120,135` | Two privacy "rights" paragraphs run the full container width; every other legal paragraph is `max-w-prose` (`components/paragraphs.tsx:9`). |
| 2 | major (design) | `components/search-results.tsx:134` | The secondary action "Перейти до каталогу" of the search-unavailable / rate-limited state uses `chipLink` (facet chip look) beside a `linkButton`; the not-found view (`status-views.tsx:56`) uses `secondaryLinkButton` for the same label. |
| 3 | minor (quality) | `components/product-purchase.tsx:381`, `lib/mobile-ux.ts` `buyBarShown` | On phones the sticky buy bar shows on load whenever the inline add button is below the fold. For a product with a real variant choice one tap adds the default variant before the shopper has seen the option picker. |
| 4 | minor (quality) | `app/globals.css:335`, `lib/failure.ts:180`, `components/form-parts.tsx` | A link in the form error summary focuses the input just under the sticky header (`scroll-padding-top: 5rem`), leaving its label half hidden. |
| 5 | minor (quality) | `components/guest-order-page.tsx:55-61` | "Order not found" offers only "Home"; the payment-return no-order view offers "My orders" first (`lib/payment-return-model.ts:38`). |
| 6 | minor (quality) | `components/checkout-page.tsx:412-417` | The checkout email field lacks `autoCapitalize="off"` and `spellCheck={false}` (login, register and forgot password have them). |
| 7 | minor (quality) | `components/phone-field.tsx:277,297` | The country select's hit box is 110×40: it fills only the inner box of a span with `border-2`, next to a 44 px input. |

Paths are under `apps/storefront/src`.

## Options and decisions

**Item 3, buy bar on load.**
- a) Show the bar only after the inline button has scrolled above the viewport, for every product. Simple products lose the first-screen shortcut.
- b) Same as (a), but only when the product has a real choice (more than one variant that is not `out_of_stock`); otherwise as today.
- c) Keep the bar; until a choice is made its button reads "Choose options" and scrolls to the option picker. New key, state and pointer handling.
- d) Show the bar after the option picker has been in view once.

Proposed: **b**.

**Item 4, label under the sticky header.**
- a) CSS `scroll-margin-top` on controls (`.fk-*` class). Fails when a hint sits between label and input (phone), and changes every Tab scroll.
- b) One helper `revealField(element)` in `lib/failure.ts`: focus with `{preventScroll: true}`, then `scrollIntoView({block: "nearest"})` on the field wrapper (the `Field` div, `element.labels[0].parentElement`), so `scroll-padding-top` keeps label, hint and input in view; no label → plain `focus()`. Used by `focusAfterFailure` and by the `FormErrorSummary` link click (calls `onNavigate`, then `preventDefault` and `revealField` when the target exists; `href` stays for no-JS). Precedent: `sign-in-modal.tsx:86-94`.
- c) Raise `scroll-padding-top` for the whole page. Every anchor lands too low.
- d) Point summary links at the label. Focus no longer reaches the input.

Proposed: **b**.

**Item 5, links on "Order not found".**
- a) Both links always: "Мої замовлення" (`account.orders.title`, `linkButton`) first, "На головну" (`secondaryLinkButton`) second, the order of payment-return.
- b) Keep Home filled and add My orders second.
- c) My orders only when signed in. The state is in the server HTML: hydration mismatch and layout shift.

Proposed: **a**.

**Item 7.** Move `border-2 border-e-0` and the border colour onto the `<select>`; the span keeps `bg-muted rounded-s-control`, no border; update the code comment. Rejected: `-inset-0.5` (ties the fix to the spacing unit).

Items 1, 2 and 6 are class or prop edits. `chipLink` stays (still used at `search-results.tsx:302,312,420`).

## Council decision (2026-12-10)

Two lenses (architecture fit, scope and simplicity), both approve-with-changes; both prefer 3b, 4b, 5a and item 7 as proposed. Binding changes:

- Item 3: no separate hook or exported `ViewPosition`. Extend `useInView` (or its callback) to also report whether the element is above the root (`boundingClientRect.top < (rootBounds?.top ?? 0)`; `rootBounds` can be `null`). `buyBarShown({ ctaInView, ctaAbove, needsChoice, footerInView })`. `hasVariantChoice` lives in `lib/variant-matcher.ts` and reuses the availability predicate of `lib/availability.ts`; `mobile-ux.ts` keeps only the visibility rule.
- Item 4: the reveal stays local to the `FormErrorSummary` link click (copy `sign-in-modal.tsx:86-94`): skip entirely when `event.defaultPrevented` (the sign-in modal's capture handler already revealed it), else call `onNavigate`, find the target; no target → return without `preventDefault`; with a target → `preventDefault`, `focus({ preventScroll: true })`, then `scrollIntoView({ block: "nearest", behavior })` on the label's parent only if it contains the control (else the control itself), `behavior` smooth or instant under reduced motion as in the modal. `focusAfterFailure` changes only if the same defect reproduces after submit.
- Tests: keep the `buyBarShown` and `hasVariantChoice` tables (with the `rootBounds` null case where testable), the `FormErrorSummary` click test (with a default-prevented case), the order not-found links test, the buy-bar e2e (multi-variant hidden at scroll 0, shown after scrolling past; `product-purchase-states` scrolls first), the checkout label-visibility e2e at 390 px, the phone select 44 px e2e. Class-string unit tests for items 1, 2, 6 are dropped.
- Docs: `CHANGELOG.md`, `docs/HANDOFF.md`, and only those file descriptions that would become wrong. Visual exceptions also for checkout and profile if the harness captures the phone field there.

## Steps

1. `components/legal-page.tsx:120,135`: `className="max-w-prose text-foreground"`.
2. `components/search-results.tsx:134`: `className={secondaryLinkButton}` (import from `./styles`).
3. Buy bar: `lib/mobile-ux.ts` adds `ViewPosition` (`"above" | "in" | "below"`), pure `viewPosition({ isIntersecting, top, rootTop })` and `hasVariantChoice(product)`; `buyBarShown({ cta, footerInView, needsChoice })` = `!footerInView && (cta === "above" || (cta === "below" && !needsChoice))`, `null` stays hidden. `components/sticky-buy-bar.tsx` adds `useViewPosition` beside `useInView`; `components/product-purchase.tsx` wires it.
4. `lib/failure.ts` `revealField`, used by `focusAfterFailure`; `components/form-parts.tsx` summary link click as above.
5. `components/guest-order-page.tsx`: add the orders link (`accountOrdersHref(locale)` or the existing helper) and restyle Home as secondary.
6. `components/checkout-page.tsx:416`: `autoCapitalize="off"` and `spellCheck={false}`.
7. `components/phone-field.tsx:277,297`: the border move.
8. Docs: `CHANGELOG.md` one line; `docs/HANDOFF.md` state bullet and "Last updated"; descriptions of `mobile-ux.ts`, `sticky-buy-bar.tsx`, `failure.ts` in `docs/files/storefront.md` and `apps/storefront/README.md` where they describe the changed behaviour.

## Out of scope

Splitting `checkout-page.tsx` (1030 lines); `chipLink` itself; payment-return's underline secondary link; treating an option chosen through the address (`?opt.*`) as a choice for the buy bar; the AI-slop soft tells (trust strip, card borders), already a follow-up in `docs/HANDOFF.md`.

## Test plan

- Unit: `legal-pages.spec.tsx` (both paragraphs `max-w-prose`); `search-results.spec.tsx` (catalog link class); `lib/mobile-ux.spec.ts` (`buyBarShown` table above/in/below/null × needsChoice × footer, `viewPosition`, `hasVariantChoice`); `lib/failure.spec.ts` (`revealField` order and fallback, `focusAfterFailure` uses it); `account.spec.tsx` (summary click: `onNavigate`, `preventDefault` only with a target, `href` kept); `orders.spec.tsx` (not-found links and classes); `checkout.spec.tsx` (email attributes); `phone-field.spec.tsx` (border on the select, not the span).
- E2E: `mobile-ux.e2e.ts` (multi-variant bar hidden at scroll 0, shown after scrolling past the button; single-variant case); `product-purchase-states.e2e.ts` (scroll past the button first, assert the bar is visible); `checkout-sections.e2e.ts` at 390 px (after an error link the label's top is at or below the header's bottom edge and the input is focused; also the phone field with its hint); `ux-repairs-3.e2e.ts` (order not found: "My orders" and "Back to home"); `phone-field.e2e.ts` (select box equals the 44 px wrapper at 390 and 1280). Manual suite: `e2e-prod/tests/public-product.prod.ts` scrolls past the button before asserting the bar.
- Checks: `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm test` (includes the theme design guard), `pnpm test:e2e`. Visual comparison: product at 390 and legal-privacy differ as intended; declare them in `.visual/exceptions.json`.
- Live at 390 and 1440 px: milk-pitcher bar; privacy text width; search unavailable state; checkout error links (email, first name, phone); order not-found page; phone select box measured.

## Risks

- iOS may scroll again when the keyboard opens after `focus`; only Chromium emulation runs here.
- With the default jump prevented, the address no longer gets `#field`; nothing reads it (grep).
- Multi-variant products lose the bar until the shopper scrolls past the inline button.

## Plan drift (2026-12-10, orchestrator)

- Item 3: on the short demo product pages, scrolling the add button above a 390×844 screen already brings the footer into view, and the bar stays hidden over the footer by design (`buyBarShown`). So a multi-variant product on a short page rarely shows the bar at all. Kept option b: the defect (one tap adds a default variant the shopper never saw) is gone, and on a short page the inline button is close anyway. The e2e of the multi-variant bar uses a short phone viewport and asserts the footer is out of view, so a failure names its cause.
- Item 3: a jump from below the screen to above it (one wheel, End, anchor, scroll restoration) does not fire an observer whose `isIntersecting` stays false, so `useViewState` adds a second observer with a root extended far downward (`rootMargin`); outside both roots means above the screen. `useViewState` is exported beside `useInView` (a thin wrapper), a small deviation from "extend `useInView`" accepted by the review.
- Item 4: `focusAfterFailure` after a failed submit leaves the label in view at 390 px (separate e2e passes), so it stays unchanged. Modified and non-primary clicks on a summary link keep the browser's default, as in `sign-in-modal.tsx`.
