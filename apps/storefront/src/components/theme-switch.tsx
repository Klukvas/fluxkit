"use client";

import { usePathname } from "next/navigation";
import { useRef, type MouseEvent } from "react";
import { themeCookie, type ThemeChoice } from "../lib/theme-mode";
import { MoonIcon, SunIcon } from "./icons";

export interface ThemeSwitchLabels {
  /** Name of the button shown in the light theme: what a click does ("Switch to dark theme"). */
  toDark: string;
  /** Name of the button shown in the dark theme ("Switch to light theme"). */
  toLight: string;
}

/**
 * The look of the toggle: `icon`, the bare sun or moon of the header's `theme` control; `row`, the icon and its name as a 44 px
 * row (the phone menu's panel and the footer's `themeSwitch` block). One class per element either way: the toggle is part of
 * every page's first HTML.
 */
export type ThemeSwitchVariant = "icon" | "row";

const BUTTON_CLASS = { icon: "fk-header-button", row: "fk-theme-row" } as const;

/**
 * The theme toggle (plan 2026-12-03-theme-toggle.md): one button that shows the theme in use, a sun in the light theme and a
 * moon in the dark one, and switches to the other theme on a click. There are two buttons in the markup and CSS shows one
 * (`.fk-light-only` / `.fk-dark-only`, `app/globals.css`): the server cannot know a first visit's device theme
 * (`data-theme="system"`), the CSS can, so the right button is there before any script. The hidden one is `display: none`,
 * out of the tab order and of the accessibility tree. Each is named by what a click does, so it carries no `aria-pressed`.
 *
 * Without a script it is a plain form: the browser posts the button's value to `/theme` (`app/theme/route.ts`), which stores it
 * and sends the shopper back to this path. With a script the choice applies in place: the cookie is written here (one of the two
 * places in the storefront that write a cookie, guarded by a spec), `<html data-theme>` changes at once and the focus moves to
 * the button that is now shown. Every copy of the toggle on the page follows by CSS alone.
 */
export function ThemeSwitch({
  labels,
  variant,
  className,
}: {
  labels: ThemeSwitchLabels;
  variant: ThemeSwitchVariant;
  /** Classes of the form (placement, e.g. `max-sm:hidden`). */
  className?: string;
}) {
  const pathname = usePathname();
  const toDark = useRef<HTMLButtonElement>(null);
  const toLight = useRef<HTMLButtonElement>(null);
  const buttonClass = BUTTON_CLASS[variant];

  function choose(event: MouseEvent<HTMLButtonElement>, next: ThemeChoice) {
    event.preventDefault();
    document.cookie = themeCookie(next, { secure: window.location.protocol === "https:" });
    document.documentElement.setAttribute("data-theme", next);
    (next === "dark" ? toLight : toDark).current?.focus();
  }

  return (
    <form method="post" action="/theme" className={className}>
      <input type="hidden" name="return" value={pathname} />
      <button
        ref={toDark}
        type="submit"
        name="mode"
        value="dark"
        aria-label={variant === "icon" ? labels.toDark : undefined}
        onClick={(event) => choose(event, "dark")}
        className={`${buttonClass} fk-light-only`}
      >
        <SunIcon />
        {variant === "row" ? labels.toDark : null}
      </button>
      <button
        ref={toLight}
        type="submit"
        name="mode"
        value="light"
        aria-label={variant === "icon" ? labels.toLight : undefined}
        onClick={(event) => choose(event, "light")}
        className={`${buttonClass} fk-dark-only`}
      >
        <MoonIcon />
        {variant === "row" ? labels.toLight : null}
      </button>
    </form>
  );
}
