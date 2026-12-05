# Storefront UI audit (improve-ui + ui-quality)

Status: AUDIT, waiting for the owner to choose what to fix. Nothing here is implemented. No product code was changed.
Written against: `main` at `842291fa` (after PR 420). Date: 2026-12-03.

The owner asked for the `improve-ui` and `ui-quality` skills over the whole customer frontend: `apps/storefront` plus the
`packages/ui` components it renders. This file holds the consolidated findings, ranked by user impact, and seven PR-sized
implementation plans. Each plan is self-contained for the agent that will build it.

## How the audit was done

- **Source.** Every route and layout under `apps/storefront/src/app/[locale]`, traced into `apps/storefront/src/components`,
  `packages/ui/src` and `packages/theme/src`. Three read-only reviewers proposed candidates (design-system drift, ui-quality
  rules, copy and overlay contradictions). Every finding below was then re-opened at its cited line and kept only if it
  survived the `improve-ui` proof gate: a contract, a runtime path and one correction.
- **Rendered, template.** Local build of `842291fa` on a fresh `pnpm seed` database, with the demo shipping methods
  activated, fake shipping and payment providers, and search on. Playwright Chromium at 375 px (touch) and 1440 px, in
  light and dark (`fluxkit_theme` cookie plus `prefers-color-scheme`). There were 98 full-page shots plus interactive
  states: account menu, sign-in modal with errors, register modal, the drawer after add to cart, the sticky bars, the
  checkout, and a slow navigation.
- **Rendered, Heisenberg Ice.** The overlay was applied with `FLUXKIT_CLIENT=heisenberg-ice` in a disposable detached
  worktree (not this branch), built, and seeded with the client dataset. It was captured with the same scripts.
- **fluxkitcore.com.** Guest pages were read only, with the same viewports and themes, 58 shots. No sign-in, no cart,
  no order.
- **Measurements.** Every visible interactive element under 44 px was recorded. Horizontal overflow was checked on every
  page: there is none on any page, in the template or the overlay.
- **Evidence screenshots.** They are in the session scratchpad. The key ones are copied to the shared notes folder
  `side-session-notes/<orchestrator>/storefront-ui-audit-shots/`, named as cited below (`T` = template, `H` = Heisenberg
  Ice local, `P` = fluxkitcore.com).
- **Not verified.** The rules below were not checked on real hardware or real networks.
  - Safe-area insets (rule 4) need a notched device. Headless Chromium resolves `env()` to 0.
  - iOS Safari was not checked.
  - Offline behaviour was not checked beyond reading the source.
  - Hover states were proven from source, not captured.

## Design language (improve-ui)

- **Audited surface.** The `apps/storefront` customer app: home, catalog/category, search, product, cart page and drawer,
  checkout accordion, sign-in/register modals and pages, account (overview, profile, orders, order), guest order and payment
  return pages, legal pages, header, footer, mobile menu, empty/error/404. Also the `packages/ui` primitives these render,
  and the Heisenberg Ice overlay.
- **Design sources.**
  - `docs/contracts/theme-tokens.md` is binding: it is a SemVer contract, and the design guard enforces the type,
    radius and shadow scales.
  - `packages/theme/src/tokens.css` and `tailwind.css`.
  - Component doc comments in `packages/ui/src/*.tsx` and `apps/storefront/src/components/styles.ts`.
  - `docs/plans/2026-11-11-ui-council-decisions.md`, which is cited by the code it governs.
- **Documented decisions used here.**
  - Shadow roles: `shadow-card` is card elevation; `shadow-overlay` is "surfaces over the page: menus, toasts, bars"
    (`theme-tokens.md:34`).
  - The 44 px control convention: `min-h-11` in `controlBase`, `IconButton`/`CloseButton` `size-11`, and the council's
    44 px footer hit areas.
  - `linkButton` is "the link twin of `Button`" (`apps/storefront/src/components/styles.ts:3`).
  - `lg` is "the 48 px call to action" (`packages/ui/src/button.tsx:6`).
  - `subsectionTitle` is the EmptyState heading (`theme-tokens.md`, "Text roles").
  - Cards (and their skeletons) use `rounded-card` with `border-2 border-foreground` (`theme-tokens.md:14,26`).
- **Governing owners and consumers.**
  - `packages/ui` (Button, Badge, EmptyState, Drawer, Dialog, Skeleton) is consumed by the storefront and the admin.
  - `apps/storefront/src/components/styles.ts` and `app/globals.css` are the storefront's shared classes.
  - `apps/storefront/src/messages/{uk,en}` holds the copy.
  - The overlay owns `clients/heisenberg-ice/files/**`.
- **Explicit exceptions.** None documented that apply to the findings below. Two kept-on-purpose behaviours were
  checked and excluded:
  - `viewport-fit=cover` is deliberately not set (`app/[locale]/layout.tsx:64`, `globals.css:100`).
  - The awaiting-payment order shows the funnel's "Step 3 of 3" by design (`order-details.tsx:193`).

## Findings, ranked by user impact

Columns:
- **Scope**: `T` is template-wide (core), `O` is the Heisenberg Ice overlay only.
- **Skill**: `IU` is improve-ui, `UQ` is ui-quality.
- **Conf.**: confidence.
- **In flight**: marked when a checkout session (city chips, payment auto-redirect, saved addresses) is editing that
  surface now; re-check after those PRs land.

