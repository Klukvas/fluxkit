/** Visible keyboard focus from the ring token. An outline (not box-shadow) so it survives forced-colors mode. */
export const focusRing =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * Shared look of form controls that hold text. The invalid state follows aria-invalid, so it cannot drift from it. Placeholders
 * are `muted-foreground` (a guarded AA pair): the browser default, the text colour at 50 %, fell below 4.5:1 (colour review C8).
 */
export const controlBase =
  "min-h-11 w-full rounded-control border-frame border-border-input bg-background px-3 py-2 text-foreground placeholder:text-muted-foreground disabled:opacity-50 aria-invalid:border-danger";

/**
 * Text roles of the design kit (review D-19): one class string per role, so a redesign changes a heading style in one place.
 * Sizes come from the type-scale tokens (`--fk-font-size-*`), colours from the colour tokens. Every heading (and legend) of
 * `@fluxkit/ui` and the storefront starts from a role (`design-guard.spec.ts`); a call site adds layout or focus classes only.
 * `font-display` (`--fk-font-display`, the body stack by default) is on `displayTitle`, `pageTitle` and `sectionTitle` only: a decorative face
 * in small titles hurts legibility. Weights come from three tokens: `weight-display` (`--fk-font-weight-display`, the hero
 * heading), `weight-title` (`--fk-font-weight-title`, page titles) and `weight-heading` (`--fk-font-weight-heading`, every
 * smaller heading); the card title keeps `font-medium`.
 */
export const textStyles = {
  /** The hero banner heading; the display weight (heavy by default), with line height from the scale tokens (no leading class). */
  displayTitle: "font-display text-3xl weight-display tracking-tight text-foreground",
  /** The page's `h1`. */
  pageTitle: "font-display text-3xl weight-title text-foreground",
  /** A smaller page `h1`: status pages (error, not found) and the order page (which adds `sm:text-3xl`). */
  pageTitleCompact: "text-2xl weight-title text-foreground",
  /** A section heading inside a page (`h2`), also a form section's `legend`. */
  sectionTitle: "font-display text-xl weight-heading text-foreground",
  /** A smaller heading inside a section or card (`h2`/`h3`). */
  subsectionTitle: "text-lg weight-heading text-foreground",
  /** A heading in body size: a line item, a short list, a field group's `legend`. */
  itemTitle: "weight-heading text-foreground",
  /** The product name on a card (the card adds its own line clamp). */
  cardTitle: "font-medium text-foreground",
  /** The title of a dialog or of another surface that sets its own text colour (a toned banner card): no colour here. */
  dialogTitle: "text-lg weight-heading",
  /** A small muted heading over a group of navigation links (`SideNav`). */
  navGroupTitle: "text-sm weight-heading text-muted-foreground",
  /** Secondary information next to content: hints, meta lines. */
  meta: "text-sm text-muted-foreground",
} as const;
