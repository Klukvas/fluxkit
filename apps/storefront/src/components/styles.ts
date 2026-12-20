/**
 * Class strings the storefront shares between its own components. Tokens only (the design guard checks this folder).
 * `focusRing` repeats the one in `@fluxkit/ui` (not exported there); `linkButton` is the link twin of `Button` (a
 * navigation is an `<a>`, not a `<button>`).
 */
export const focusRing =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * One look for every radio choice of the checkout and the order page (delivery method, payment method, payment provider,
 * saved address): an outlined card, with an inset ink ring when chosen, with the focus ring around the card (UX plan 2026-12-09, lane D,
 * Q16). Add the alignment: `items-start` for several lines, `min-h-11 items-center` for one. `optionCardFrame` is the same
 * card without the pointer, for a card whose label is only a part of it (a payment method with its note).
 */
export const optionCardFrame =
  "flex gap-3 rounded-control border-frame border-foreground p-3 has-checked:ring-2 has-checked:ring-inset has-checked:ring-foreground has-disabled:cursor-not-allowed has-disabled:opacity-60 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring";

export const optionCard = `${optionCardFrame} cursor-pointer`;

/**
 * The radio inside an `optionCard`: drawn, as Chromium ignores a native radio's border colour (`border-border-input`); a
 * thick ink ring when chosen. Forced-colours mode gets the native radio back, as it paints no backgrounds.
 */
export const optionRadio =
  "size-5 shrink-0 cursor-pointer appearance-none rounded-full border-2 border-border-input bg-background checked:border-6 checked:border-foreground disabled:cursor-not-allowed forced-colors:appearance-auto";

export const linkButton = `inline-flex min-h-11 items-center justify-center rounded-control bg-primary px-4 py-2 font-medium text-primary-foreground hover:bg-primary-hover ${focusRing}`;

export const secondaryLinkButton = `inline-flex min-h-11 items-center justify-center rounded-control border-frame border-foreground bg-background px-4 py-2 font-medium text-foreground hover:bg-muted ${focusRing}`;

/**
 * A product card's purchase link (the "choose options" link, the add button's link before hydration): the twin of the
 * card's secondary button, the same size and look, so every card's action lines up in a grid. 44 px high everywhere.
 */
export const cardActionLink = `inline-flex min-h-11 w-full items-center justify-center rounded-control border-frame border-foreground bg-background px-4 py-2 text-sm font-medium text-foreground hover:bg-muted ${focusRing}`;
