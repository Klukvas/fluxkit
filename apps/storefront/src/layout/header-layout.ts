/**
 * The header as data (plan 2026-11-08-design-changeability.md, L3; contract `docs/contracts/header-footer.md`): the types of
 * the fork-owned `config/header.ts`, the pure view `components/site-header.tsx` renders, and the checks its spec runs. Only
 * what needs no change of the header's CSS structure is configurable: which blocks, in which order (with `controls` last), the
 * order of the controls, the number of categories, the links after them and how the navigation shows from `xl` (an inline
 * row or a "Categories" picker, since round 4). A centred header, a second row or an announcement
 * bar is a code edit of `site-header.tsx`.
 */
import type { Locale, Translator } from "@fluxkit/ui";
import { isPlainStorefrontPath, localizedHref } from "../lib/locale-path";
import type { NavigationLink } from "./navigation";

/**
 * A top-level category as the header links it (`lib/navigation-categories.ts`), with its direct children from the same
 * `GET /store/categories` tree (only the `picker` display shows them).
 */
export interface NavigationCategory {
  slug: string;
  name: string;
  children?: readonly NavigationCategory[];
}

/**
 * The parts of the header row. `menu` is the navigation below `xl` (a disclosure button), `navigation` the same links inline
 * from `xl`: the two go together. `logo` is the link to the home page (required). `search` shows only when the shop has
 * search on (`GET /store/config`). `controls` is the group at the end of the row (`.fk-header-end`, pushed to the end by
 * `ms-auto`, its dropdowns open towards the start), holding the `controls` in their order: it must be the LAST block.
 */
export type HeaderBlockName = "menu" | "logo" | "navigation" | "search" | "controls";

/**
 * The client islands of the controls group: the language list, the theme menu (Light / Dark / System, only while `showToggle`
 * of `config/theme.ts` is true), the cart icon with its count, the account menu. Below `sm` language and theme move into the
 * menu's panel when the header renders a menu, so a phone's row keeps room for the logo.
 */
export type HeaderControlName = "language" | "theme" | "cart" | "account";

/**
 * How the `navigation` block shows from `xl`: `row`, the links inline in the header row (scrolling sideways when they do not
 * fit); `picker`, a "Categories" button whose panel lists the top-level categories with their children in columns, then the
 * links. Below `xl` both use the `menu` block (the menu button with the flat list). Each block shows at its own place in
 * `blocks`, so the order on screen, the reading order and the Tab order agree at every width (owner's decision 2026-11-15,
 * `docs/plans/2026-11-15-header-categories-position.md`).
 */
export type HeaderNavigationDisplay = "row" | "picker";

export interface HeaderConfig {
  /** The blocks of the header row, in order; a block that is not listed is not rendered. Each at most once. */
  blocks: readonly HeaderBlockName[];
  /** The controls of the `controls` block, in order; each at most once; not empty while `controls` is listed. */
  controls: readonly HeaderControlName[];
  navigation: {
    /** `row` (also when omitted) or `picker`, see `HeaderNavigationDisplay`. */
    display?: HeaderNavigationDisplay;
    /** Most top-level categories in the navigation, 0 to `HEADER_CATEGORY_LIMIT_MAX`; the rest are reachable through the catalog. */
    categoryLimit: number;
    /** Links after the categories: a message key and a storefront path without the locale (`localizedHref` adds it). */
    links: readonly NavigationLink[];
  };
}

/** The upper bound of `categoryLimit`: the inline row scrolls, but every link is in each page's first HTML twice. */
export const HEADER_CATEGORY_LIMIT_MAX = 12;

/**
 * Most children shown under one category in the `picker` panel: every link is in each page's first HTML, and the category's
 * own page lists all of them. Not configurable.
 */
export const HEADER_CATEGORY_CHILDREN_MAX = 8;

/** A resolved navigation link: a unique React key, the localized target, the label. */
export interface HeaderLink {
  key: string;
  href: string;
  label: string;
}

