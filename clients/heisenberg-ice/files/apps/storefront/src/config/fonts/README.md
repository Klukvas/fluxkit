# Client fonts: Montserrat and Golos Text

Self-hosted heading and body faces for the Heisenberg Ice fork. Both come from `google/fonts` at commit `3be84ecb1cb6f259e6766badc72d86fcb28f5232`.

## Montserrat (headings)

- Source: `ofl/montserrat/Montserrat[wght].ttf` ([source](https://github.com/google/fonts/tree/3be84ecb1cb6f259e6766badc72d86fcb28f5232/ofl/montserrat)).
- Source TTF SHA-256: `0f7b311b2f3279e4eef9b2f968bcdbab6e28f4daeb1f049f4f278a902bcd82f7` (744936 bytes, 24 tables).
- Variable font, `wght` axis 100–900.
- [montserrat/montserrat-wght.woff2](montserrat/montserrat-wght.woff2) SHA-256: `2f782b9cea858521c5f7c5a7814bd701252ab8ed699b44c057a82086fbce4a49` (226700 bytes).
- Copyright 2024 The Montserrat.Git Project Authors (https://github.com/JulietaUla/Montserrat.git).
- Licence: SIL OFL 1.1, [montserrat/OFL.txt](montserrat/OFL.txt) next to the font; no Reserved Font Name.

## Golos Text (body)

- Source: `ofl/golostext/GolosText[wght].ttf` ([source](https://github.com/google/fonts/tree/3be84ecb1cb6f259e6766badc72d86fcb28f5232/ofl/golostext)).
- Source TTF SHA-256: `7beaf350d662e9304e61f0781d90ff340ed013c04b2e56607a160db444be2a4c` (180364 bytes, 22 tables).
- Variable font, `wght` axis 400–900.
- [golos-text/golos-text-wght.woff2](golos-text/golos-text-wght.woff2) SHA-256: `b47ec33afd3d10b207d28b9926f3906f9b77fa0503076680effc956d0a63ec4a` (80256 bytes).
- Copyright 2019 The Golos Text Project Authors (https://github.com/googlefonts/golos-text).
- Licence: SIL OFL 1.1, [golos-text/OFL.txt](golos-text/OFL.txt) next to the font; no Reserved Font Name.

## Conversion, approval and loading

- Same lossless WOFF2 method as the template's Rubik: null transforms including `glyf`/`loca` version 3, one brotli stream, Node `zlib` quality 11. No subsetting or instancing; font names stay Montserrat and Golos Text. Under the OFL a format change makes a Modified Version, still under the OFL.
- Orchestrator verification before wiring: every decoded table is byte-identical to its TTF (checked by the converter and independently parsed by fontTools); Chromium loads both at weights 400 and 800. Both include Cyrillic with Ґ Є І Ї ґ є і ї, U+2019, ₴ and U+2212.
- Owner approval 2026-12-01 for this fork: SIL OFL 1.1 font files unmodified or losslessly converted to WOFF2, font names unchanged, on the same terms as the template's Rubik; not code packages. OFL texts stay next to the files, and `pnpm notices` embeds each full text. Rubik's notice stays because its file still ships.
- Direction E (2026-12-20) declares the faces narrower than the files: `weight: "100 600"` for Montserrat and `"400 600"` for Golos Text in `../fonts.ts`. The files are unchanged (axes 100–900 and 400–900); the declared range only tells the browser which weights the face covers, so a request above 600 (a `font-bold` price or label) resolves to 600. The heading text roles do not rely on the cap: their weights are the theme tokens `--fk-font-weight-display`, `--fk-font-weight-title` (both 500) and `--fk-font-weight-heading` (600) in `brand-overrides.css`. Chromium renders 600 and 900 pixel-identical with these declarations (no synthetic bold). Widen the ranges to get the heavy weights back.
- `../fonts.ts` loads one variable face per family with `next/font/local`, `preload: false`, `adjustFontFallback: "Arial"` and `display: "optional"`. As with Rubik, `swap` without preload failed the e2e `first-html` layout-shift check; `optional` keeps the size-adjusted fallback for a cold first view and allows later pages to use cached faces. Unit tests read the module as text (no Next font transform in Vitest).
- The root layout attaches the variable classes once; the light rule of `packages/theme/src/brand-overrides.css` names `--font-heading-face` in `--fk-font-display` and `--font-body-face` in `--fk-font-sans`, followed by `ui-sans-serif, system-ui, sans-serif`. Neither token names `--font-template-sans`, so the template's Rubik is no longer downloaded (`preload: false`); its module and files stay untouched.
- Admin has no `next/font` and keeps those system stacks through `admin-overrides.css`. Mail also keeps the fallback stacks, without web fonts. Google Fonts CDN is blocked by the storefront CSP; no dependency is added.
