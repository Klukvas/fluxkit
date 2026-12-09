# Colour and attention review of the storefront (template + Heisenberg Ice)

Status: review only, no product code changed. The findings will be merged with the parallel Improve UI and UI Quality audits into one
fix plan before anything is implemented. Scope: the customer-facing storefront only, not the admin.

## How the review was done

- Rendered: `pnpm build`, a seeded `_test` database (`pnpm seed:test`: it has low-stock, out-of-stock and sale variants), the API and
  `pnpm --filter @fluxkit/storefront dev` on ports 4310/4311. First the template, then `FLUXKIT_CLIENT=heisenberg-ice pnpm client:apply` in
  the same worktree (restored afterwards). The live shop was not used.
- Captured with Playwright (reduced motion): 24 states in `uk` × {375, 1440} × {light, dark} × {template, Heisenberg Ice}, so 192 screens.
  The states: home, catalog, category, search, search-empty, three product states (sale, low stock, out of stock), cart (empty, good, a line
  above stock), cart drawer (normal and short), undo toast, checkout, checkout with validation errors, login, register errors, legal,
  404, payment return, account, orders list, and the order page.
- Every visible text run and control border was measured in the page. The scan computes the effective foreground and background, with
  opacity and translucent layers composited, and the WCAG ratio. Result: **no enabled text and no input border is below AA in either
  tree or theme.** The problems are in states, meanings and hover, which a static scan does not catch.
- Token maths for the four palettes (template and Heisenberg Ice, each light and dark) covers derived states: 50 % opacity disabled,
  `primary/90` hover, and primary as text on muted. It also gives OKLab distances between the status colours, normal and under
  protan/deutan/tritan simulation (Machado 2009, full severity). "dE" below means OKLab distance × 100.
- Three independent designer agents, each with one lens. None saw the others' work before this merge:
  1. palette and harmony (P);
  2. semantic and attention colour (S);
  3. colour accessibility, WCAG 2.2 AA and colour vision (A). This one also tabbed through the Heisenberg Ice shop live at 375 and 1440.

  The finding ids in brackets (P1, S2, A5, ...) refer to these three reports. The scratch evidence (screenshots, JSON, reports) was
  deleted after the merge; every value needed is below.

Ratios are written as T-L / T-D / H-L / H-D: template light, template dark, Heisenberg Ice light, Heisenberg Ice dark.

## Agreements (raised independently by at least two designers)

| # | Finding | Raised by |
|---|---|---|
| 1 | A blocked or unavailable CTA is the brand fill at `opacity-50`. Cart and drawer "Перейти до оформлення", checkout "Оформити замовлення", product "Немає в наявності". The label measures 1.52 / 1.62 / 1.52 / 1.91. In H-D the faded green (3.35:1 against the page) looks like an enabled button. On the product page the label is the statement of the state, and it is the least legible text there. | P1, S1, A8 |
| 2 | The `info` alert uses `border-primary`. In the template it reads as an error (primary vs danger dE 7.5 light, 5.9 dark). In Heisenberg Ice it reads as success (primary vs success dE 3.1). The pending and checking states of the payment-return page use `info`, so an unconfirmed payment looks "paid" in green. | P2, S4, A4 |
| 3 | The template's action and error colours are one red family: primary `#db3b18` h33, danger `#b83224` h30. The CTA sits under red error text, and a focused invalid field's ring is 1.32:1 from its error border. | P3, S3, A5 |
| 4 | Light `warning` and `danger` are the same colour for deuteranopes in both trees (deutan dE 0.7, luminance ratio 1.08 / 1.10). Text labels keep WCAG 1.4.1 met, but the severity cue is lost. | P4, S8, A4 |
| 5 | Primary is not used with restraint. The selected option chips, the current step, the current page and the header "Шукати" are all primary fills, so a product page has 4 to 5 equal brand fills and only one of them is the action. | P6, S5, S6, (P open question 4) |
| 6 | The primary hover `hover:bg-primary/90` lightens the fill in light mode. The white label drops to 4.01 (T-L) and 4.42 (H-L). The guard does not test it, although the comment at `button.tsx:15` says it does. | P5, A1, G1 |
| 7 | The free-shipping progress fill is `primary`. In the template a nearly full red bar reads as an alarm, and fill vs track is 2.44:1 in T-L. | P7, S11, A7 |
| 8 | Template dark `warning` equals `accent` (`#ffd166`, dE 0), so an accent banner looks like a caution notice. | P10, S13, (A open question 7) |
| 9 | Heisenberg Ice delivery-step titles are bold green text that is not a link. Green means "act" in this shop. | P8, A11 |
| 10 | Preserve these. Status is always text. The sold-out chip is dashed and struck through. Field errors use a danger border, a message under the field and a linked summary. Focus rings are at least 3:1 on every surface measured live (the 2 px gap makes the ring around a primary fill pass too). No text sits over photos. Both dark themes are designed, not inverted: surfaces stay in one hue family and step up in lightness, the brand is lightened, and dark ink sits on light fills. | P, S, A |