/** A category of the `picker` panel: its link and the links of its children (at most `HEADER_CATEGORY_CHILDREN_MAX`). */
export interface HeaderCategoryLink extends HeaderLink {
  children: readonly HeaderLink[];
}

/** The side of its button a dropdown panel is aligned with (`HeaderDisclosure`). */
export type PanelAlign = "start" | "end";

/**
 * `withTheme` on `menu`: the panel also holds the theme switch below `sm`, where the `theme` control is hidden; `themeInMenu`
 * on `controls` says the same from the control's side. `withLanguage` / `languageInMenu` do the same for the language list.
 * `picker` is the `navigation` block in `picker` mode (from `xl` only, so language and theme show next to it).
 */
export type HeaderBlockView =
  | {
      kind: "menu";
      links: readonly HeaderLink[];
      align: PanelAlign;
      withTheme: boolean;
      withLanguage: boolean;
    }
  | {
      kind: "picker";
      categories: readonly HeaderCategoryLink[];
      links: readonly HeaderLink[];
      align: PanelAlign;
    }
  | { kind: "logo" }
  | { kind: "navigation"; links: readonly HeaderLink[] }
  | { kind: "search" }
  | {
      kind: "controls";
      controls: readonly HeaderControlName[];
      themeInMenu: boolean;
      languageInMenu: boolean;
    };

/**
 * Where the menu's panel (`w-max min-w-48`, absolutely placed under its button) opens. Below `lg` the logo grows
 * (`max-lg:grow`), so every block after it packs at the END of the row and `navigation` is hidden below `xl`: the button's
 * place on a phone depends on what follows it, not on its index. Two shapes only, measured in Chromium at 320, 360 and 390 px,
 * left-to-right and right-to-left, with every control set and the search box on and off (zero overflow):
 * - `menu` before `logo` with nothing before it that shows on a phone (only `navigation` may precede it): the button is the
 *   first thing in the row, the panel opens towards the end (`start`, the default);
 * - `menu` after `logo` with nothing after it that shows on a phone (only `navigation` may follow, and no `controls` at all):
 *   the button is the last thing in the row, the panel opens towards the start (`end`).
 * Every other order is refused by `headerConfigProblems`: its panel was measured past an edge of the screen (a search icon
 * before the button moved it 52 px in, enough for a long category name at 360 px).
 */
export function menuPanelAlign(config: HeaderConfig): PanelAlign {
  return config.blocks.indexOf("menu") < config.blocks.indexOf("logo") ? "start" : "end";
}

/**
 * Which edge of the header row the `picker` panel (`w-3xl`) is aligned with: from `xl` the row is the panel's containing block
 * (`.fk-picker-panel` in `app/globals.css`), so the panel stays inside the row whatever comes before the button (a wide logo
 * included). The search box grows (`lg:flex-1`) and `controls` sits at the end (`ms-auto`), so a picker after a shown search box
 * is at the end of the row and its panel takes the row's end edge (`end`); anywhere else the picker packs at the start and the
 * panel takes the start edge (`start`), each the edge nearer the button. Checked in a browser at 1280 px for the default order
 * (`e2e/tests/header-footer-round-4.e2e.ts`).
 */
export function pickerPanelAlign(
  blocks: readonly HeaderBlockName[],
  searchShown: boolean,
): PanelAlign {
  return searchShown &&
    blocks.indexOf("search") !== -1 &&
    blocks.indexOf("search") < blocks.indexOf("navigation")
    ? "end"
    : "start";
}

/** Whether the menu's place is one of the two measured shapes (see `menuPanelAlign`); true without a menu. */
export function isSupportedMenuPlace(blocks: readonly HeaderBlockName[]): boolean {
  const menu = blocks.indexOf("menu");
  if (menu === -1) return true;
  const hiddenOnPhone = (block: HeaderBlockName) => block === "navigation";
  if (menu < blocks.indexOf("logo")) return blocks.slice(0, menu).every(hiddenOnPhone);
  return !blocks.includes("controls") && blocks.slice(menu + 1).every(hiddenOnPhone);
}