| # | Finding | Surface | Evidence | Skill | Scope | Conf. | PR |
|---|---|---|---|---|---|---|---|
| 1 | The default `Button` (`md`) is 40 px tall, while every sibling control (`linkButton`, secondary buttons, inputs, icon buttons) is 44 px. Primary submits are the shortest controls in their forms. | sign-in/register (page and modal), profile save, password change, "Оплатити зараз", error retry | `packages/ui/src/button.tsx:26` `md: "px-4 py-2"` (no `min-h-11`). Measured: the "Увійти", "Створити акаунт", "Зберегти" and "Змінити пароль" submits are 343×40, and "Оплатити зараз" is 157×40 next to a 44 px "Скасувати замовлення" (`T 375-light-account-order.png`). The same 40 px submits are on fluxkitcore.com. Six call sites already patch it by hand with `min-h-11` (`cart-page.tsx:369,605`, `checkout-page.tsx:451`, `search-box.tsx:161`, `search-filters.tsx:195`, `demo-notice-dialog.tsx:49`). | IU, UQ rule 3 | T | High | A |
| 2 | No feedback on a slow navigation to catalog, category, search, product, account, order or payment pages. The old page stays put and nothing says it is loading. Only the home page has a `loading.tsx`. | all non-home routes | `find app -name loading.tsx` finds only `(site)/(home)/loading.tsx`. Rendered: catalog → product with requests delayed 2.5 s still shows the catalog after 1.2 s, with only the focus ring on the clicked card (`T slow-nav-catalog-to-product-1200ms.png`). | UQ rule 1 | T | High | C |
| 3 | Removing a cart line is immediate and has no undo, in both the drawer and the cart page. A mis-tap on "Видалити" loses the line and its quantity. | cart drawer, cart page | `lib/cart-handlers.ts:25` `onRemove: (variantId) => { void store.remove(variantId); }`, wired at `cart-drawer-view.tsx:274` and `cart-page.tsx:372`. Restore path exists: `POST /store/cart/items {variantId, quantity}` (`docs/api/cart.md`); the line comes back last. `Toast` already supports an action (`packages/ui/src/toast.tsx:12`). | UQ rule 2 | T | High (behaviour change: owner call) | F |
| 4 | The checkout CTA in the cart and drawer is the noun "Оформлення", the same word as the funnel step label. The checkout's own button is the verb "Оформити замовлення". | cart page, cart drawer, sticky cart bar | `messages/uk/cart.json:54` `"cart.checkout": "Оформлення"`, `uk/shell.json:65` `"funnel.checkout": "Оформлення"`, `uk/checkout.json` final button "Оформити замовлення". Rendered: `T 375-light-cart.png` (step label "Крок 1 з 3: Кошик" and bar CTA "Оформлення"), `T 375-light-after-add-to-cart.png`. | IU (copy) | T | High | D |
| 5 | The same order status has two colours. The orders list shows "Очікує оплати" as a neutral ink badge; the order page shows it amber (warning). | account orders, account order, guest order | `components/account-orders.tsx:84` `<Badge>` (neutral). `components/order-details.tsx:39-47,218` `STATUS_BADGE` (awaiting_payment → warning, paid → success). Rendered: `T 375-light-account-orders.png` vs `T 375-light-account-order.png`. | IU | T | High | B |
| 6 | Primary link buttons have no hover state, while the `Button` they twin has one and so does `secondaryLinkButton`. | cart and drawer "Оформлення", hero CTA, every EmptyState action, 404/error "На головну" | `apps/storefront/src/components/styles.ts:9` `linkButton` has no `hover:`. `packages/ui/src/button.tsx:16` primary has `enabled:hover:bg-primary/90`. `styles.ts:11` `secondaryLinkButton` has `hover:bg-muted`. | IU | T | High | A |
| 7 | Footer contacts: an empty row between the phone and the email on every page, both widths. On a phone the email breaks mid-word with the client's wider font. | footer (all pages) | `contact-details.tsx:125` renders `<br />` between links; it "draws nothing" in a flex row (`:119-121`), but the columns layout makes `address` a flex column (`globals.css:184-187`), where the `<br>` becomes an empty line. Rendered: phone and email about 20 px further apart than the link rows (`T 1440-light-catalog.png`, `T 375-light-account-order.png`). Mid-word break: "shop@example.co / m" in the half-width column (`.fk-footer-grid` `grid-cols-2 … wrap-anywhere`, `globals.css:176`) on `P 375-dark-product.png` and `P 375-light-home.png`. The template's narrower Rubik fits today; a real, longer address will break in the template too. | IU | T (visible on O) | High (gap), Medium (wrap) | E |
| 8 | Popups and bottom bars use `shadow-card` where the token contract assigns `shadow-overlay`. A rebrand of `--fk-shadow-overlay` misses them, and the header menus (overlay) and the search suggestions (card) already differ on the same header. | header search suggestions and hint, checkout carrier lookup, product sticky buy bar, cart and checkout bottom bars | `theme-tokens.md:34`. `globals.css:262` `.fk-suggest-list … shadow-card`. `search-box.tsx:152`. `lookup-combobox.tsx:133`. `sticky-buy-bar.tsx:83`. `cart-page.tsx:580`. `checkout-page.tsx:444` (in flight). The menus follow the contract (`globals.css:84,312`). | IU | T | High | A |
| 9 | Heisenberg Ice promises two different delivery stories. The trust bar says "Доставка містом і самовивіз"; the product page's delivery note, the delivery page and the FAQ keep the template's "Доставка по Україні за 1–3 дні після відправлення". | home, product page, cart, delivery page, FAQ | Overlay `messages-overrides/uk.json:9` overrides `trust.delivery` only. Template `messages/uk/pages.json:15,22,46` (`shopPages.delivery.summary`, `…courier.time`, `shopPages.faq.delivery.answer`) are not overridden. Rendered on fluxkitcore.com: `P 375-dark-product.png` shows both on one screen. | IU (copy) | O | High | G |
| 10 | The header never marks the current page: desktop nav row, category picker and mobile menu. The account tabs and the sort/view/locale switchers all mark theirs. | header (all pages), mobile menu | `components/site-header.tsx:60-67,131-158,183-195`: no `aria-current` or current style; `.fk-nav-link` (`globals.css:46`) has no current state. Siblings: `account-nav.tsx:37` (`aria-current="page"`, `border-primary`), `sort-menu.tsx:114`, `view-toggle.tsx:29`, `locale-switcher.tsx:94`. | IU | T | Medium | E |
| 11 | The cart drawer and the cart page show the same cart differently. | drawer vs cart page | Drawer empty state is hand-built: `itemTitle` heading, unmuted text, `gap-4` (`cart-drawer-view.tsx:178-186`), while the page uses `<EmptyState>` (`cart-page.tsx:486`). Drawer price change is plain text plus a secondary button (`cart-drawer-view.tsx:236-245`), while the page uses a warning `Badge` plus "Була …, тепер …" (`cart-page.tsx:300-322`); the same holds for unavailable and out of stock. Drawer first load shows `Loader` dots (`:173-176`), while the page shows line skeletons (`cart-page.tsx:468-478`). | IU, UQ rule 1 | T | High | B |
| 12 | The payment-method radios are bare browser radios, next to the delivery options, which are bordered option cards with `accent-primary`. | checkout Payment section, order page "pay now" | `payment-method-choice.tsx:37-46` (no class on `<input>`), `payment-section.tsx:177-185`, vs `delivery-section.tsx:91-102`. | IU | T | Medium | in flight: re-check |
| 13 | "Назад до моїх замовлень" renders as plain text; its sibling "Назад до акаунта" is underlined. | account order page | `account-orders.tsx:325` `className={`self-start ${focusRing}`}` vs `:116` `underline underline-offset-4`. Rendered: `T 375-light-account-order.png` (bottom) vs `T 375-light-account-orders.png`. | IU | T | High | B |
| 14 | Copy drift in uk/en for the same action. Details in plan D. | empty states, auth, order totals, loading labels | Catalog link: "Перейти до каталогу" (`cart.json:17`, `search.json:36`, `home.json:6`) vs "До каталогу" (`checkout.json:49`, `account.json:68`); en "Browse the catalog" vs "Go to the catalog". Registration: "Зареєструватися" (`shell.json:23`), "Створити акаунт" (`account.json:22,25`), "Створіть обліковий запис" (`home.json:14`). en `order.json:31` "Shipping" vs `checkout.json:87` "Delivery". Loading labels with and without "…" ("Зберігаємо…", "Додаємо…" at `cart.json:27,55`, `product.json:34` vs "Входимо", "Зберігаємо", "Додаємо до кошика" at `account.json:20,50`, `product.json:29`). | IU (copy) | T | Medium-high | D |
| 15 | Numbers that update or align lack `tabular-nums`, unlike the cart and checkout summaries. | payment countdown (ticks every second), order lines and totals, orders list total | `payment-section.tsx:215` (`t.plural("payment.wait", wait)`, ticked by `order-payment.tsx:29`), `order-details.tsx:312-342`, `account-orders.tsx:85`. Covered elsewhere by `PriceText`, `cart-page.tsx:533,581`, `checkout-summary.tsx:98,279`. | UQ rule 5 | T | High | B |
| 16 | The Heisenberg Ice hero's secondary CTA is hand-built (1 px `border-primary`, `bg-muted`, no hover) instead of the template's `secondaryLinkButton` (2 px ink border, hover). Its primary CTA's href is hardcoded. | Heisenberg home hero | `clients/heisenberg-ice/files/apps/storefront/src/components/client/fresh-hero.tsx:39` and `:34` `localizedHref(locale, "/c/ice")`; template `styles.ts:11`. | IU | O | High (button), Medium (href) | G |
| 17 | The error page renders two filled primary actions side by side ("Спробувати ще раз" `Button` and "На головну" `linkButton`), at different heights (40 vs 44 px). | route error view | `components/status-views.tsx:24-28`. The drawer pairs primary with `secondaryLinkButton` (`cart-drawer-view.tsx:121`). | IU | T | Medium | A |
| 18 | No `global-error.tsx`: an error in `[locale]/layout.tsx` itself falls through to Next's unbranded default page. The account orders list suspends with `fallback={null}` before its own skeleton. | errors, account orders | `find app -name global-error.tsx` finds nothing. `account-orders.tsx:240` (`<Suspense fallback={null}>`) vs its skeleton `:122-137`. | UQ rules 1, 9 | T | Medium | C |

