# Fork note: the theme switch is a light/dark toggle (2026-12-03)

Plan `docs/plans/2026-12-03-theme-toggle.md`, ADR 0071. Storefront only. No API, schema, configuration variable, dependency or token change.
Contract `docs/contracts/header-footer.md` (`theme` control); CHANGELOG, "Storefront theme toggle".

## What changed

| Before | Now |
|---|---|
| Header `theme` control: a disclosure "Theme" with Light / Dark / System buttons (`aria-pressed`) | One icon button: sun in light, moon in dark, a click switches to the other theme; named "Switch to dark theme" / "Switch to light theme" |
| Phone menu panel and footer `themeSwitch` block: the same three buttons | The same toggle as a row with the icon and its name |
| Cookie `fluxkit_theme`: `light`, `dark` or `system` | `light` or `dark`; a stored `system` reads as nothing stored (the page follows the device) |
| Messages `theme.label`, `theme.light`, `theme.dark`, `theme.system` | `theme.toDark`, `theme.toLight` |

A first visit still follows the device (`defaultMode: "system"` in `config/theme.ts`, unchanged); `tokens.css` and `brand-overrides.css` keep
their `system` block.

## What a fork does

- **Message overrides** (`messages-overrides/*.json`): drop overrides of the four removed keys; override `theme.toDark` / `theme.toLight` instead.
- **Own CSS** on `.fk-theme-form`, `.fk-theme-group`, `.fk-theme-option`, `.fk-theme-menu`, `.fk-theme-menu-group` or `.fk-theme-item`: those
  classes are gone except `.fk-theme-form` (now the footer toggle's form); restyle `.fk-theme-row` (the row look) or `.fk-header-button`.
- **Own e2e specs** that open the "Theme" disclosure: click the button by its new name instead.