## Disagreements and decisions

| Topic | Positions | Decision and why |
|---|---|---|
| New template `danger` (light) | S `#9b1b30`, P `#8d1925`, A `#a1173f` | **`#8d1925`** (OKLCH L0.42 C0.15 h22). It is the only candidate that does not trade one collision for another. Under deuteranopia the two crimsons fall onto `success` (dE 3.3 and 1.5, from 8.5 today); `#8d1925` keeps 5.6. It is also the furthest from primary (dE 18.1) and from warning under deutan (10.8). |
| New template `danger` (dark) | S `#ff8fab`, P `#ff8fa3`, A `#ff9db4` | **`#ff8fa3`**. `#ff9db4` is furthest from primary (11.6) but closest to success under deutan (5.0). `#ff8fa3` and `#ff8fab` are near equal; `#ff8fa3` keeps the most distance from success (7.6) and stays closest to the light hue. |
| Heisenberg Ice `danger` (light) | S `#9b1b30`, P `#8a1619` | **`#8a1619`**. It is better on every measure. Deutan distance from warning is 9.7 (vs 6.7), from success 7.6 (vs 3.9), and from primary 10.1 (vs 6.0). |
| Edge of the "unavailable" button | S: dashed `muted-foreground`. P and A8: dashed `border-input`. | **`border-muted-foreground`**. `border-input` is the ink colour in the template light theme (15.23:1), so a disabled button would get a heavy black dashed frame, louder than the enabled CTA. `muted-foreground` reads as quiet and passes in all four palettes (6.20 / 9.19 / 6.08 / 9.44). |
| Hover fix | A (recommended): a new token `--fk-color-primary-hover`. P and A option 2: a `color-mix` toward `foreground`. A option 3: no tint. | **Derived `color-mix(in oklab, var(--fk-color-primary) 85%, var(--fk-color-foreground))`.** This means no new token, so no fork has to set three more values. It also passes by construction: mixing toward `foreground` raises contrast in both themes. The 85 % of A has more margin than the 88 % of P. A new token stays the fallback if the owner wants hover set by hand. |
| How a blocking badge differs from an advisory one | S: outlined `danger` plus a glyph. A: a filled `danger` badge. | **Outlined `danger` plus a glyph.** A filled danger badge is already the discount badge (`price-text.tsx:56`), so a filled "out of stock" would look like a promotion. |
| Free-shipping bar | S and P: fill → `success`. A: track → `background`. | **Fill → `success`, track unchanged.** Progress toward a reward is a positive state. Fill vs track is 3.41 / 5.90 / 4.10 / 6.88, all ≥ 3:1. |
| Header "Шукати" | S: `secondary` (ink outline). P: ink fill (asked as a question). | **`secondary`.** Ink on the page is 15.23 / 16.58 / 14.29 / 15.57. An ink fill would be the second-loudest object in the header again. |
| Ice-blue second hue for Heisenberg Ice (P9) | Only P. Accent `#1f6488` / `#a9d8ee`. | **Not planned.** It is a brand decision for the client (open question 4). The plan does not depend on it. |

## Ranked changes

Each item lists the files, the token values and where the change belongs. "Core" means the template, so every client benefits;
"overlay" means `clients/heisenberg-ice/files/...`. No token is renamed. One flagged contract-doc change: C3 edits the description in
`docs/contracts/theme-tokens.md`. C4 and C5 are value changes; the values table in `theme-tokens.md:49` and the literal copies follow.

### C1 (high): blocked CTAs get an "unavailable" look; `opacity-50` stays only for "busy"

- **Evidence:** agreement 1. The "unavailable" vocabulary already exists on the product page: a sold-out option chip is dashed and struck
  through (`option-picker.tsx:62-63`).
- **Today:** `disabled:opacity-50` in `packages/ui/src/button.tsx:43`. `aria-disabled:opacity-50` at `product-purchase-form.tsx:172`,
  `sticky-buy-bar.tsx:135` and `checkout-page.tsx:470`. The blocked buttons are at `cart-page.tsx:584` and `cart-drawer-view.tsx:147`.