Overlay-only, low impact. These go in PR G and are not ranked above:
- The overlay mixes `ʼ` (U+02BC) in `messages-overrides/uk.json` with the template's `’` (U+2019) on the same home page.
- `home.categoryTiles.title` is overridden to "Каталог", the same text as the header's `/catalog` link, for a block of
  categories. The header picker calls them "Категорії".
- No-op classes: `bg-muted` on the hero eyebrow `<p>` (`fresh-hero.tsx:24`), and `bg-background` on `<strong>` and
  `<path>`.
- The dead demo banners constant in the overlay `home.ts`: the banners section reads `source: "admin"`.
- Data, not code: all six home category tiles show the same generic placeholder icon, because the client seed has no
  category images (`H 375-dark-home-full.png`). Category images uploaded in the admin fix it.

### improve-ui "Improve first"

Finding 1, the 40 px default `Button`. It has the strongest evidence: a contract from the sibling primitives and six
hand patches, plus measured runtime on every auth and account form. It has the widest reach, because it is the shared
primitive behind every submit in the storefront and the admin. It is a one-class correction in one owner
(`packages/ui/src/button.tsx`) and needs no new token.

### ui-quality review lines

```
major apps/storefront/src/app/[locale]/(catalog)/ — no loading.tsx; a slow catalog→product navigation shows the old page with no feedback for >1 s → per-group loading.tsx with skeletons shaped like the page, after the existing 200 ms reveal delay
major apps/storefront/src/lib/cart-handlers.ts:25 — `void store.remove(variantId)` with no confirm or undo; restore path is POST /store/cart/items → toast with Undo (5–8 s) that re-adds variantId+quantity
major packages/ui/src/button.tsx:26 — `md: "px-4 py-2"` renders 40 px (login/register/profile/password submits, "Оплатити зараз") vs the 44 px convention; passes WCAG 2.5.8 (24 px) → `min-h-11` on md
minor apps/storefront/src/components/cart-drawer-view.tsx:173 — drawer first load shows `<Loader>` dots, page shows line skeletons → reuse the page's line skeleton
minor apps/storefront/src/components/checkout-page.tsx:221 — `<Spinner/>` + one `h-48` skeleton before a three-section accordion and a summary (in flight: re-check) → three section-header skeletons + summary skeleton
minor apps/storefront/src/components/account-orders.tsx:240 — `<Suspense fallback={null}>` blanks before the list skeleton → pass that skeleton as the fallback
minor apps/storefront/src/app/ — no global-error.tsx → add one with its own <html>/<body>, retry and home
minor apps/storefront/src/components/payment-section.tsx:215 — per-second countdown without tabular-nums → `tabular-nums`; also order-details.tsx:312-342, account-orders.tsx:85
minor apps/storefront/src/components/status-views.tsx:52 — LoadingView is a spinner + two generic bars on every route that uses it → route-shaped skeletons (plan C)
nit packages/ui/src/styles.ts:18 — display/page titles have no text-wrap: balance → `text-balance` on displayTitle and pageTitle
nit apps/storefront/src/components/store-image.tsx:74 — reserved aspect-square but no placeholder colour while loading → `bg-muted` on the image box
nit packages/ui/src/drawer.tsx:27 — drawer closes with no exit motion and has no swipe-to-dismiss on touch → optional, keep the current reduced-motion handling
```

Checked and passing, with evidence:
- **Touch targets (rule 3).** These are all 44 px hit areas:
  - `IconButton` and `CloseButton` `size-11`.
  - The quantity steppers (`cart-drawer-quantity.tsx:63,73`, `quantity-input.tsx:33`, `sticky-buy-bar.tsx:69`).
  - Remove buttons, the header icons (`globals.css:78`), pagination, filter chips, filter rows and accordion headers.
  - The password eye: a 40 px button plus a `::after` overlay to 44 px.

  The only sub-44 px items are inline text links at 24 px (brand links, "Назад до акаунта", the trust bar links). They
  pass 2.5.8 AA, and inline links are exempt.
