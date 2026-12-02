/**
 * Heisenberg Ice's web fonts: Montserrat headings and Golos Text body. FORK-OWNED: upstream never edits this file after
 * creating it (plan 2026-11-08-design-changeability.md, principle 6). Provenance and licences: fonts/README.md.
 *
 * `next/font/local` loads the shop's faces here (`fonts.spec.ts` reads this as text). Each `.variable` class goes on `<html>` once by the root
 * layout, so the light rule in packages/theme/src/brand-overrides.css can name it through the font tokens.
 */
import localFont from "next/font/local";

/** What the layout needs of a `next/font/local` result: its `variable` class. */
export interface ShopFont {
  readonly variable: string;
}

// Like Rubik: `swap` without preload failed the e2e `first-html` layout-shift check; `optional` keeps the first-paint fallback.
const montserrat = localFont({
  src: [{ path: "./fonts/montserrat/montserrat-wght.woff2", weight: "100 900", style: "normal" }],
  variable: "--font-heading-face",
  display: "optional",
  preload: false,
  adjustFontFallback: "Arial",
});

const golosText = localFont({
  src: [{ path: "./fonts/golos-text/golos-text-wght.woff2", weight: "400 900", style: "normal" }],
  variable: "--font-body-face",
  display: "optional",
  preload: false,
  adjustFontFallback: "Arial",
});

export const fonts: readonly ShopFont[] = [montserrat, golosText];
