import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { activate, hasTouch, reachable, target44 } from "./mobile.ts";
import { insideViewport, noOverflow } from "./public-ui.ts";
import { message, type SmokeLocale } from "./messages.ts";

export async function openSearch(page: Page, locale: SmokeLocale): Promise<Locator> {
  // Native GET submission replaces the document; streamed unstyled inputs can look visible briefly.
  await page.waitForLoadState("load");
  const header = page.getByRole("banner");
  const input = header.getByRole("combobox", {
    name: message(locale, "searchBox.input"),
    exact: true,
  });
  if (!(await input.isVisible()))
    await activate(header.getByRole("link", { name: message(locale, "nav.search"), exact: true }));
  await expect(input).toBeVisible();
  return input;
}

export async function openLocale(page: Page, locale: SmokeLocale): Promise<void> {
  const header = page.getByRole("banner");
  const language = header.getByRole("button", {
    name: message(locale, "locale.switcher.current", {
      name: message(locale, `locale.name.${locale}`),
    }),
    exact: true,
  });
  await activate(
    (await hasTouch(page)) || !(await language.isVisible())
      ? header.getByRole("button", { name: message(locale, "nav.menu"), exact: true })
      : language,
  );
}

export async function closeCart(page: Page, locale: SmokeLocale): Promise<void> {
  const close = page
    .getByRole("dialog")
    .getByRole("button", { name: message(locale, "cart.drawer.close"), exact: true })
    .last();
  await target44(close);
  await activate(close);
  await expect(page.getByRole("dialog")).toBeHidden();
}

export async function touchNavigation(page: Page): Promise<void> {
  const header = page.getByRole("banner");
  const menu = header.getByRole("button", { name: message("uk", "nav.menu"), exact: true });
  await target44(menu);
  await activate(menu);
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await insideViewport(page.locator("header details[open] > div").first());
  await activate(menu);
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await openSearch(page, "uk");
  const toggle = header.getByRole("link", { name: message("uk", "nav.search"), exact: true });
  await activate(toggle);
  await expect(header.getByRole("combobox")).toBeHidden();
  const trigger = page.getByRole("link", {
    name: message("uk", "search.filters.title"),
    exact: true,
  });
  const sheet = page.getByRole("dialog", {
    name: message("uk", "search.filters.title"),
    exact: true,
  });
  await activate(trigger);
  await insideViewport(sheet);
  const close = sheet.getByRole("button", {
    name: message("uk", "search.filters.close"),
    exact: true,
  });
  await target44(close);
  await activate(close);
  await expect(sheet).toBeHidden();
  await activate(trigger);
  const category = sheet.getByRole("group", {
    name: message("uk", "search.facet.category"),
    exact: true,
  });
  const disclosure = category.locator("xpath=ancestor::details[1]");
  if ((await disclosure.getAttribute("open")) === null)
    await activate(disclosure.locator("summary"));
  const checkbox = category.getByRole("checkbox").first();
  const value = await checkbox.getAttribute("value");
  await activate(checkbox.locator("xpath=ancestor::label[1]"));
  await expect(checkbox).toBeChecked();
  const apply = sheet.getByRole("button", {
    name: message("uk", "search.filters.apply"),
    exact: true,
  });
  await target44(apply);
  await reachable(apply);
  await activate(apply);
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(
    (url) => value !== null && url.searchParams.getAll("f").includes(value),
  );
  await noOverflow(page);
}

export async function submitSearch(input: Locator, locale: SmokeLocale): Promise<void> {
  const page = input.page();
  if (!(await hasTouch(page))) return input.press("Enter");
  const before = new URL(page.url());
  await Promise.all([
    page.waitForURL((url) => url.pathname !== before.pathname || url.search !== before.search),
    activate(
      input
        .locator("xpath=ancestor::form[1]")
        .getByRole("button", { name: message(locale, "searchBox.submit"), exact: true }),
    ),
  ]);
  // SearchBoxView submits a native GET: the new document starts with its mobile row closed.
  // Wait for its stylesheet before deciding whether to reopen it for another query.
  await page.waitForLoadState("load");
  await expect(input).toBeHidden();
}