- **Rule 4, safe area.** The insets are in place on the drawer, toasts, sticky header, menu panel and bottom bars
  (`motion.css:32-35,110`, `globals.css:90,105,317`). `viewport-fit=cover` is deliberately not set. Unverified: needs a
  notched device.
- **Rule 5, tabular numbers.** Covered by `PriceText`, `NumberRoll`, `QuantityInput` and the cart, drawer and checkout
  summaries. The gaps are listed in finding 15.
- **Rule 6, one-time codes.** Not applicable: no OTP field. Email verification and password reset use link tokens.
- **Rule 7, double submit.** Login, register, profile and password use the `use-form.ts` submitting ref plus
  `disabled={pending}`. Checkout carries an `Idempotency-Key` per request hash in `sessionStorage`
  (`checkout-attempt.ts:18,145`). Payment retry follows the same model (`payment-attempt.ts`). Add to cart and the card
  button are guarded. Server dedupe exists (README checkout flow).
- **Rule 8, motion.** Drawer and dialog use CSS transitions with `@starting-style`, which are retargetable. Reduced
  motion zeroes all durations (`tokens.css:151-156`) plus a kill list (`motion.css:279+`). Home reveals are
  scroll-driven (`home-sections-motion.css:124-138`).
- **Rule 9, empty and error states.** Empty cart links to the catalog. Zero filter and search results offer "clear
  filters". Search-unavailable offers retry plus catalog. Cart load failure has a retry. The route error view has retry
  plus home. Not-found exists. Offline: not handled (no `navigator.onLine`). Unverified; needs a network test.

Skip lines:
- skipped: command menu, shortcut hints. No surface has 10 or more actions, and no shortcuts exist.
- skipped: predictive back. This is web only.
- skipped: nested hover menus. The header menus are click-to-open `<details>`, not hover.
- skipped: stale-while-revalidate. There is no SWR or TanStack Query; the cart uses a custom store with "last request
  wins".
- skipped: view transitions. No `view-transition-name` is used.
- skipped: continuous corners. A progressive enhancement only; the radii are role tokens.
- skipped: BlurHash/LQIP as a library. The aspect ratio is reserved; only a `bg-muted` placeholder is suggested (nit).
- present and handled: optimistic update for cart quantity (`quantity-autosave.ts:13` restores on failure), and
  list → detail prefetch through `next/link`.

### Candidates rejected on falsification

- **"The sign-in modal heading is not bold."** The screenshot was taken mid-fade. Computed style in the modal is
  `font-display text-3xl font-bold`, 700, the same as the page.
- **"Big gap under the cart title."** A deliberate, always-mounted `min-h-6` live region (`cart-page.tsx:433-435`)
  prevents layout shift.
- **"Account order page wrongly shows 'Крок 3 з 3'."** This is deliberate for an awaiting-payment order
  (`order-details.tsx:193`).
- **"Home sections missing below the tiles"** in the full-page shots. Scroll-driven reveals (`animation-timeline:
  view()`) leave off-screen sections at opacity 0 in a non-scrolled full-page capture. With reduced motion every
  section renders (`T 375-light-home-full.png`).
- **"Heisenberg Ice dark theme gaps or contrast failures."** All 16 colour tokens and 3 shadows are set in light, dark
  and system. The tightest pair is primary `#1f7a4d` on muted `#e3efe7` at 4.50:1, exactly AA. Watch it if primary text
  is ever placed on `bg-muted`.
- **"Product CTA sizes are ad hoc (`min-h-12` instead of `size="lg"`)."** Weaker. Moving to `lg` also changes the text
  to `text-lg`, which would invent intent. It is mentioned in plan A as a stop-and-ask, not a fix.
- **"Checkout section markers vs `StepIndicator`."** Two different components on one page, but no contract binds the
  section marker. Not kept.

### Owner design questions (rendered, not findings: a correction would choose a layout for the owner)

- **Cart at 1440 px.** The lines span the full container (about 1120 px), with "Сума" at the far right, and the summary
  and CTA sit below them in a 384 px column, leaving the right half empty (`T 1440-light-cart.png`,
  `H 1440-light-cart.png`). The checkout in the same funnel puts its summary in a right-hand aside
  (`T 1440-light-checkout.png`). Should the cart follow the checkout's two-column layout at `lg`?
- **Catalog CTA labels by width.** "Обрати варіант" / "Додати до кошика" at 1440 px vs "Варіанти" / "В кошик" at 375 px.
  This looks deliberate for space; confirm it is wanted.

## Re-check after the in-flight checkout PRs land

The popular-city-chips, payment-auto-redirect and saved-addresses sessions are editing the checkout now. These items
touch their files and must be re-checked against `main` after they merge, not fixed in parallel:
- Finding 12: the payment-method radios (`payment-method-choice.tsx`, `payment-section.tsx`).
- Finding 8, checkout part: `checkout-page.tsx:444` bottom bar shadow.
- ui-quality: the checkout loading skeleton (`checkout-page.tsx:221`), and the checkout bottom bar CTA disabled with
  "Виберіть спосіб оплати" while the shopper is still on step 1 (`T 375-light-checkout-viewport.png`). Observation only:
  the disabled final CTA is visible from the first section, before payment is reachable. At 1440 px the open section's
  full-width primary "Перейти до доставки" and the disabled primary "Оформити замовлення" are on screen together
  (`T 1440-light-checkout.png`): two filled primaries in one form.
- Finding 1 also touches the checkout through `Button`. The checkout submit already has `min-h-11`, so it is unaffected.

## Proposed PRs

| PR | Title | Findings | Scope | Size | Notes |
|---|---|---|---|---|---|
| A | Design-kit conformance: button height, link-button hover, overlay shadows | 1, 6, 8 (non-checkout), 17 | T: `packages/ui`, storefront styles | S | Visual harness: expect declared diffs on auth, account and error pages |
| B | One look per state: order status colours, drawer = page, back link, tabular numbers | 5, 11, 13, 15 | T: storefront components | M | |
| C | Navigation feedback: route skeletons and global error | 2, 18 | T: storefront `app/` | M | Checkout skeleton waits for the in-flight PRs |
| D | Copy consistency (uk/en) | 4, 14 | T: storefront messages | S | Overlay `messages-overrides` checked for the same keys |
| E | Header current page and footer contacts | 7, 10 | T: `site-header.tsx`, `globals.css`, `contact-details.tsx` | S | `header.ts`/`footer.ts` contract unchanged |
| F | Undo for cart line removal | 3 | T: cart store, drawer, page | M | Behaviour change: owner decision first |
| G | Heisenberg Ice: one delivery story, template buttons | 9, 16, overlay nits | O: `clients/heisenberg-ice/files` only | S | Owner/client confirms the delivery copy |