/** Whether the header lists the `theme` control (`controls` block and control): the footer may then leave its switch out. */
export function headerHasThemeControl(config: Pick<HeaderConfig, "blocks" | "controls">): boolean {
  return config.blocks.includes("controls") && config.controls.includes("theme");
}

function categoryLink(locale: Locale, category: NavigationCategory): HeaderLink {
  return {
    key: `c:${category.slug}`,
    href: localizedHref(locale, `/c/${encodeURIComponent(category.slug)}`),
    label: category.name,
  };
}

function pickerCategory(locale: Locale, category: NavigationCategory): HeaderCategoryLink {
  return {
    ...categoryLink(locale, category),
    children: (category.children ?? [])
      .slice(0, HEADER_CATEGORY_CHILDREN_MAX)
      .map((child) => categoryLink(locale, child)),
  };
}

/**
 * The header's blocks as `SiteHeader` renders them, in config order. Left out: `search` when the shop has no search, `menu`
 * and `navigation` when there is no link at all (no empty landmark), the `theme` control while `showThemeSwitch` (`showToggle` of `config/theme.ts`) is false, and `controls` when
 * nothing is left in it. `categories` is `null` when the API could not be read: the configured links still show.
 * `featureLinks` are the header links of the enabled feature slices (`features/registry.ts`, `docs/contracts/header-footer.md`):
 * appended after `navigation.links` wherever those show, a path the config already links left out; none, and the view is
 * exactly the config's. A config
 * with a structural problem throws here (`assertHeaderConfig`), so a fork that skipped the tests still fails loudly on the
 * first page instead of rendering a broken header.
 */
export function headerView(
  config: HeaderConfig,
  input: {
    locale: Locale;
    t: Translator;
    categories: readonly NavigationCategory[] | null;
    searchEnabled: boolean;
    showThemeSwitch: boolean;
    /** The header links of the enabled feature slices; none when left out. */
    featureLinks?: readonly NavigationLink[];
  },
): HeaderBlockView[] {
  assertHeaderConfig(config);
  const { locale, t } = input;
  const shownCategories = (input.categories ?? []).slice(0, config.navigation.categoryLimit);
  const configuredLinks: HeaderLink[] = appendFeatureLinks(
    config.navigation.links,
    input.featureLinks ?? [],
  ).map((link) => ({
    key: link.href,
    href: localizedHref(locale, link.href),
    label: t(link.labelKey),
  }));
  const links: HeaderLink[] = [
    ...shownCategories.map((category) => categoryLink(locale, category)),
    ...configuredLinks,
  ];
  const isPicker = config.navigation.display === "picker";
  const controls = config.controls.filter(
    (control) => control !== "theme" || input.showThemeSwitch,
  );
  const hasMenu = config.blocks.includes("menu") && links.length > 0;
  const themeInMenu = hasMenu && config.blocks.includes("controls") && controls.includes("theme");
  const languageInMenu =
    hasMenu && config.blocks.includes("controls") && controls.includes("language");
  const align = menuPanelAlign(config);
  const blocks: HeaderBlockView[] = [];
  for (const name of config.blocks) {
    switch (name) {
      case "menu":
        if (hasMenu) {
          blocks.push({
            kind: "menu",
            links,
            align,
            withTheme: themeInMenu,
            withLanguage: languageInMenu,
          });
        }
        break;
      case "navigation":
        if (links.length === 0) break;
        blocks.push(
          isPicker
            ? {
                kind: "picker",
                categories: shownCategories.map((category) => pickerCategory(locale, category)),
                links: configuredLinks,
                align: pickerPanelAlign(config.blocks, input.searchEnabled),
              }
            : { kind: "navigation", links },
        );
        break;
      case "logo":
        blocks.push({ kind: "logo" });
        break;
      case "search":
        if (input.searchEnabled) blocks.push({ kind: "search" });
        break;
      case "controls":
        if (controls.length > 0)
          blocks.push({ kind: "controls", controls, themeInMenu, languageInMenu });
        break;
      default: {
        const unknown: never = name;
        throw new RangeError(`Unknown header block ${String(unknown)}`);
      }
    }
  }
  return blocks;
}

