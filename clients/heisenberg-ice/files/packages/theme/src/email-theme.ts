/*
 * Email-safe design values (ADR 0031 decision 13 and 14). Mail clients do not support CSS variables, so mail templates
 * get resolved values for inline styles. Colors, fonts and radii are the storefront's EFFECTIVE light values: `tokens.css`
 * plus the fork-owned storefront overrides file (dark mode is not attempted in mail); `email-theme.spec.ts` fails when they
 * drift and names the literals to write here. Radii are in pixels (1rem = 16px): mail clients handle `rem` poorly. Spacing,
 * font sizes, line height and the content width exist for mail only and have no CSS token. Rebranding mail = the token
 * values plus this literal copy (and these mail-only values); never a template.
 * The shape is the `EmailTheme` interface of `@fluxkit/core` (template contract).
 */

function deepFreeze<T extends object>(value: T): T {
  for (const child of Object.values(value)) {
    if (typeof child === "object" && child !== null) {
      deepFreeze(child as object);
    }
  }
  return Object.freeze(value);
}

export const emailTheme = deepFreeze({
  color: {
    background: "#f4f8f5",
    foreground: "#0f2a1f",
    muted: "#e3efe7",
    mutedForeground: "#4b6357",
    border: "#c5d9cc",
    primary: "#1f7a4d",
    primaryForeground: "#ffffff",
    danger: "#b3261e",
    success: "#1b7047",
    warning: "#8a5a00",
  },
  font: {
    sans: "ui-sans-serif, system-ui, sans-serif",
    mono: "ui-monospace, monospace",
  },
  radius: { sm: "6px", md: "12px", lg: "24px" },
  space: { xs: "4px", sm: "8px", md: "16px", lg: "24px", xl: "32px" },
  fontSize: { small: "13px", body: "15px", heading: "20px" },
  lineHeight: "1.5",
  contentWidth: 600,
});

export type EmailThemeValues = typeof emailTheme;
