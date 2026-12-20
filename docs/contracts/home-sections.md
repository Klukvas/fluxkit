# Home sections: width and custom sections

Status: draft (since PR-G2 of `docs/plans/2026-11-08-design-changeability.md`, L4; owner approval 2026-11-08, plan section 9).
Additive: a new width, a width for more kinds, a section kind or a field is minor; a rename or removal is major with a note in
`docs/migrations/`.

The home page is the ordered list `homeSections` in `apps/storefront/src/config/home.ts` (upstream-owned; a fork edits it). What is
contract here is the shape of the section types (`width`, the `custom` kind) and the fork-owned registry; the default composition,
texts and pictures are not. Changes to `config/home.ts` need a change under `docs/contracts/` (`check:docs`; not in a fork with the `.fluxkit-fork` marker, `docs/contracts/README.md`).

## Section width

| Name | Shape | Notes |
|---|---|---|
| `width` on the built-in kinds (`hero`, `banners`, `categories`, `productRow`, `trust`, `richText`) | `"contained"`, optional | The only value (and the default) for now: these sections have no edge-to-edge layout (their cards, grids and the hero's rounded surface would touch the window's edges). Allowing `full` for one of them later is additive. |
| `width` on `custom` | `"contained" \| "full"`, optional | Default `contained`. `HOME_SECTION_WIDTHS` lists the values. |
| `contained` | - | The section sits in the page's content width (`Container` of `@fluxkit/ui`). With every section contained the page keeps ONE container around all sections: the markup from before `width` existed, byte for byte. |
| `full` | - | The section renders WITHOUT a container: it spans the window edge to edge and chooses its own inner width and surface (for example a `bg-muted` band with `Container` inside; see `width` in `CustomSectionProps`). Once one section is `full`, every other section gets its own `Container`. A `full` section first on the page sits flush under the header, one last on the page sits flush on the footer (no strip of page background), and a `full` section right after a `full` section that rendered something touches it (no gap); every other pair keeps the stack's gap. |
| `checkHomeSections(sections)` | `(sections: readonly HomeSection[]) => void` | Runs on every render of the home page. Throws on an unknown `width`, `full` on a built-in kind, a duplicate `id`, or a `custom` section whose `name` is not letters, digits and `-` starting with a letter. TypeScript refuses the same at compile time; the check covers casts and plain JavaScript. |

A section that renders nothing (no data, a custom section returning `null`) leaves no frame, no gap and no pull: touching adjacent `full`
sections is a rule on the rendered frames, so nothing is ever pulled over the header. Known limits (first and last are decided from the
config): when the first `full` section renders nothing and a `full` section follows, that one starts below the stack's top padding (a
strip of page background under the header); likewise a strip stays above the footer when the last `full` section renders nothing. No
hero text overlay, no other widths; a full-bleed hero today is a custom section (its own markup, `Hero` of `@fluxkit/ui` is a rounded
card). Such a hero's heading is an `h2` (`headingId`), and the page then gets a visually hidden `h1` with the shop name, as for any
page whose first section is not the built-in hero.

## Category tiles