/**
 * `links` followed by the feature links whose path is not among them yet (a fork that links a feature's page itself keeps its
 * own entry, in its own place). Shared with the footer.
 */
export function appendFeatureLinks(
  links: readonly NavigationLink[],
  featureLinks: readonly NavigationLink[],
): readonly NavigationLink[] {
  if (featureLinks.length === 0) return links;
  const known = new Set(links.map((link) => link.href));
  const added: NavigationLink[] = [];
  for (const link of featureLinks) {
    if (known.has(link.href)) continue;
    known.add(link.href);
    added.push(link);
  }
  return [...links, ...added];
}

/** The values that occur more than once, each once (for one problem per repeated value). */
export function repeatedValues<T>(values: readonly T[]): T[] {
  return [...new Set(values.filter((value, index) => values.indexOf(value) !== index))];
}

/**
 * What is wrong with a header config (empty when nothing is): run by `layout/header-layout.spec.ts` on `config/header.ts`
 * with the message keys of each locale, and at render without them (`messageKeys` `null`: the translator already throws on
 * an unknown key).
 */
export function headerConfigProblems(
  config: HeaderConfig,
  messageKeys: ReadonlySet<string> | null,
): string[] {
  const problems: string[] = [];
  if (config.blocks.length === 0) problems.push("header lists no blocks");
  if (!config.blocks.includes("logo")) {
    problems.push('header block "logo" is required (the link to the home page)');
  }
  for (const block of repeatedValues(config.blocks)) {
    problems.push(`header block "${block}" is listed more than once`);
  }
  for (const control of repeatedValues(config.controls)) {
    problems.push(`header control "${control}" is listed more than once`);
  }
  if (config.blocks.includes("menu") !== config.blocks.includes("navigation")) {
    problems.push(
      'header blocks "menu" and "navigation" go together: the menu is the navigation below `xl`, the inline list from `xl`',
    );
  }
  if (config.blocks.includes("controls")) {
    if (config.controls.length === 0) {
      problems.push(
        'header block "controls" is listed but `controls` is empty: leave the block out instead',
      );
    }
    if (config.blocks.at(-1) !== "controls") {
      problems.push(
        'header block "controls" must be the last block (the row pushes it to the end and its dropdowns open towards the start)',
      );
    }
  }
  if (config.blocks.includes("logo") && !isSupportedMenuPlace(config.blocks)) {
    problems.push(
      'header block "menu" must be the first block shown on a phone (before "logo", preceded by nothing but "navigation") or the last one (after "logo", followed by nothing but "navigation", with no "controls"): elsewhere its dropdown opens past the edge of a phone screen',
    );
  }
  const limit = config.navigation.categoryLimit;
  if (!Number.isInteger(limit) || limit < 0 || limit > HEADER_CATEGORY_LIMIT_MAX) {
    problems.push(
      `header categoryLimit must be a whole number from 0 to ${String(HEADER_CATEGORY_LIMIT_MAX)}`,
    );
  }
  for (const link of config.navigation.links) {
    if (!isPlainStorefrontPath(link.href)) {
      problems.push(`header link "${link.href}" is not a plain storefront path`);
    }
    if (messageKeys !== null && !messageKeys.has(link.labelKey)) {
      problems.push(`header link "${link.href}": message key "${link.labelKey}" does not exist`);
    }
  }
  for (const href of repeatedValues(config.navigation.links.map((link) => link.href))) {
    problems.push(`header link "${href}" is listed more than once`);
  }
  return problems;
}

/** Throws with every structural problem of a header config (see `headerConfigProblems`). */
export function assertHeaderConfig(config: HeaderConfig): void {
  const problems = headerConfigProblems(config, null);
  if (problems.length > 0) {
    throw new Error(`config/header.ts is invalid: ${problems.join("; ")}`);
  }
}
