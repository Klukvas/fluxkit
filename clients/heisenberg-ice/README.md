# Heisenberg Ice client design

Heisenberg Ice supplies food ice and coffee-shop consumables, mostly to cafés and HoReCa in Ukraine.
This overlay implements direction E «Pine» (owner's choice, 2026-12-20): the same pine ink and the same two faces as before, made calm:
a warm off-white page, 4 px corners, medium weights, flat cards, mint only on dark surfaces. It replaces direction D «Свіжо щоранку» (fresh green,
2026-12-01), whose files are in the git history of this folder.
The static reference is [design/E-pine.dc.html](design/E-pine.dc.html), the home-page mockup exported from the design canvas: opened alone it shows
unresolved placeholders (it expects the canvas's `support.js` and its uploaded pictures, which are not part of this repository), so the screenshots below
are the visual reference. The mockup shows the home page at 1440 px only; the other pages follow from the tokens.
Reference screenshots of the applied design are in [design/screenshots/](design/screenshots/): home, category, product, cart and checkout, light and dark,
1440 px and 375 px (`<page>-<theme>-<desktop|mobile>.png`), plus the keyboard focus ring and the phone header at 320, 375 and 414 px; taken with `next dev`
on a database seeded with the `heisenberg` dataset, with search and the demo delivery methods switched on.
Where the applied design differs from the mockup, and why, is listed under "Differences from the mockup".
Brand, header and footer configuration retain the template defaults; the shop name comes from message overrides.
Publishing this design requires the client's consent. Client folders contain design code and demo placeholders only.

## State

| Area | What is done | Where |
|---|---|---|
| Brand name | "Heisenberg Ice" (owner, 2026-12-01) | `messages-overrides/`, seeds |
| Palette and shapes | light: warm off-white page `#f5f5f1`, pine ink `#10231b`, tint `#e6ebe4`, hairline `#d4d8d0`, one deep pine action colour `#1c4b38` (kept apart from the ink: a chosen option is an ink fill, an action is `primary`, colour review C7, and `primary-hover` needs a colour to move toward); the light `accent` pair is pine with off-white text, so the banner `accent` tone is a dark pine card. Dark: deep pine page `#0b1711`, pine surface `#10231b`, mint `#9fe0be` as the action and accent colour. Light `danger` stays oxblood `#8a1619` (colour review C5). 4 px on every radius role and size step, no resting card shadow, soft neutral shadows for raised and floating surfaces; mail colours, mail radii and theme-color follow | `packages/theme/src/brand-overrides.css`, `email-theme.ts`, `theme-color.ts` |
| Fonts | Montserrat headings, Golos Text body, self-hosted variable WOFF2 with Cyrillic; SIL OFL 1.1, owner-approved 2026-12-01; client-folder use approved 2026-12-02. Direction E declares both faces up to weight 600 (the files still hold 100–900 and 400–900): a heavier request, such as the template's `font-black` hero title or `font-bold` page titles, resolves to semibold on every page (in Chromium 600 and 900 render pixel-identical, no synthetic bold) | `apps/storefront/src/config/fonts.ts`, `config/fonts/` (provenance README, OFL texts), `brand-overrides.css` |
| Header | pine announcement bar in `header.top` (from `lg`); below `sm` the language list sits in the menu's panel (like the theme switch) and the text logo wraps to two lines, so "Heisenberg Ice" shows whole at 320, 375 and 414 px | `config/slots.tsx`, `components/client/announcement-bar.tsx`; phone wrapping and menu language controls are supplied by the template |
| Admin | named "Heisenberg Ice · Адмін" / "Heisenberg Ice · Admin" (`docs/customization.md` step 10) | `apps/admin/src/messages-overrides/` |
| Home | pine hero card inside the page width (`freshHero`: eyebrow, title, text, the catalog as the first action and ice as the second, a picture from `lg`), "How we deliver" line under it (`deliverySteps`), four newest products, admin banners, six catalog tiles with pictures, about, trust bar | Hero links and picture: `freshHeroLinks` and `freshHeroImage` in `config/home.ts`; tile pictures: `categoryTileImages` there. Sections are registered in `config/custom-sections.ts`. The component, file and message-key names keep the `fresh` prefix of direction D. |
| Product cards | the `grid` card is the client's flat card (no frame, shadow or inner padding; the title underlines on hover; price above a full-width action); the `list` card stays the template's | `components/cards/custom.ts`, `components/cards/fresh-grid-card.tsx` |
| Texts | shop name, title, about, trust line; `custom.*` keys, uk and en | `messages-overrides/`, `messages-extra/` |
| Catalog seed | dataset `heisenberg`: the coffee demo's supplies with the client's ice line (Classic and Premium cubes, crushed, block), an `ice_shape` attribute, label-free ice placeholders, an ice banner first; fresh database only | `seeds/src/heisenberg/`, `seeds/assets/heisenberg/`, `scripts/generate-heisenberg-images.mjs`; `pnpm seed -- --dataset heisenberg` |
| Ice cards per weight | the `ice` type splits listings by `net_weight` (ADR 0052; owner, 2026-12-01): category, search and home show one card per weight (block 10 and 25 kg, crushed 5 and 20 kg, cubes 5 kg), each with its own price, opening the product with that weight preselected (`?opt.net_weight=`). Coffee and dairy weights stay one card per product (not decided) | `seeds/src/heisenberg/index.ts` (`splitListingOptionCode`); on an existing database: admin, Catalog → Product types → `ice` → Weight → "Separate listing cards per value" |

How the pine hero card and the pine bar stay token-only: each carries `data-theme="dark"`, so the dark rule of `brand-overrides.css` scopes the dark
tokens to that element (CSS variables cascade): their surface is the dark `muted` (`#10231b`) and the hero's first link is the mint `primary`.
Every colour pair there is a listed pair checked in dark mode. This relies on the selectors of the token rules, not on a documented contract
(see candidate core improvements).

## Differences from the mockup

The mockup is a drawing of the home page; the overlay changes tokens, fork-owned configuration and the client's own components only. What the
template does not expose stays the template's and is listed under "Candidate core improvements".

| Mockup | Applied design | Why |
|---|---|---|
| 1 px hairlines on fields, outline buttons, banner cards and catalog tiles | 2 px outlines in ink or the field colour | the outline width and its colour are hard-coded in core components |
| Dark pine footer | the footer stands on the page background | no inverse (dark) footer option; `data-theme` cannot be set on it from a fork |
| Catalog tiles with a name and an arrow, no picture | the built-in tiles with a 16:9 picture | the built-in tile always has a picture area; without a picture it shows an icon |
| Header with "Каталог", "Новинки", "Доставка" links and a wide search field | the template's header: "Категорії" picker, search field (when search is on), language, theme, cart, account | kept as is: the picker lists every category, and there is no "new arrivals" page to link |
| Large section headings (about 40 px) | the template's `sectionTitle` step | heading sizes are text roles shared by every page |
| Card: price and a small "До кошика" button in one row | price above a full-width action | the shared purchase control is full width, and two columns on a phone leave no room for a row |
| Two text banners, "coffee to go" dark and first | the three banners of the admin (two cards, one picture) | banners are shop data edited in the admin, not design files; reorder them there |
| Mint eyebrow in the hero, medium (500) headings | muted light eyebrow, semibold (600) headings | text needs a listed 4.5:1 pair (colour review C11); 600 is the lightest cap that avoids synthetic bold |

## Delivery copy

The overlay updates the following storefront copy in uk and en (owner decision, 2026-12-04) for city courier or pickup and Nova Post across Ukraine.

- `messages-overrides/`: `trust.delivery`, `shopPages.delivery.description`, `shopPages.delivery.summary` (product note), `shopPages.delivery.methods.courier.{method,time,cost}`,
  `shopPages.delivery.methods.note`, `shopPages.delivery.tracking.body`, `shopPages.faq.delivery.{question,answer}` and `shopPages.about.who.body`.
- `messages-extra/`: `custom.deliverySteps.deliver.text` (home delivery strip).

The trust row says a short claim ("Доставка містом і по Україні" / "Delivery in the city and across Ukraine", 2026-12-09, Improve UI plan 8):
the product page showed the full sentence twice, 100 px apart. The product note keeps the full sentence. The client reviews the wording on the test shop.

No delivery prices, deadlines, zones or addresses are specified. Checkout shows available methods and how to pay for shipping. Nova Post delivery
may be paid to the carrier on receipt. The product note keeps its returns sentence. The copy does not configure shipping methods at checkout.

The template's demo delivery copy checks (`shop-pages-demo-copy.upstream.spec.tsx`, `shop-pages-demo-copy.e2e.ts`) are removed through `removes` in
`client.json`; the structural shop page checks still run. The delivery table keeps the template's single row, which now names all three ways.

Legal texts are excluded from the overlay. Before release, review the template's terms of sale delivery section (`legal.terms.section.delivery.body`),
including its estimates and tracking wording, for the city courier, pickup and Nova Post offer. Provision the reviewed legal texts privately.

## Placeholders (replace before launch)

- Pictures: the four ice products and the ice banner use neutral, label-free drawings (`seeds/assets/heisenberg/`). The hero picture
  (`apps/storefront/public/client/hero-drinks.webp`) is a copy of the template's demo picture `seeds/assets/coffee/pet-cold-cup-clear.webp`, standing
  in for the client's photograph. The six catalog tile pictures (`public/client/categories/<category slug>.webp`, 1200 x 675) are the demo product
  pictures scaled into a 16:9 frame with their background extended sideways; they match the top-level categories of the `heisenberg` demo catalog
  only, and a category without a picture shows the template's icon tile. The other products and banners are the coffee demo's (invented demo brands
  such as Cuplia, Milkora, Brew School, Cleanbrew on their packs, also on four of the tile pictures), and the demo catalog still contains coffee,
  tea, gift cards and a PDF guide.
- Logo: text logo from `site.name` (no image logo yet). Admin favicon: none configured.
- Contacts, legal identity (`legal-identity.json`), remaining demo shop-page copy, legal texts, delivery zones and demo shipping methods are template placeholders.
- Copy that the client must confirm: prices and descriptions of the ice (supplied by the source design), the hero and about texts
  ("filtered water", "slow melting"), the announcement line. The hero headline «Усе для бару й кав’ярні.» / "Everything for the bar and café."
  and its two link texts are our proposal with direction E (the owner asked for less emphasis on ice, 2026-12-19); the client has not approved them. The delivery strip and the ice banner say nothing about hours or documents on purpose.

## What the client must send

- Logo (SVG, light and dark variants), favicon.
- Product photographs: each ice product and pack size; a hero photograph (E's mood: cold drinks in clear cups, the whole assortment rather than
  ice alone); one picture per top-level category for the catalog tiles (16:9).
- The real catalog: consumables they sell (cups, lids, milk), prices, pack sizes, stock; which demo categories to drop.
- Contacts and legal data: company form (ФОП or ТОВ), tax id, address, phone, email, social links.
- Delivery: zones, order cut-off time and delivery window, minimum order, and whether invoices and delivery notes travel with the goods.
- Eco claims they can prove (for an "Eco" badge, see below), and a lawyer-reviewed offer, privacy and cookie texts.

## Candidate core improvements (backlog)

- Touch targets: shared admin buttons are 40 px high and the side navigation links 32 px; storefront text links (trust bar, product notes, cart line title,
  checkout steps) are 24 px high. All meet WCAG 2.5.8 (24 px) but not the 44 px the template uses for its own controls. Resizing the shared
  `Button` and side navigation changes both apps, so it was left for the master.

- "Eco" badge (D's cards): the card model (`ProductCardModel`) carries no product attributes, so a card cannot show a badge from an attribute
  (for example `is_eco`, with a flag such as `is_badge`). Core would need attribute-driven card badges. Left out here.
- Outline token: core components hard-code the playful `border-2 border-foreground` outline (category tiles in `components/home-sections.tsx`,
  banner cards in `packages/ui/src/banner-card.tsx`, the cart line, option chips, secondary buttons, fields). E wants a 1px `border` hairline; a
  token for the emphasis outline (colour and width) would let a fork soften them without editing core. The largest remaining difference from the mockup.
- Display weight token: `textStyles.displayTitle` is `font-black` (900) and `pageTitle` is `font-bold` in `packages/ui/src/styles.ts`; E wants 500.
  The fork caps the declared weight range of its faces at 600 instead (`config/fonts.ts`), which cannot go below 600 and does not reach the
  system fallback of a cold first visit (Arial is bolded there). A weight token would make it a theme choice.
- Surface token: there is no colour for a raised surface (E: white tiles and a white search field on an off-white page); cards use `background`.
- Inverse section and footer: a documented contract for a dark (inverse) band, instead of relying on `data-theme` on an element, and a footer
  option for it (E's pine footer).
- Category tiles without a picture: the built-in tile always has a picture area (E: a name and an arrow only).
- Heading scale per role: the home section headings share `sectionTitle` with every page (E: larger on the home page).
- Split listing order: the cards of one product follow the opaque `listingKey`, not the option value's position, so crushed ice shows 20 kg before 5 kg in
  the category. Ordering a product's cards by value position would read naturally.
- Seeder: never updates existing product types or options, so a dataset that extends a type (like `heisenberg` over `coffee`) needs a fresh database.
- Commerce gaps (design canvas tech map): per-product shipping restrictions, wholesale prices, delivery time windows, standing orders, reorder.

## Known limits

- Admin keeps system font stacks in `packages/theme/src/admin-overrides.css`: it has no `next/font` and no client `@font-face` setup. Mail also keeps system fallbacks (`emailTheme.font`); mail clients load no web font.
- Storefront fonts use `display: "optional"` without preload to avoid a late font swap shifting the first HTML layout. A cold visit may keep the size-adjusted Arial fallback; later pages use the cached faces. Neither font token names `--font-template-sans`, so Rubik is no longer downloaded; its files and notice remain shipped.
- On dark pages the hero card (dark `muted`, `#10231b`) sits on the dark page background (`#0b1711`) with little contrast between card and page.
- The hero's secondary link uses the shared outline button, whose fill is the dark page colour, a shade deeper than the card.
- The hero picture loads lazily so that phones, where it is hidden, never download it; from `lg` it is the largest element above the fold, so it paints a moment after the text.
- The weight cap was checked in Chromium only; other engines follow the same font-matching rules but were not looked at.
- Local screenshots need `next dev`: the built storefront shows only `https` image hosts (`STOREFRONT_IMAGE_HOSTS`), so local uploads render as placeholders there.

## Hotspots

These replaced template files are outside the fork-owned set and need reconciliation when their template bases change:

- `apps/storefront/src/config/home.ts` — home sections and order.
- `apps/storefront/src/config/checkout-preferences.ts` — address-book checkbox default.
- `packages/theme/src/email-theme.ts` — literal mail colours and font fallbacks.
- `packages/theme/src/theme-color.ts` — literal browser theme colour.
- `seeds/src/index.ts` — dataset registration.
- `seeds/src/datasets.spec.ts` — dataset assertions.
- `scripts/third-party-notices.mjs` — Montserrat and Golos Text notices.

`client.json` records the current template SHA-256 and git blob for every replaced or removed file.
On drift, reconcile the client copy against the recorded base and current template before updating the manifest.

Owner's decision for this shop (2026-12-03): the save-address box is ticked by default ('Yes, tick it'); the template default stays unticked (ADR 0069, lawful basis documented by the shop).

## Use the design

The design is applied to a separate clean checkout with `FLUXKIT_CLIENT=heisenberg-ice pnpm client:apply` (`docs/customization.md`, "Client folders").
Its demo catalog is the `heisenberg` seed dataset (`pnpm seed -- --dataset heisenberg`), written to a fresh database: the seeder does not update an
existing `coffee` catalog's product types. Before release, the real legal identity and lawyer-reviewed legal texts are provisioned privately; that
release mechanism is not built yet.