- **Change:** a blocked or unavailable state, separate from busy (pending submit, adding to cart):
  - classes `bg-muted text-muted-foreground border-2 border-dashed border-muted-foreground`, opacity 1, no hover, `cursor-not-allowed`;
  - for example a `Button` prop `unavailable`, set when the product is sold out or not purchasable, when the cart or drawer has
    `block !== null`, and when the checkout has a stock block.
- **Ratios:** label (muted-foreground on muted) 5.71 / 7.64 / 5.51 / 8.19. Edge against the page 6.20 / 9.19 / 6.08 / 9.44, against
  muted 5.71 / 7.64 / 5.51 / 8.19. All are pairs already guarded in `contrast.spec.ts`.
- **Where:** core component (`packages/ui`, storefront call sites). No token.
- **Also:** on a sold-out product the quantity "+" stays enabled next to the unavailable CTA. Add `soldOut` to its `disabled` at
  `product-purchase-form.tsx:157` (S12).

### C2 (high): stock problems that block the purchase are `danger`; `warning` means "worth knowing"

- **Evidence:** "Недостатньо в наявності" (blocks checkout) and "Залишилось мало" (information) are the same amber badge in one cart.
  "Немає в наявності" is `danger` on the product page (`lib/availability.ts:15`) but `warning` in the cart and at checkout. At checkout an
  amber "Not enough stock … cannot be placed" alert sits above a red refusal line for the same item.
- **Change:** set these to `variant="danger"`:
  - `cart-line-notices.tsx:57` (out of stock) and `:66` (`cart.stock.badge`);
  - `checkout-summary.tsx:132` (out of stock);
  - `checkout-summary.tsx:58` (the stock `Alert`).
  Keep `warning` for low stock (`cart-line-notices.tsx:73`) and price changed (`:35`, `checkout-summary.tsx:121`).
- **Rule to document:** red means you must fix this to buy; amber means worth knowing.
- **Ratios:** danger text on the muted line card is 5.02 / 6.99 / 5.53 / 6.79 today, and 7.68 / 6.97 / 8.04 / 6.79 with C4 and C5.
- **Where:** core component.
- **Also:** give the blocked-CTA reason the same colour, so the eye goes badge → reason → button (S7). Use `text-danger` for a stock block;
  for a non-error block ("Виберіть спосіб оплати") use `text-foreground` instead of `text-muted-foreground` (`checkout-page.tsx:486`). The
  places are `cart-page.tsx:593-605`, `cart-drawer-view.tsx:150` and `checkout-page.tsx:485-492`. Danger on the page with C4/C5 is
  8.35 / 8.39 / 8.87 / 7.82; foreground on the page is 15.23 / 16.58 / 14.29 / 15.57.
- **Logic follow-up for the consolidated plan (not a colour item):** after a refused submit, the checkout stacks two alerts for one cause.

### C3 (high): the `info` alert is neutral ink, not the brand colour

- **Change:** `info: "border-foreground"` in `packages/ui/src/alert.tsx:12` and in `TONE_BORDER.info` at `payment-return-page.tsx:74`.
- **Ratios:** against the page 15.23 / 16.58 / 14.29 / 15.57; against muted 14.03 / 13.77 / 12.96 / 13.51. dE from every status hue is
  ≥ 13.6 normal and ≥ 8.0 under colour-vision simulation. Neutral is already ink: `Badge` neutral and the neutral toast bar.
- **Where:** core component, plus a **contract-doc line**: `docs/contracts/theme-tokens.md:306` says primary on background/muted is
  3:1 "(info alert border)". The pair stays (primary is still a border elsewhere), only the reason changes.

### C4 (high for the template): a template `danger` of its own

- **Change:** `--fk-color-danger` in `packages/theme/src/tokens.css`. `danger-foreground` stays.
  - light `#b83224` → **`#8d1925`**;
  - dark and system `#ff9380` → **`#ff8fa3`**.
- **Ratios, light:** on the page 8.35, on muted 7.68, white on the fill 9.14. dE vs primary 7.5 → 18.1. Deutan dE vs warning 0.7 → 10.8.
  Deutan dE vs success 8.5 → 5.6.
- **Ratios, dark:** on the page 8.39, on muted 6.97, `#2b1a12` on the fill 7.71. dE vs primary 5.9 → 8.9. Deutan dE vs warning
  12.1 → 14.8, vs success 9.5 → 7.6.