Suggested order: A, D and G first (small, high visibility, independent files). Then B, E and C. F only after the owner
decides. No two PRs touch the same file, except that A and B both touch `cart-page.tsx`, in different lines: build A
before B.

---

## Plan A: Design-kit conformance (button height, link-button hover, overlay shadows)

Written against: `842291fa`

### Evidence chain

- Surface: auth forms (`/account/login`, `/account/register`, the `@modal` versions), profile and password forms, the
  order page "pay now", the route error view, every primary link CTA, header search suggestions, the carrier lookup, and
  the product and cart bottom bars.
- Problem:
  - The `Button` `md` size renders 40 px. Measured at 343×40 on the auth and profile submits, and at 157×40 for
    "Оплатити зараз" next to a 44 px secondary button.
  - `linkButton` has no hover.
  - Popups and bars use `shadow-card`.
  - The error view shows two primary fills side by side.
- Design evidence:
  - `controlBase`, `IconButton`/`CloseButton` `size-11` and `linkButton` `min-h-11` all set 44 px.
  - Six call sites patch `Button` with `min-h-11`.
  - `styles.ts:3` calls `linkButton` "the link twin of `Button`", and `button.tsx:16` gives the primary its hover.
  - `theme-tokens.md:34` says `shadow-overlay` is for "menus, toasts, bars".
- Owner: `packages/ui/src/button.tsx`, `apps/storefront/src/components/styles.ts`, `apps/storefront/src/app/globals.css`.
- Scope and affected surfaces: every `Button` in the storefront and the admin (the admin is a consumer of `packages/ui`).
- Uncertainty: the admin's dense tables may rely on the 40 px button. Check the admin visual and e2e before merging.

### Design decision

Make `md` meet the project's own 44 px control convention at the primitive, instead of per call site. Give `linkButton`
the same hover as its twin. Move surfaces over the page to the overlay shadow role the contract assigns. On the error
view, make the second action secondary.

### Reuse

- `min-h-11` (spacing unit, as in `controlBase`).
- `enabled:hover:bg-primary/90` → for a link, `hover:bg-primary/90`. It is a tested hover pair, per the comment at
  `button.tsx:15`.
- `shadow-overlay`.
- `secondaryLinkButton`.
- Exemplar: `globals.css:84` `.fk-menu-panel … shadow-overlay`, and `cart-drawer-view.tsx:121` (primary plus
  `secondaryLinkButton`).

### Changes

1. `packages/ui/src/button.tsx:26`
   - Change: `md: "min-h-11 px-4 py-2"`.
   - Preserve: the `lg` size and the variant colours.
   - Verify: the login submit is 44 px tall at 375 px; "Оплатити зараз" matches "Скасувати замовлення".
2. Remove the now-redundant `min-h-11` patches only where they add nothing: `search-box.tsx:161`,
   `demo-notice-dialog.tsx:49`, `search-filters.tsx:195`, `cart-page.tsx:369,605`, `checkout-page.tsx:451`.
   - Preserve: `checkout-page.tsx` (in flight). Leave that line alone and re-check after the checkout PRs land.
3. `apps/storefront/src/components/styles.ts:9`
   - Change: add `hover:bg-primary/90` to `linkButton`.
   - Verify: hovering the cart "Оформлення" link shows the same tint as a primary `Button`.
4. `apps/storefront/src/app/globals.css:262`, `search-box.tsx:152`, `lookup-combobox.tsx:133`, `sticky-buy-bar.tsx:83`
   and `cart-page.tsx:580`
   - Change: `shadow-card` → `shadow-overlay`. For the bars, the `max-md:` prefix stays.
   - Preserve: the borders and radii.
   - Verify: the computed `box-shadow` equals `var(--fk-shadow-overlay)`.
5. `apps/storefront/src/components/status-views.tsx:26`
   - Change: the home link uses `secondaryLinkButton`.
   - Verify: the error view shows one filled action.

### Scope

- Inherit: every `Button` (storefront and admin), every `linkButton`.
- Verify: admin pages with button rows, the add-to-cart toast, the demo notice dialog.
- Exclude:
  - `checkout-page.tsx:444`, because it is in flight.
  - The `Dialog`/sign-in modal shadow. The contract does not list dialogs; ask the owner whether dialogs are "over the
    page" (`shadow-overlay`) before changing them.
  - The `size="lg"` CTA migration on the product page and sticky bar, which would change the text size: stop and ask.

### Validation

- Product: sign in, save the profile and pay an order. The buttons look and act as before, only 4 px taller.
- Interface: auth, profile, order, error, cart and product pages at 375 and 1440, light and dark. Check the hover on
  the primary links.
- System: no new class string. `md` and `controlBase` now agree.
- Repository:
  - `pnpm --filter @fluxkit/ui test` → passes.
  - `pnpm --filter @fluxkit/storefront test` → passes.
  - `pnpm lint && pnpm typecheck` → exit 0.
  - `pnpm test:e2e` → passes.
  - `bash scripts/visual-compare.sh origin/main` → only the declared diffs. Add the `.visual/exceptions.json` entries
    for the button height and the shadows.
  - Admin e2e: `pnpm test:e2e` (admin suite) and the admin bundle budget spec.

### Stop conditions

- Stop if an admin layout breaks at 44 px buttons; the fix would then belong in the admin, not the primitive.
- Stop if the visual comparison shows changes outside the listed surfaces.

### Design documentation

`docs/files/ui.md`: `Button` `md` is 44 px. `docs/contracts/theme-tokens.md` shadow row: list "suggestion lists, lookup
lists, bottom bars" under `shadow-overlay`.

---

## Plan B: One look per state (order status colours, drawer = page, back link, tabular numbers)

Written against: `842291fa`

### Evidence chain

- Surface: `/account/orders`, `/account/orders/[number]`, `/order/[number]`, the cart drawer, `/cart`, and the
  payment countdown.
- Problem:
  - Status badge neutral in the list, coloured on the detail page.
  - The drawer's empty state, line notices and first-load indicator differ from the cart page's.
  - The "back to orders" link is not underlined.
  - The countdown and the order totals jitter: no tabular numbers.
- Design evidence:
  - `order-details.tsx:39-47` `STATUS_BADGE`.
  - `cart-page.tsx:486` `EmptyState`, `:300-322` badges, `:468-478` line skeleton.
  - `account-orders.tsx:116` underlined back link.
  - Tabular numbers on `PriceText` and the summaries.
- Owner: `apps/storefront/src/components/{account-orders,order-details,cart-drawer-view,cart-page,payment-section}.tsx`.
- Uncertainty: none.

### Design decision

One visual per state: the status colour map is shared; the drawer uses the page's empty-state, notice and skeleton
markup; both back links look like links; numbers that tick or align are tabular.

