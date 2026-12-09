# Heisenberg Ice client design

Heisenberg Ice supplies food ice and coffee-shop consumables, mostly to cafés and HoReCa in Ukraine.
This overlay implements direction D «Свіжо щоранку» (fresh green), from the source branch `feature/brand-fresh-green`.
The static reference is [design/D-fresh-green.dc.html](design/D-fresh-green.dc.html), an export of the design canvas: opened alone it shows
unresolved placeholders (it expects the canvas's `support.js`, which is not part of this repository), so the screenshots below are the visual reference.
Reference screenshots of the applied design are in [design/screenshots/](design/screenshots/): home, category, product, cart and checkout, light and dark,
1440 px and 375 px (`<page>-<theme>-<desktop|mobile>.png`), plus the keyboard focus ring and the phone header at 320, 375 and 414 px; taken with `next dev`
on a fresh database seeded with the `heisenberg` dataset and demo delivery methods switched on.
Brand, header and footer configuration retain the template defaults; the shop name comes from message overrides.
Publishing this design requires the client's consent. Client folders contain design code and demo placeholders only.

## State

| Area | What is done | Where |
|---|---|---|
| Brand name | "Heisenberg Ice" (owner, 2026-12-01) | `messages-overrides/`, seeds |
| Palette and shapes | pine ink, fresh green actions, teal light accent (mint failed light contrast), mint dark accent; light `danger` oxblood `#8a1619` (2026-12-09, colour review C5: the former `#b3261e` matched `warning` for deuteranopes; the sale badge follows); delivery-strip titles in ink, not green (green means "act"); pill controls, 1rem cards, soft green-tinted shadows; mail colours and theme-color follow | `packages/theme/src/brand-overrides.css`, `email-theme.ts`, `theme-color.ts` |
| Fonts | Montserrat headings (100–900), Golos Text body (400–900), self-hosted variable WOFF2 with Cyrillic; SIL OFL 1.1, owner-approved 2026-12-01; client-folder use approved 2026-12-02 | `apps/storefront/src/config/fonts.ts`, `config/fonts/` (provenance README, OFL texts), `brand-overrides.css` |
| Header | mint announcement bar in `header.top` (from `lg`); below `sm` the language list sits in the menu's panel (like the theme switch) and the text logo wraps to two lines, so "Heisenberg Ice" shows whole at 320, 375 and 414 px | `config/slots.tsx`, `components/client/announcement-bar.tsx`; phone wrapping and menu language controls are supplied by the template |
| Admin | named "Heisenberg Ice · Адмін" / "Heisenberg Ice · Admin" (`docs/customization.md` step 10) | `apps/admin/src/messages-overrides/` |
| Home | dark pine hero band (`freshHero`: eyebrow, title, decorative ice shapes), "How we deliver" strip under it (`deliverySteps`), categories, newest products, admin banners, trust bar, about | Hero CTA targets live in `freshHeroLinks` in `config/home.ts`. Sections are registered in `config/custom-sections.ts`. |
| Product cards | the `grid` card is the client's soft card (1px border, card shadow, raised on hover, price above a full-width action); the `list` card stays the template's | `components/cards/custom.ts`, `components/cards/fresh-grid-card.tsx` |
| Texts | shop name, title, about, trust line; `custom.*` keys, uk and en | `messages-overrides/`, `messages-extra/` |
| Catalog seed | dataset `heisenberg`: the coffee demo's supplies with the client's ice line (Classic and Premium cubes, crushed, block), an `ice_shape` attribute, label-free ice placeholders, an ice banner first; fresh database only | `seeds/src/heisenberg/`, `seeds/assets/heisenberg/`, `scripts/generate-heisenberg-images.mjs`; `pnpm seed -- --dataset heisenberg` |
| Ice cards per weight | the `ice` type splits listings by `net_weight` (ADR 0052; owner, 2026-12-01): category, search and home show one card per weight (block 10 and 25 kg, crushed 5 and 20 kg, cubes 5 kg), each with its own price, opening the product with that weight preselected (`?opt.net_weight=`). Coffee and dairy weights stay one card per product (not decided) | `seeds/src/heisenberg/index.ts` (`splitListingOptionCode`); on an existing database: admin, Catalog → Product types → `ice` → Weight → "Separate listing cards per value" |

How the dark hero and the mint bar stay token-only: each carries `data-theme="dark"`, so the dark rule of `brand-overrides.css` scopes the dark
tokens to that element (CSS variables cascade). Every colour pair there is a listed pair checked in dark mode. This relies on the selectors of the
token rules, not on a documented contract (see candidate core improvements).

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

- Pictures: the four ice products and the ice banner use neutral, label-free drawings (`seeds/assets/heisenberg/`). The hero shows decorative
  ice shapes where D has a photo. The other products and banners are the coffee demo's (invented demo brands such as Cuplia, Milkora, Brew School,
  Cleanbrew on their packs), and the demo catalog still contains coffee, tea, gift cards and a PDF guide.
- Logo: text logo from `site.name` (no image logo yet). Admin favicon: none configured.
- Contacts, legal identity (`legal-identity.json`), remaining demo shop-page copy, legal texts, delivery zones and demo shipping methods are template placeholders.
- Copy that the client must confirm: prices and descriptions of the ice (supplied by the source design), the hero and about texts
  ("filtered water", "slow melting"), the announcement line. The delivery strip and the ice banner say nothing about hours or documents on purpose.

## What the client must send

- Logo (SVG, light and dark variants), favicon.
- Product photographs: each ice product and pack size; a hero photograph (D's mood: clear ice in a glass with mint, morning light, greenery).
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
  banner cards in `packages/ui/src/banner-card.tsx`, the cart line, option chips). D wants a 1px `border` outline; a token for the emphasis outline
  (colour and width) would let a fork soften them without editing core.
- Display weight token: `textStyles.displayTitle` is `font-black` (900) in `packages/ui/src/styles.ts`; D uses 800. A weight token would make it a theme choice.
- Surface token: there is no colour for a raised surface (D: white cards on a mint-white page); cards use `background`.
- Inverse section: a documented contract for a dark (inverse) band, instead of relying on `data-theme` on an element.
- Header options: no fork setting for a white header bar or a filled cart pill (D).
- Split listing order: the cards of one product follow the opaque `listingKey`, not the option value's position, so crushed ice shows 20 kg before 5 kg in
  the category. Ordering a product's cards by value position would read naturally.
- Seeder: never updates existing product types or options, so a dataset that extends a type (like `heisenberg` over `coffee`) needs a fresh database.
- Commerce gaps (design canvas tech map): per-product shipping restrictions, wholesale prices, delivery time windows, standing orders, reorder.

## Known limits

- Admin keeps system font stacks in `packages/theme/src/admin-overrides.css`: it has no `next/font` and no client `@font-face` setup. Mail also keeps system fallbacks (`emailTheme.font`); mail clients load no web font.
- Storefront fonts use `display: "optional"` without preload to avoid a late font swap shifting the first HTML layout. A cold visit may keep the size-adjusted Arial fallback; later pages use the cached faces. Neither font token names `--font-template-sans`, so Rubik is no longer downloaded; its files and notice remain shipped.
- On dark pages the hero band (dark `muted`) sits on the dark page background with less contrast between band and page than in light mode.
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