- All `contrast.spec.ts` pairs pass.
- **Follows:**
  - `email-theme.ts` `danger` (its spec prints the value);
  - the values table in `docs/contracts/theme-tokens.md:49`;
  - `CHANGELOG.md`;
  - side effects: the discount badge and the cart count badge become oxblood in the template.
- **Where:** core tokens. This is a value change, not a rename, but it changes the template's look: owner decision (open question 1).

### C5 (medium): Heisenberg Ice light `danger` separates from `warning` for deuteranopes

- **Change:** overlay `brand-overrides.css`, light rule only: `#b3261e` → **`#8a1619`**. The overlay's `email-theme.ts` follows.
- **Ratios:** on the page 8.87, on muted 8.04, white on the fill 9.50. Deutan dE vs warning 0.7 → 9.7, vs success 7.2 → 7.6, vs primary
  6.2 → 10.1.
- Dark `#ff8a7a` stays (deutan 9.5 vs warning).
- **Where:** overlay. It needs the client's design sign-off; the sale badge becomes darker.
- **Shape cue, core, both trees:** an `aria-hidden` glyph per `Alert` tone (info, check, triangle, octagon) and on the blocking `Badge`s,
  so severity never rides on hue alone. These are new icons in `packages/ui/src/icons.tsx` (a minor addition to `@fluxkit/ui`, not a token).

### C6 (medium): primary hover keeps AA

- **Today:** `enabled:hover:bg-primary/90` (`button.tsx:18`) and `hover:bg-primary/90` (`apps/storefront/src/components/styles.ts:9`).
- **Change:** hover = `color-mix(in oklab, var(--fk-color-primary) 85%, var(--fk-color-foreground))`. Arbitrary values are refused by
  `design-guard.spec.ts`, so it ships as a CSS class in `packages/ui` CSS (the precedent is `.fk-home-blob`, which uses `color-mix` on
  tokens).
- **Resulting hover fills:** T-L `#be381a`, T-D `#ff8d6f`, H-L `#1d6d46`, H-D `#78d9a6`.
- **Label on hover:** 5.57 / 7.38 / 6.30 / 10.46 (today 4.01 / 5.43 / 4.42 / 8.06).
- **Where:** core component, together with the guard fix C11.
- **Note for the consolidated plan:** Plan A of `2026-12-03-storefront-ui-audit.md` copies today's failing hover onto `linkButton`. Do
  this item first, or with it.

### C7 (medium): one primary fill per decision point

- **Rule:** a primary fill means an action; selected or current is an ink fill; a primary outline may mark selection.
- **Changes:**
  - selected option chip `peer-checked:border-foreground peer-checked:bg-foreground peer-checked:text-background` (`option-picker.tsx:60`);
  - current page (`pagination.tsx:84`) and current step (`step-indicator.tsx:51`) the same;
  - header "Шукати" `variant="secondary"` (`search-box.tsx:161`; the header is its only user);
  - in the cart, the price-change acknowledgement "OK" `variant="secondary"` (`cart-page.tsx:470`, S9; from code, that state was not
    captured).
- **Ratios:** ink on the page 15.23 / 16.58 / 14.29 / 15.57. Ink vs primary dE 39.2 / 28.6 / 26.5 / 20.2, so selection never reads as a
  button.
- **Where:** core components.
- **Also:** completed and upcoming checkout steps differ only by a 1 px ring hue (1.14:1 in H-L). Show a check glyph in a completed step,
  as `checkout-section.tsx:67-79` already does (A6).

### C8 (medium): placeholders meet 1.4.3

- **Evidence:** placeholders are the text colour at 50 % (Tailwind preflight): 3.20 / 4.91 / 3.08 / 4.71. The header search has no
  visible label besides its placeholder.
- **Change:** `placeholder:text-muted-foreground` on `controlBase` (`packages/ui/src/styles.ts`) and on the search and phone inputs if
  they do not use it (`search-box.tsx:120`, `phone-field.tsx:335`, `search-filters.tsx:103-177`).
- **Ratios:** 6.20 / 9.19 / 6.08 / 9.44 (a guarded pair). Typed text stays distinct: foreground vs muted-foreground 2.35 to 2.46.
- **Where:** core component.

### C9 (low): undo toast and free-shipping bar

- **Undo toast:** emphasis is inverted. The recovery action "Скасувати" is a borderless `ghost` on the toast, and the dismiss ✕ is a
  bordered `secondary`. Swap them (`cart-undo-notices.tsx:196`, `packages/ui/src/toast.tsx:140`). Ink edge vs the toast is
  15.23 / 16.58 / 14.29 / 15.57.