### Reuse

- `STATUS_BADGE` (export it from a small `lib/order-status-badge.ts` or from `order-details.tsx`), `Badge` variants.
- `EmptyState` with `headingAs="h3"` and `EmptyCartIllustration`. Exemplar: `cart-page.tsx:486`.
- The page's notice rows (`cart-page.tsx:300-322`).
- The line skeleton. Exemplar: `cart-page.tsx:471-478`, with its outer `div` changed to `<Card>` so it matches the line
  (`theme-tokens.md:26` "order cards (and their skeletons)"; exemplar `account-orders.tsx:128`).
- `tabular-nums`.

### Changes

1. `account-orders.tsx:84`
   - Change: `<Badge variant={STATUS_BADGE[order.status] ?? "neutral"}>`, with the map shared with `order-details.tsx`.
   - Verify: "Очікує оплати" is amber in both views.
2. `cart-drawer-view.tsx:178-186`
   - Change: `<EmptyState>` as on the cart page, keeping the close-on-click of the catalog link.
   - Preserve: the drawer's `onClose`.
3. `cart-drawer-view.tsx:232-252`
   - Change: render the same badge-plus-detail rows as `cart-page.tsx:300-322`, keeping the drawer's "Гаразд" acknowledge
     button.
   - Preserve: the `aria-live` region.
4. `cart-drawer-view.tsx:173-176`
   - Change: the line skeleton instead of `Loader`.
5. `cart-page.tsx:472`
   - Change: the skeleton wrapper becomes `<Card className="flex gap-4 p-4">`.
6. `account-orders.tsx:325`
   - Change: add `underline underline-offset-4` (same as `:116`).
7. `payment-section.tsx:215`, `order-details.tsx:312,334` (both `dl`s), `account-orders.tsx:85`
   - Change: add `tabular-nums`.

### Scope

- Inherit: guest order page (`OrderDetailsView`), account order page, drawer, cart page.
- Verify: COD statuses (`fulfilled_unpaid` → warning), and the drawer's focus order after the empty state change.
- Exclude: `payment-section.tsx` structure beyond the class (payment flows are in flight in another session; this is a
  class-only change, but re-check after the payment auto-redirect PR lands).

### Validation

- Product: place an order; view it in the list and on its page. Empty the cart from the drawer. Change a price in the
  admin while the item is in the cart.
- Interface: 375 and 1440, light and dark; the drawer on first open with a slow network.
- Repository:
  - `pnpm --filter @fluxkit/storefront test` → passes.
  - `pnpm test:e2e` → passes (cart-drawer, cart-changes, customer-account, payment specs).
  - Visual comparison → declared diffs only.

### Stop conditions

- Stop if `payment-section.tsx` has changed shape on `main`; rebase onto the payment PR first.

### Design documentation

None.

---

## Plan C: Navigation feedback (route skeletons and global error)

Written against: `842291fa`

2026-12-04 (orchestrator, option a): per-route loading.tsx replaced by a shell navigation pending indicator because of ADR 0048; global-error, account-orders fallback and checkout skeletons as planned.

### Evidence chain

- Surface: `(catalog)/catalog`, `(catalog)/c/[slug]`, `(catalog)/search`, `(catalog)/p/[slug]`, `(site)/account/**`,
  `(site)/order/[number]`, `(site)/payment/**`; and errors thrown by `[locale]/layout.tsx`.
- Problem:
  - A slow navigation shows the old page with no feedback (rendered with a 2.5 s delay).
  - The only `loading.tsx` is the home's, and its `LoadingView` is a spinner plus two generic bars.
  - No `global-error.tsx`.
  - The account orders list suspends with a `null` fallback.
- Design evidence:
  - `(site)/(home)/loading.tsx` (200 ms reveal delay, council decision 7).
  - The skeletons that already exist: home sections `home-sections.tsx:532-551`, cart lines `cart-page.tsx:468-478`,
    order rows `account-orders.tsx:122-137`, and the card skeletons the contract mentions (`theme-tokens.md:26`).
- Owner: `apps/storefront/src/app/[locale]/**/loading.tsx`, `apps/storefront/src/app/global-error.tsx`,
  `components/status-views.tsx`.
- Uncertainty: the right granularity, either one `loading.tsx` per route group or per route. Prefer per route where the
  shapes differ (listing vs product vs account).

### Design decision

Every route that waits on the server gets a skeleton shaped like its page, with the same 200 ms reveal delay as the
home. Root-layout errors get a branded fallback.

### Reuse

- The home `loading.tsx` reveal pattern, `Skeleton`, `Card`, and the existing skeleton compositions named above.
- `ErrorView` copy keys (`error.*`) for the global error.

### Changes

1. `app/[locale]/(catalog)/catalog/loading.tsx` and `c/[slug]/loading.tsx`
   - Change: a grid of card skeletons (`rounded-card`), the facet column on `lg`, title and count bars.
2. `app/[locale]/(catalog)/p/[slug]/loading.tsx`
   - Change: a gallery block (`rounded-media`, square) plus title, price and CTA bars; a one-column stack at 375 px.
3. `app/[locale]/(catalog)/search/loading.tsx`
   - Change: the same grid as the catalog.
4. `app/[locale]/(site)/account/loading.tsx` and `order/[number]/loading.tsx`
   - Change: the account tabs plus `Card` rows. Exemplar: `account-orders.tsx:122-137`.
5. `account-orders.tsx:240`
   - Change: pass the list skeleton as the `Suspense` fallback.
6. `app/global-error.tsx`
   - Change: its own `<html>`/`<body>`, tokens stylesheet, a page title, retry and home. The copy comes from messages
     loaded without the layout; if i18n is unavailable there, stop and ask (see Stop conditions).
7. `status-views.tsx:52-55`
   - Change: `LoadingView` drops the spinner when a route skeleton replaces it, or stays only as the generic fallback.

### Scope

- Inherit: all listed routes.
- Verify: the `layout-shift.ts` e2e helper on each route (CLS stays under the current threshold), and `first-html.e2e.ts`
  size caps.
- Exclude: the checkout skeleton (`checkout-page.tsx:221`). It is in flight; plan it after the checkout PRs land.

### Validation

- Product: catalog → product → back, with network throttling. A skeleton appears after 200 ms and the page replaces it
  without a shift.
- Interface: 375 and 1440, light and dark, reduced motion.
- Repository:
  - `pnpm --filter @fluxkit/storefront test` → passes, including the design guard.
  - `pnpm test:e2e` → passes.
  - `bash scripts/visual-compare.sh origin/main` → no diffs on settled pages.

### Stop conditions

