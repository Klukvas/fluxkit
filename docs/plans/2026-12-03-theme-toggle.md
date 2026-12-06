# Plan: theme toggle button, no "system" choice (2026-12-03)

Owner's request: the theme switch opens a dropdown (Light / Dark / System). Replace it with one button that shows the current theme
(sun in light, moon in dark) and switches to the other theme on a click. Drop the "system" choice.

Status: approved by the owner 2026-12-03 (first visit follows the device); implemented, ADR 0071. Public contracts touched: `header-footer.md`, `theme-tokens.md`, `branding.md`; ADR 0045 in part.

## What exists (searched)

- One switch component, `apps/storefront/src/components/theme-switch.tsx`, used three times: the header's `theme` control (a `<details>`
  disclosure whose panel holds three `aria-pressed` buttons), its copy in the phone menu panel below `sm`, and the footer's optional
  `themeSwitch` block (not in the round 4 default footer).
- Storage: cookie `fluxkit_theme` (`light`, `dark`, `system`), read on the server by the root layout, which renders `<html data-theme>`
  (ADR 0045). No pre-hydration script and no `localStorage`; without a script the switch posts to `POST /theme` (`lib/theme-route.ts`).
- `system` is a CSS state: `@media (prefers-color-scheme: dark) { [data-theme="system"] { ... } }` in `tokens.css`, the same block in every
  shop's `brand-overrides.css` (contract, also in `clients/heisenberg-ice`), logo and sun/moon icon rules in `globals.css`, two
  `theme-color` tags in `lib/brand.ts`.
- The admin has no switch (`data-theme="light"` fixed; the banner preview has its own light/dark preview toggle). Not touched.

## Decisions

1. **First visit (nothing stored)**: follows the device, as today: the server renders the page state `data-theme="system"` and CSS
   resolves it, so the first paint is right without a script. This page state stays in `tokens.css` and `brand-overrides.css` unchanged, so
   no shop's overrides and no client overlay break. It is no longer a choice: nothing writes it and the switch never offers it.
2. **Stored values**: the cookie holds `light` or `dark` only. A stored `system` (or any other value) reads as "nothing stored", so the
   page follows the device (the resolved theme); the next click overwrites it. `POST /theme` with `mode=system` answers `400`.
3. **Types**: storefront `ThemeChoice = "light" | "dark"` for the cookie, the switch and the route. `@fluxkit/theme`'s `ThemeMode` keeps
   `system` because it names the CSS page states (`data-theme`), not choices. `config/theme.ts` `defaultMode` keeps `system` as "follow the
   device on a first visit" (the template default), `light`/`dark` fix it.
4. **The button**: one `<form method="post" action="/theme">` with two submit buttons, `value="dark"` (sun icon, shown in the light theme)
   and `value="light"` (moon icon, shown in the dark theme). CSS (`.fk-light-only` / `.fk-dark-only`, which already resolve the device
   state) shows exactly one, so the right icon is in the first HTML, also on a first visit, and the hidden one is out of the tab order and
   the accessibility tree. With a script a click applies in place (cookie, `data-theme`) and moves the focus to the now visible button.
   Accessible name = what a click does: `theme.toDark` "Switch to dark theme" / "Увімкнути темну тему", `theme.toLight` "Switch to light
   theme" / "Увімкнути світлу тему". No `aria-pressed`: with a name that changes with the state it would contradict the name (WAI-ARIA
   APG toggle button); the name is the equivalent. Native `<button>`: Tab, Enter and Space work.
5. **Placements**: header `theme` control = the icon button (no disclosure). Phone menu panel below `sm` = the same button as a full-width
   row with icon and the visible action text. Footer `themeSwitch` block = the same row look. Tokens only.
6. **Removed**: the `theme.system`, `theme.light`, `theme.dark` strings (uk, en) and the three-button group; `theme.label` stays only if still
   used.

## Files

- `apps/storefront/src/components/theme-switch.tsx`, `site-header.tsx`, `site-footer.tsx`, `app/globals.css` (switch classes).
- `apps/storefront/src/lib/theme-mode.ts`, `theme-route.ts`, `app/[locale]/layout.tsx`, `config/theme.ts` (doc comment), messages `uk`/`en`.
- Specs: `theme-mode.spec.ts`, `theme-route.spec.ts`, `shell.spec.tsx`, header/footer default snapshots, source guards as needed.
- E2E: `design-b.e2e.ts`, `header-footer-round-4.e2e.ts`; visual exceptions for the changed header and phone menu.
- Docs: new ADR superseding ADR 0045 decision 1 in part (cookie values), `docs/contracts/header-footer.md`, `theme-tokens.md`
  (mode table wording), `branding.md` if wording changes, `CHANGELOG.md`, `docs/HANDOFF.md`, `docs/files/storefront.md`.

## Not chosen

- Remove the `system` CSS state too: a first visit would always be light (dark-device shoppers see light first), and every
  `brand-overrides.css` (and the Heisenberg Ice overlay) would have to drop its third block: a breaking theme-tokens change (major).
- A pre-paint inline script reading `prefers-color-scheme`: needs a CSP nonce or hash (ADR 0045 context).

## Verification

`pnpm lint`, `pnpm typecheck`, storefront and theme unit tests, the two e2e specs, the visual comparison; the toggle checked in a browser
in both themes, on a first visit with a dark device, without a script, and at phone width.