- **Free-shipping bar:** fill `var(--fk-color-success)` instead of primary (`packages/ui/src/motion.css:17,21`). Fill vs track is
  3.41 / 5.90 / 4.10 / 6.88 (today 2.44 / 3.39 / 3.59 / 5.79).
- **Where:** core.

### C10 (low): smaller colour items

- **Template dark `warning`** (dark and system blocks): `#ffd166` → **`#f5b041`**. On the page 9.65, on muted 8.02. dE vs accent 0 → 8.2,
  vs primary 13.6, vs C4 danger 15.6 (deutan 11.6). Core tokens; `email-theme.ts` holds light values only, so it is unaffected.
- **Heisenberg Ice delivery-step titles:** `text-primary` → `text-foreground` (14.29 / 15.57) in overlay
  `components/client/delivery-steps.tsx:23`. Its no-op `bg-background` is already in the earlier audit.
- **Search results while pending:** `opacity-60` dims muted text to 2.63 / 2.60 (light). Use a skeleton or spinner instead
  (`search-island.tsx:105`). Core.
- **Active gallery thumbnail:** marked by border colour only (2.44:1 active vs inactive in T-L). Add an ink outline
  (`product-purchase-gallery.tsx:49`). Core.

### C11 (medium, guard): `contrast.spec.ts` sees opacity modifiers and text uses

- **Gap (a):** `usedPairs()` reads `bg-primary/90` as `bg-primary`; this is how the hover failure passed.
- **Gap (b):** `text-*` uses are keyed together with border, outline and ring, so text gets the 3:1 non-text minimum. Template primary as
  text is 4.12 and would pass. H-L primary on muted is **4.4988**, a hair under AA. The earlier audit called it "exactly AA". It is used
  only as non-text today.
- **Change:**
  - fail, or compute the mix over background and muted, for any `bg-<token>/<n>` with a text token;
  - check text uses at 4.5 on the effective tokens of the run;
  - add pairs for C6: `primary-foreground` on the hover mix at 4.5, and the hover mix on background at 3.
- **Where:** core theme tests.

### Not colour, found on the way (hand over to the consolidated plan)

- **2.4.11 Focus Not Obscured fails at 375 px** (A2, verified live on Heisenberg Ice). Tabbing onto "Таблиця розмірів" on the product page
  leaves it completely under the fixed buy bar (`.fk-bottom-bar`, `sticky-buy-bar.tsx:83`), and there is no scroll padding. Fix:
  `scroll-padding-bottom` equal to the bar height while the bar is shown (in `globals.css`). This is the highest-impact accessibility fix
  in this review that is not a colour.
- The native checkbox and radio ignore `border-border-input` (`checkbox.tsx:34`) and show Chromium's grey `#767676`. The contrast is fine,
  but the token is not applied. Not verified live: search was off, so the filters did not render.

## Open questions for the owner

1. **C4:** may the template's error red move from tomato to oxblood (`#8d1925` / `#ff8fa3`)? The discount badge, the cart count and the
   mail's danger follow.
2. **C5:** the Heisenberg Ice darker light red needs the client's sign-off.
3. **C1:** the "unavailable" presentation adds a prop or variant to `Button` in `packages/ui`, which the admin shares. Should the checkout
   submit also take it while a stock problem is known? It stays focusable with `aria-disabled`; this is a checkout behaviour decision.
4. **Heisenberg Ice:** is a second, ice-blue hue within the brand (P9), or must the shop stay all-green?
5. **Cart count badge:** it is `danger` by owner request (2026-11-02). In Heisenberg Ice it is the only red in the header and reads as an
   alert count. Keep the retail convention, or use primary or ink (`cart-badge.tsx:55`; primary 4.52 / 6.46 / 5.32 / 9.70)?
6. Should sale ever get its own colour? That would need a NEW `--fk-color-sale` token (an additive contract change). All three designers
   recommend not adding it now.
7. **Heisenberg Ice dark mode:** the announcement bar forces `data-theme="dark"`, so it shows the dark accent (mint `#a7e3c4`) as a bright
   strip on the dark page (12.31:1). Is that intended?

## Not verified

- Hover was measured live only on the Heisenberg Ice product CTA; the other hovers are from source and maths.
- Not checked: forced-colours mode, real devices and zoom beyond the 375 px emulation, the catalog filters and checkboxes (search was off
  locally), and the price-changed cart state (from code only).
- Colour-vision distances come from a simulation model, not user testing.
- The proposed values were checked against the pairs of `contrast.spec.ts` by computation, not by running the spec on changed files.