- Stop if `global-error.tsx` cannot read translations without the `[locale]` layout. Hardcoded text is forbidden
  (AGENTS.md 2.2), so ask the orchestrator for the approach.
- Stop if a loading file breaks streaming of an existing `Suspense` boundary (home sections).

### Design documentation

`docs/files/storefront.md`: one line per new `loading.tsx` and `global-error.tsx`.

---

## Plan D: Copy consistency (uk/en)

Written against: `842291fa`

### Evidence chain

- Surface: cart and drawer CTA, empty states, header guest menu, auth forms, home banner, order totals (en), loading
  labels.
- Problem: one action, several labels.
  - The checkout CTA is the noun "Оформлення", the same as the funnel step label.
  - "Перейти до каталогу" vs "До каталогу".
  - "Зареєструватися" / "Створити акаунт" / "Створіть обліковий запис".
  - en "Shipping" vs "Delivery".
  - Loading labels with and without "…".
- Design evidence: the dominant string per concept, listed in the table below.
- Owner: `apps/storefront/src/messages/{uk,en}/*.json`.
- Uncertainty: the owner may prefer other wording. The table picks the majority form already in the files.

### Design decision

| Key | Now (uk / en) | To (uk / en) |
|---|---|---|
| `cart.checkout` | "Оформлення" / "Checkout" | "Оформити замовлення" / "Go to checkout" |
| `checkout.empty.action`, `account.orders.empty.action` | "До каталогу" / "Go to the catalog" | "Перейти до каталогу" / "Browse the catalog" |
| `nav.account.register`, `home.banners.account.title` | "Зареєструватися", "Створіть обліковий запис" / "Register" | "Створити акаунт" / "Create an account" (banner title keeps its imperative: "Створіть акаунт") |
| `account.register.submit`, `account.login.register` (en) | "Create account" / "Create an account" | "Create an account" in both |
| `order.totals.shipping` (en) | "Shipping" | "Delivery" |
| loading labels: `account.login.submitting` ("Входимо"), `account.profile.saving` ("Зберігаємо"), `product.adding` ("Додаємо до кошика") | no ellipsis | trailing "…" like `cart.line.saving`, `cart.checkout.saving`, `product.card.adding` |

Keep "Оформлення" as the funnel step label (`funnel.checkout`): it is a step name, not an action.

### Reuse

The existing keys only; no new keys.

### Changes

1. `apps/storefront/src/messages/uk/{cart,checkout,account,shell,home,product}.json` and the `en` twins: the strings in
   the table.
   - Preserve: key names, plural forms, the `’` apostrophe.
   - Verify: the cart and drawer CTA reads "Оформити замовлення". Check the fit at 375 px in the drawer footer and the
     sticky bar (`T 375-light-after-add-to-cart.png`).
2. e2e selectors that match the old strings (`grep -rn "Оформлення\|До каталогу\|Зареєструватися\|Create account\|Shipping" apps/storefront/e2e`):
   update them in the same PR.

### Scope

- Inherit: template copy.
- Verify: `clients/heisenberg-ice/files/apps/storefront/src/messages-overrides/*.json` overrides none of these keys
  (checked at `842291fa`: it does not).
- Exclude: the euphony "В кошик" → "У кошик" and the "розлогінено" register. Raise them with the owner as a language
  review; they are not contradictions.

### Validation

- Product: the funnel reads cart → "Оформити замовлення" → checkout.
- Interface: the drawer footer and the sticky bars at 375 px do not wrap the CTA to two lines.
- Repository:
  - `pnpm --filter @fluxkit/storefront test` → passes (including the messages specs under `src/messages/`).
  - `pnpm test:e2e` → passes.

### Stop conditions

- Stop if the longer CTA wraps in the 375 px drawer footer. Ask the owner for a shorter verb ("До оформлення").

### Design documentation

None.

---

## Plan E: Header current page and footer contacts

Written against: `842291fa`

### Evidence chain

- Surface: the header on every page (desktop nav row, category picker, mobile menu), and the footer contacts column on
  every page.
- Problem:
  - The current page is never marked in the header.
  - The footer shows an empty row between the phone and the email.
  - On a phone, the half-width contacts column breaks the email mid-word with a wider font (fluxkitcore.com).
- Design evidence:
  - `account-nav.tsx:37` (`aria-current="page"`, current style).
  - `contact-details.tsx:119-121` says the `<br>` "draws nothing" in a flex row. The columns layout makes it a flex
    column (`globals.css:184-187`).
- Owner: `components/site-header.tsx`, `app/globals.css` (`.fk-nav-link`, `.fk-footer-grid`),
  `components/contact-details.tsx`.
- Uncertainty:
  - Whether the reader-mode whitespace that the `<br>` provides (review m8 of PR 232) can be kept another way.
  - The current-page style must come from existing tokens.

### Design decision

- Mark the current header destination the same way the account navigation does.
- In the footer's column layout, the `<br>` must take no space.
- The contacts column spans the full width on phones, so an address is never broken mid-word.

### Reuse

- The `aria-current="page"` pattern and the current-state classes of `account-nav.tsx:37`, mapped onto `.fk-nav-link`
  (`globals.css:46`), e.g. `aria-[current=page]:text-foreground aria-[current=page]:underline` with the existing
  `underline-offset-4`.
- `.fk-footer-grid` and `col-span-2`.

### Changes

1. `components/site-header.tsx:60-67,131-158,183-195`
   - Change: compare each link's localized href with the current pathname (the header is already a client island for
     the menu; use `usePathname`), then set `aria-current="page"` on the match. Catalog matches `/catalog`; a category
     matches its own `/c/<slug>`.
   - Preserve: the pre-hydration markup (`header-search-pre-hydration.e2e.ts`), and the frozen header fixtures
     (`header-footer-defaults/*.txt`; update them if the markup changes).
2. `app/globals.css` `.fk-nav-link`
   - Change: add a current-state rule that uses tokens only.
3. `app/globals.css` after `:187`
   - Change: `.fk-footer-grid address > br { display: none; }`.
   - Verify: phone and email are 44 px apart, like the link rows.
4. `app/globals.css` `.fk-footer-grid`
   - Change: the contacts column spans both columns below `lg` (`.fk-footer-grid > div:has(> address) { @apply col-span-2 lg:col-span-1; }`,
     or a class on that `div` in `site-footer.tsx:124`). The file comment at `site-footer.tsx:277` says the footer
     deliberately carries no classes for the size cap, so prefer the CSS selector.

### Scope

- Inherit: every page.
- Verify: `shell.spec.tsx` footer size cap, `header-footer-round-4.e2e.ts`, `navigation-focus.e2e.ts`, and the overlay's
  `header.ts`/`footer.ts` (Heisenberg Ice replaces `footer.ts`; the CSS change still applies).