| Name | Shape | Notes |
|---|---|---|
| `tiles` on `categories` (`CategoriesSection`, `config/home.ts`) | `"picture" \| "compact"`, optional (2026-12-20) | Default `picture`: each tile has a 16:9 picture area (the category's picture from `images`, or an icon) above the name and the subcategory count; the markup from before the option, byte for byte. `compact`: no picture area; the name and the count at the start, a decorative arrow at the end, on the same framed tile (`rounded-card`, `border-frame`); `images` is not used. Same grid (two columns, three from `md`), link target and focus ring in both. |

## Custom sections

| Name | Shape | Notes |
|---|---|---|
| `CustomSection` (`config/home.ts`) | `{ kind: "custom"; id: string; name: string; width?: "contained" \| "full" }` | Placed in `homeSections` like any other section. `name` is a key of `customSections`. |
| `apps/storefront/src/config/custom-sections.ts` | `export const customSections: CustomSectionRegistry` | FORK-OWNED, empty upstream, never edited by upstream after creation. Maps names to components in the fork's new files. |
| `CustomSectionRegistry` (`lib/custom-sections.ts`) | `Readonly<Record<string, CustomSectionComponent>>` | Own keys only (a name such as `toString` does not resolve). |
| `CustomSectionComponent` / `CustomSectionProps` | `(props: { id: string; headingId: string; locale: Locale; t: Translator; isFirst: boolean; width: "contained" \| "full" }) => ReactNode` | A SERVER component (it may be `async`); never a `'use client'` file (`client-boundary.spec.ts`; a client reference registered directly throws on render). It gets this plain view model only, never an API object. `headingId` = `<id>-title` for its heading (`aria-labelledby`); its heading is an `h2` (the page's `h1` is the first hero, or a visually hidden one). `t` with keys of the fork's `custom.` namespace (`src/messages-extra/{uk,en}.json`). `isFirst`: above the fold, load pictures eagerly. `width`: with `full` the component draws its own surface with token classes and keeps its content readable (for example inside `Container`). Return `null` to show nothing. An interactive part is a client component the server component renders with plain, translated props. |
| `resolveCustomSection(section, registry)` | `=> CustomSectionComponent \| null` | Unknown name: throws in development and tests (`next dev` shows it); in production `console.error` once per name and server process, and the section is left out while the rest of the page renders. Never silent. |

Why an unknown custom section fails while an unknown card kind falls back (`resolveCard`, `card-registry.md`): an unknown card kind
has an obvious stand-in (the `grid` card shows the same products), so the shopper loses nothing. An unknown custom section has none:
showing anything else would be content nobody configured, so development stops and production leaves the section out. A fork-proof
spec (`components/home-config.spec.ts`) checks the real `config/home.ts` against the real registry, so a typo fails `pnpm test` too.

Errors: a custom section that THROWS while rendering takes the whole home page down to the route's error page (there is no error
boundary per section: a server component cannot catch a sibling's error without a client boundary, and the data sections' error view
`SectionError` covers failed API reads only). A custom section that reads data handles its own failure (renders `null` or a message).

First HTML (ADR 0048): a custom section renders in place, with no `Suspense` boundary and no loading view of its own. Data a custom
section reads itself must be fast and cached: an `async` custom section delays the whole home page (the route's existing loading
view stays meanwhile).

Not contract: the markup and classes of the frames, the default home composition, the built-in sections' markup.

## Hero decoration and section reveal (2026-11-14, WS-D)

Additive/minor: every new field is optional. Omitting `decoration` and `reveal` preserves the previous markup byte for byte;
the template's default composition opts in only to the hero `popIn` (since the 2026-12-10 cleanup it sets no blob, sticker, highlight or reveal). No API, DB, feature flag or client script is added.

| Field | Shape | Behaviour |
|---|---|---|
| `HeroSection.decoration` | `HeroDecoration`, optional | Renders `Hero` of `@fluxkit/ui` with the highlighted ReactNode title, section data attributes, `mediaClassName` and ornament slot; markup, grid, heading roles and picture priority stay unchanged. Omitted: unchanged `Hero`. |
| `decoration.blob` | `boolean`, optional | Soft accent shape behind `image`; ignored without an image. Decorative, `aria-hidden`. |
| `decoration.sticker` | `{ textKey: string }`, optional | Short translated circular SVG text, decorative (`aria-hidden`), unique textPath id derived from the section id. |
| `decoration.highlightKey` | `string`, optional | Translated phrase found exactly in the translated headline; only the first occurrence is wrapped in a marker span. Missing or empty phrase: plain headline, warning outside production only. The span remains accessible heading text. |
| `decoration.popIn` | `boolean`, optional | Stagger heading, subline, action and picture on first paint. Picture animates transform only, never opacity (LCP). |
| `reveal` on every section kind, including `custom` | `"fade-up" \| "pop-in"`, optional | `HOME_SECTION_REVEALS` lists values; `checkHomeSections` rejects unknown values. A div with `data-home-reveal` surrounds the section, including its streamed skeleton; empty output leaves no gap. Omitted: no wrapper. |

The default hero uses `popIn` only; no default section sets `reveal` (the default composition is not contract). Both shared-container
and per-section-frame layouts support them. Scroll effects use CSS view timelines in the entry phase; unsupported browsers show
all content without hiding it. All animations live inside `prefers-reduced-motion: no-preference`; reduced motion leaves the static
shapes and full marker. Durations/easings use existing motion tokens, colours use existing colour tokens. No scroll listeners.
While a section is entering (and below the viewport) its reveal animates `transform`, so it is the containing block of a
`position: fixed` descendant; put overlays (drawers, toasts, popovers) in the top layer or outside the section. Once entered, no
animation effect stays on it (fill mode `backwards`).

Texts live under `home.hero.*` in both locale home message files. Default titles stay `Welcome` / `Ласкаво просимо`; highlight
phrases are `Welcome` / `просимо`; `home.hero.sticker` and `home.hero.highlight` stay as demo strings for forks that opt in. Forks retune or remove the options in `config/home.ts`.

2026-11-14 additive/minor: UI `Hero` accepts a phrasing-only `ReactNode` title, section `data-*` attributes, `mediaClassName` and an `aria-hidden` ornament slot; the decorated home reuses it with unchanged markup.
