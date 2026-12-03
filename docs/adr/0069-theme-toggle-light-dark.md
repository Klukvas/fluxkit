# ADR 0069: Theme toggle with two choices, light and dark

- **Status:** Accepted by the owner, 2026-12-03 (plan `docs/plans/2026-12-03-theme-toggle.md`; the owner chose "a first visit follows the device").
- **Supersedes in part:** [ADR 0045](0045-storefront-theme-preference-cookie.md) decision 1 (the cookie's values) and decision 3 (the writers are the
  footer switch). Everything else of ADR 0045 stands: the server renders `<html data-theme>` from the cookie, no inline script, `showToggle: false`
  turns it off.

## Context

- The storefront's theme switch was a disclosure in the header (and a copy in the phone menu) with three `aria-pressed` buttons: Light, Dark, System.
  The owner wants one button that shows the theme in use (sun in light, moon in dark) and switches to the other on a click, and no "system" choice.
- The server cannot know a device's colour scheme on a first visit. `data-theme="system"` lets CSS decide it (`tokens.css`, every shop's
  `brand-overrides.css`, the client overlay), so the first paint is right with no script and no flash.

## Decision

1. **Choices:** the shopper chooses `light` or `dark`. The `fluxkit_theme` cookie holds only these two values; `POST /theme` refuses any other
   value, `system` included, with `400`. Type `ThemeChoice` in `apps/storefront/src/lib/theme-mode.ts`.
2. **First visit:** with nothing stored the page renders the configured `defaultMode` (`system` in the template), so it follows the device by
   CSS until the shopper clicks. `system` stays a page state of `data-theme` and a value of `ThemeMode` in `@fluxkit/theme`, never a choice.
   `tokens.css`, the brand-overrides contract and the client overlays are unchanged.
3. **Old cookies:** a stored `system` (or any unknown value) reads as nothing stored: the page follows the device, the next click overwrites it.
4. **The toggle** (`components/theme-switch.tsx`): one form with two submit buttons, the sun (`value="dark"`, shown in light) and the moon
   (`value="light"`, shown in dark). CSS shows exactly one (`.fk-light-only` / `.fk-dark-only`, hide-only rules that also resolve the device
   state), so the right button is in the first HTML; the hidden one is `display: none`, out of the tab order and the accessibility tree. Each
   is named by what a click does (`theme.toDark`, `theme.toLight`) and has no `aria-pressed`: a name that changes with the state and a pressed
   state would contradict each other. With a script a click writes the cookie, sets `data-theme` and moves the focus to the button now shown.
   The header's `theme` control is the icon button; the phone menu panel and the footer's `themeSwitch` block show it as a row with the name.

## Consequences

- The message keys `theme.label`, `theme.light`, `theme.dark`, `theme.system` are removed; `theme.toDark` and `theme.toLight` are added (uk, en).
  A fork overriding the removed keys drops those overrides (`docs/migrations/2026-12-03-storefront-theme-toggle.md`).
- The cookie statement's purpose text names two values. The cookie, its name and its legal reading (ADR 0045, lawyer confirmation open) are
  unchanged.
- A shop that never wants device following sets `defaultMode: "light"` (or `"dark"`) as before.