- Exclude: the `inline`/`rows` footer layouts. There the address is a flex row and the `<br>` already draws nothing.

### Validation

- Product: on `/catalog` the header's catalog link shows as current, and on `/c/<slug>` so does the category in the
  picker.
- Interface: footer at 320, 375 and 1440 px with a 40-character email, light and dark.
- Repository:
  - `pnpm --filter @fluxkit/storefront test` → passes, including the upstream header/footer specs.
  - `pnpm test:e2e` → passes.
  - Visual comparison → declared footer and header diffs only.

### Stop conditions

- Stop if `display: none` on the `<br>` breaks the reader-mode or copy-text expectation that PR 232 review m8 recorded
  (a spec should cover it). Then use a separator that collapses in a column instead.
- Stop if marking the current page changes the documented `header.ts` contract (`docs/contracts/`). That is a contract
  change and needs approval.

### Design documentation

`docs/contracts/` header entry, if the current state becomes part of the header contract.

---

## Plan F: Undo for cart line removal (owner decision first)

Written against: `842291fa`

### Evidence chain

- Surface: "Видалити" in the cart drawer and on `/cart`.
- Problem: removal is immediate and final; there is no confirm and no undo.
- Design evidence:
  - `lib/cart-handlers.ts:25`.
  - The restore path is `POST /store/cart/items {variantId, quantity}` (`docs/api/cart.md`). It re-adds the line at the
    end of the list.
  - `Toast` supports an action (`packages/ui/src/toast.tsx:12`), and the toast list respects safe areas.
- Owner: `lib/cart-handlers.ts`, `lib/cart-store.ts`, the drawer and the page.
- Uncertainty:
  - The line comes back last, not in place.
  - Stock may have changed in between. The re-add then follows the normal stock rules and shows the existing notices.

### Design decision

After a removal, show a toast "Товар видалено" with "Повернути". It stays reachable for 6 s. "Повернути" re-adds the
same variant and quantity through the existing add endpoint. No API change.

### Reuse

The `Toast` action, `store.add`, and the existing cart notices for out of stock and price changed.

### Changes

1. `lib/cart-handlers.ts`
   - Change: `onRemove` keeps `{variantId, quantity, title}` and, after a successful remove, pushes a toast with the
     action.
2. Messages: `cart.removed` and `cart.removed.undo` (uk/en).
3. Specs: unit tests for the handler; e2e `cart-changes.e2e.ts`: remove → undo → the line is back with its quantity.

### Scope

- Inherit: drawer and page.
- Exclude: the API (no soft delete) and the checkout.

### Validation

- Product: remove a line, press "Повернути" within 6 s, and the line is back with the same quantity. Wait 6 s instead
  and the toast is gone, with nothing restored.
- Interface: 375 px with the sticky bar (the toast must not cover the CTA), reduced motion.
- Repository:
  - `pnpm --filter @fluxkit/storefront test` → passes.
  - `pnpm test:e2e` → passes.

### Stop conditions

Stop if the owner prefers a confirm dialog or no change. This is an interaction decision, not a fix.

### Design documentation

None.

---

## Plan G: Heisenberg Ice (overlay only): one delivery story, template buttons

Written against: `842291fa`. Applies only under `clients/heisenberg-ice/files/`; nothing in core changes.

### Evidence chain

- Surface: fluxkitcore.com home, product page "Доставка й повернення" note, `/delivery` page, FAQ.
- Problem:
  - The trust bar says city delivery and pickup; the product note, the delivery page and the FAQ say "по Україні за
    1–3 дні".
  - The hero's secondary CTA is hand-built.
  - The hero's primary href is hardcoded `/c/ice`.
  - The apostrophes are mixed.
  - The category tiles are titled "Каталог".
- Design evidence:
  - Overlay `messages-overrides/uk.json:5,9`.
  - Template `messages/uk/pages.json:15,22,46`.
  - Template `secondaryLinkButton` (`apps/storefront/src/components/styles.ts:11`).
  - `fresh-hero.tsx:34,39`.
  - `P 375-dark-product.png` shows both delivery texts on one screen.
- Owner: `clients/heisenberg-ice/files/apps/storefront/src/messages-overrides/{uk,en}.json`, `…/components/client/fresh-hero.tsx`,
  `…/config/home.ts`.
- Uncertainty: the real delivery terms. They are client facts; the owner or the client must supply them. Do not invent
  them.

### Design decision

The overlay tells one delivery story everywhere it shows delivery. The hero uses the template's button classes and
takes its target from config.

### Reuse

- `shopPages.delivery.summary`, `shopPages.delivery.methods.*`, `shopPages.faq.delivery.answer` (override them; do not
  add keys).
- `secondaryLinkButton`.
- The overlay `home.ts` section config for the hero href (move the path there, as the hero's other content is).

### Changes

1. `messages-overrides/uk.json` and `en.json`
   - Change: override the `shopPages.delivery.*` and `shopPages.faq.delivery.answer` strings with the client's real
     terms, once supplied.
   - Change: use `’` (U+2019) in "кав’ярень".
   - Change: drop the `home.categoryTiles.title` override (back to "Категорії"), or ask the owner.
2. `fresh-hero.tsx:39`
   - Change: `className={secondaryLinkButton}`.
   - Change: drop the no-op `bg-muted` at `:24` and `bg-background` on `<path>`.
3. `fresh-hero.tsx:34` and the overlay `home.ts`
   - Change: the hero CTA href comes from the hero section config.
   - Change: a label that matches a listing ("Обрати лід"), if the owner agrees.
4. Overlay `home.ts:254-289`
   - Change: delete the unused demo banners constant.
5. `clients/heisenberg-ice/client.json`
   - Change: refresh the base hashes only if a replaced template file changed (`pnpm client:apply --check --all`).

### Scope

- Inherit: the Heisenberg Ice build only.
- Verify: template output is unchanged without `FLUXKIT_CLIENT`.
- Exclude: core files. If a delivery-summary slot is needed, raise a core extension point instead.

### Validation

- Product: on fluxkitcore.com, the home, product, delivery and FAQ pages state the same delivery offer.
- Interface: 375 and 1440, light and dark; the hero buttons hover like the template's.
- Repository:
  - `pnpm client:apply --check --all` → OK.
  - Client job locally: `FLUXKIT_CLIENT=heisenberg-ice` build, storefront tests and e2e → passes.

### Stop conditions

Stop until the owner or the client supplies the delivery terms. Shipping copy must not be invented.

### Design documentation

`clients/heisenberg-ice/README.md`: note that the delivery copy is overridden in full.
