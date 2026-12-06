import type { Locator, Page } from "@playwright/test";
import { E2E_ORIGIN } from "../support/env.ts";
import { SHOP_NAME } from "../support/shop-name.ts";
import { expect, test } from "../support/fixtures.ts";
import { tabTo, waitForHydration } from "../support/flows.ts";

/**
 * Storefront UI round 4, part A (plan `docs/plans/2026-11-13-storefront-ui-round-4.md`): the header's "Categories" picker and
 * `theme` toggle (the picker a native `<details>` disclosure: Tab, Enter, Escape with the focus back on the summary, an outside
 * click; the toggle one button, plan 2026-12-03-theme-toggle.md), the toggle inside the phone menu, the toggle's icon that
 * follows the resolved theme by CSS, and the footer columns.
 * The test fixture's categories: Clothing (Tops, Shirts), Tools, Digital goods.
 */

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

async function box(
  locator: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const value = await locator.boundingBox();
  if (value === null) throw new Error("no box");
  return value;
}

interface TabStop {
  name: string;
  x: number;
  y: number;
}

/**
 * The header's Tab stops from the top of the page, in order, with their place on screen (a closed header). Waits for the
 * cart and account islands first, so a control still loading cannot change the sequence.
 */
async function headerTabStops(page: Page): Promise<TabStop[]> {
  await waitForHydration(page);
  const banner = page.getByRole("banner");
  await expect(banner.getByText("Loading the account", { exact: true })).toHaveCount(0);
  await expect(banner.getByText("Loading the cart", { exact: true })).toHaveCount(0);
  const stops: TabStop[] = [];
  for (let step = 0; step < 30; step += 1) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement) || element.closest("header") === null) return null;
      const label =
        element.getAttribute("aria-label") ??
        (element instanceof HTMLInputElement ? element.labels?.[0]?.textContent : null) ??
        element.textContent;
      const rect = element.getBoundingClientRect();
      return { name: (label ?? "").replace(/\s+/g, " ").trim(), x: rect.x, y: rect.y };
    });
    if (stop === null) {
      if (stops.length > 0) return stops;
      continue;
    }
    stops.push(stop);
  }
  throw new Error(`the focus never left the header: ${stops.map((stop) => stop.name).join(" > ")}`);
}

/** Left to right in Tab order, all in the one header row (the tops within a few pixels of each other). */
function expectOneRowInTabOrder(stops: readonly TabStop[]): void {
  const tops = stops.map((stop) => stop.y);
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(24);
  for (const [index, stop] of stops.entries()) {
    if (index === 0) continue;
    const before = stops[index - 1];
    expect(stop.x, `${stop.name} after ${before?.name ?? ""}`).toBeGreaterThan(before?.x ?? 0);
  }
}

async function setTheme(page: Page, value: string): Promise<void> {
  await page.context().addCookies([{ name: "fluxkit_theme", value, url: E2E_ORIGIN }]);
}

test.describe("desktop", () => {
  test.use({ viewport: DESKTOP });

  test("the Categories picker opens by keyboard, lists the categories with their children, Escape closes it and returns the focus", async ({
    page,
  }) => {
    await page.goto("/en");
    await waitForHydration(page);
    const banner = page.getByRole("banner");
    const picker = banner.getByRole("button", { name: "Categories", exact: true });
    const nav = banner.getByRole("navigation", { name: "Main navigation" });
    const clothing = nav.getByRole("link", { name: "Clothing", exact: true });
    // No inline row: the category links show only in the open panel.
    await expect(picker).toHaveAttribute("aria-expanded", "false");
    await expect(clothing).toBeHidden();

    await tabTo(page, picker, 20);
    await page.keyboard.press("Enter");
    await expect(picker).toHaveAttribute("aria-expanded", "true");
    await expect(clothing).toHaveAttribute("href", "/en/c/demo-clothing");
    await expect(nav.getByRole("link", { name: "Tops", exact: true })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Tools", exact: true })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Catalog", exact: true })).toBeVisible();
    // Plain links in lists, no menu roles; the panel stays inside the screen.
    await expect(banner.getByRole("menu")).toHaveCount(0);
    const panel = await box(page.locator("header details[open] > div"));
    expect(panel.x).toBeGreaterThanOrEqual(0);
    expect(panel.x + panel.width).toBeLessThanOrEqual(DESKTOP.width);
    // Anchored to the header row, not to the button, so a wider logo before it cannot push it off the screen.
    const row = await box(page.locator("header .fk-header-row"));
    expect(panel.x).toBe(row.x);
    expect(panel.x + panel.width).toBeLessThanOrEqual(row.x + row.width);

    // Tab goes into the panel, in reading order.
    await page.keyboard.press("Tab");
    await expect(clothing).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(picker).toHaveAttribute("aria-expanded", "false");
    await expect(picker).toBeFocused();
    await expect(clothing).toBeHidden();

    // An outside click closes it as well; a link navigates and closes it.
    await picker.click();
    await expect(picker).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("main").click({ position: { x: 4, y: 4 } });
    await expect(picker).toHaveAttribute("aria-expanded", "false");
    await picker.click();
    await nav.getByRole("link", { name: "Tops", exact: true }).click();
    await expect(page).toHaveURL(/\/en\/c\/demo-clothing-tops$/);
    await expect(picker).toHaveAttribute("aria-expanded", "false");
    await picker.click();
    const tops = nav.getByRole("link", { name: "Tops", exact: true });
    await expect(tops).toHaveAttribute("aria-current", "page");
    await expect(tops).toHaveCSS("text-decoration-line", "underline");
    await expect(clothing).not.toHaveAttribute("aria-current", "page");
  });

  test.describe("without JavaScript", () => {
    test.use({ javaScriptEnabled: false, viewport: { width: 1440, height: 800 } });

    test("the Ukrainian picker marks the catalog and category in the first HTML", async ({
      page,
    }) => {
      await page.goto("/uk/catalog");
      const banner = page.getByRole("banner");
      const picker = banner.getByRole("button", { name: "Категорії", exact: true });
      const panel = banner.locator(".fk-picker-panel");
      const catalog = panel.locator('a[href="/uk/catalog"]');
      const category = panel.locator('a[href="/uk/c/demo-clothing"]');
      await picker.click();
      await expect(catalog).toBeVisible();
      await expect(catalog).toHaveAttribute("aria-current", "page");

      await category.click();
      await expect(page).toHaveURL(/\/uk\/c\/demo-clothing$/);
      await picker.click();
      await expect(category).toBeVisible();
      await expect(category).toHaveAttribute("aria-current", "page");
      await expect(catalog).not.toHaveAttribute("aria-current", "page");
    });
  });

  test("the header reads logo, Categories, search, controls: the Tab order is the order on screen (owner's decision 2026-11-15)", async ({
    page,
  }) => {
    await page.goto("/en");
    await waitForHydration(page);
    const banner = page.getByRole("banner");
    await expect(banner.getByRole("button", { name: "Menu", exact: true })).toBeHidden();
    const stops = await headerTabStops(page);
    const names = stops.map((stop) => stop.name);
    expect(names).toEqual([
      SHOP_NAME.en,
      "Categories",
      "Search products",
      "Search",
      "Site language: English",
      "Switch to dark theme",
      "Cart0 items in the cart",
      "Account menu",
    ]);
    // One row, left to right, in Tab order.
    expectOneRowInTabOrder(stops);
    // One "Main navigation" at this width, and only while the picker is open.
    const nav = banner.getByRole("navigation", { name: "Main navigation" });
    await expect(nav).toHaveCount(0);
    await banner.getByRole("button", { name: "Categories", exact: true }).click();
    await expect(nav).toHaveCount(1);
  });

  test("the theme toggle: Tab and Enter switch in place, the icon follows and the focus stays on the toggle", async ({
    page,
  }) => {
    await page.goto("/uk/catalog");
    await waitForHydration(page);
    const banner = page.getByRole("banner");
    const toDark = banner.getByRole("button", { name: "Увімкнути темну тему", exact: true });
    const toLight = banner.getByRole("button", { name: "Увімкнути світлу тему", exact: true });
    await tabTo(page, toDark, 30);
    await page.keyboard.press("Enter");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    // The moon shows at once in place of the sun, and the focus moved onto it.
    await expect(toLight).toBeVisible();
    await expect(toDark).toBeHidden();
    await expect(toLight).toBeFocused();
    await expect(toLight.locator("svg circle")).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(toDark).toBeFocused();
    await expect(toDark.locator("svg circle")).toHaveCount(1);
    // The footer has no toggle of its own in the template.
    await expect(page.getByRole("contentinfo").getByRole("button")).toHaveCount(0);
  });

  test("the toggle shows the resolved theme without a script, a first visit following the device", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: E2E_ORIGIN,
      viewport: DESKTOP,
      javaScriptEnabled: false,
      colorScheme: "dark",
    });
    const page = await context.newPage();
    const banner = page.getByRole("banner");
    const toDark = banner.getByRole("button", { name: "Switch to dark theme", exact: true });
    const toLight = banner.getByRole("button", { name: "Switch to light theme", exact: true });
    await page.goto("/en");
    // Nothing stored on a dark device: the moon, offering the light theme.
    await expect(toLight).toBeVisible();
    await expect(toDark).toBeHidden();
    await setTheme(page, "light");
    await page.reload();
    await expect(toDark).toBeVisible();
    await expect(toLight).toBeHidden();
    await context.close();
  });

  test("the footer shows its link groups and the contacts as columns, each group a navigation named by its heading", async ({
    page,
  }) => {
    await page.goto("/en");
    const footer = page.getByRole("contentinfo");
    const shop = footer.getByRole("navigation", { name: "Customer service", exact: true });
    const legal = footer.getByRole("navigation", { name: "Legal", exact: true });
    await expect(shop.getByRole("heading", { level: 2, name: "Customer service" })).toBeVisible();
    await expect(legal.getByRole("link", { name: "Cookie policy", exact: true })).toHaveAttribute(
      "href",
      "/en/legal/cookies",
    );
    const contacts = footer.getByRole("heading", { level: 2, name: "Contacts", exact: true });
    await expect(contacts).toBeVisible();
    // Measure the settled layout: the home page's later sections load after hydration and move the footer (ADR 0048).
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    // Side by side from `lg`: one row of columns.
    const [shopBox, legalBox, contactsBox] = await Promise.all([
      box(shop),
      box(legal),
      box(contacts),
    ]);
    expect(shopBox.y).toBe(legalBox.y);
    expect(shopBox.x).toBeLessThan(legalBox.x);
    expect(legalBox.x).toBeLessThan(contactsBox.x);
    await expect(footer.getByText("Powered by FluxLab")).toBeVisible();
  });
});

/** Reserve even the original outward 2 px outline + 2 px offset when checking the final choice's viewport bounds. */
async function expectChoiceWithRingInViewport(choice: Locator): Promise<void> {
  const bounds = await choice.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      top: rect.top - 4,
      bottom: rect.bottom + 4,
      left: rect.left - 4,
      right: rect.right + 4,
      width: window.innerWidth,
      height: window.innerHeight,
    };
  });
  expect(bounds.top).toBeGreaterThanOrEqual(0);
  expect(bounds.left).toBeGreaterThanOrEqual(0);
  expect(bounds.bottom).toBeLessThanOrEqual(bounds.height);
  expect(bounds.right).toBeLessThanOrEqual(bounds.width);
}

test.describe("phone", () => {
  test.use({ viewport: PHONE });

  for (const fixture of ["default", "announcement", "compact announcement"]) {
    test(`an eight-category menu fits a short phone with ${fixture}; scrolling and Tab reach the theme toggle`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 568 });
      await page.goto("/en");
      await waitForHydration(page);
      // E2E uses the default build (empty slots); the filled-slot registry is a Vitest-only alias.
      // Insert at header.top's real mount above the row, without changing the app's configuration.
      await page.evaluate((fixture) => {
        if (fixture === "compact announcement") {
          document.documentElement.style.setProperty("--fk-space-unit", "3px");
        }
        if (fixture === "default") return;
        const row = document.querySelector("header .fk-header-row");
        if (row === null) throw new Error("Missing header row");
        const announcement = document.createElement("div");
        announcement.dataset.headerAnnouncement = "";
        // The compact case needs a taller announcement to keep the smaller rows overflowing too.
        announcement.className = fixture === "compact announcement" ? "h-48" : "min-h-11";
        announcement.textContent = "Announcement fixture";
        row.before(announcement);
      }, fixture);
      const banner = page.getByRole("banner");
      const menu = banner.getByRole("button", { name: "Menu", exact: true });
      await menu.click();
      const panel = menu.locator("..").locator(":scope > .fk-menu-panel");
      await expect.poll(() => panel.evaluate((element) => element.style.maxHeight)).not.toBe("");
      const nav = panel.getByRole("navigation", { name: "Main navigation", exact: true });
      // The seed has three top-level categories. Stage eight rows in this browser only to exercise the real panel's scrolling
      // (six overflowed the short phone while the theme took three rows; the toggle takes one since 2026-12-03).
      await nav.locator("ul").evaluate((list) => {
        const categories = [...list.children].filter((item) =>
          item.querySelector('a[href*="/c/"]'),
        );
        const first = categories[0];
        if (first === undefined) throw new Error("Missing fixture category");
        for (let count = categories.length; count < 8; count += 1) {
          const extra = first.cloneNode(true);
          list.insertBefore(extra, list.lastElementChild);
        }
      });
      await expect(nav.getByRole("link")).toHaveCount(9);
      await expect(nav.getByRole("link", { name: "Catalog", exact: true })).toHaveCount(1);
      await expect(
        panel.getByRole("navigation", { name: "Site language", exact: true }),
      ).toBeVisible();
      const lastChoice = panel.getByRole("button", { name: "Switch to dark theme", exact: true });
      const before = await panel.evaluate((element) => ({
        bottom: element.getBoundingClientRect().bottom,
        height: element.clientHeight,
        contentHeight: element.scrollHeight,
        maxHeight: Number.parseFloat(getComputedStyle(element).maxHeight),
      }));
      expect(before.bottom).toBeLessThanOrEqual(568);
      expect(before.contentHeight).toBeGreaterThan(before.height);
      await expect(lastChoice).not.toBeInViewport({ ratio: 1 });

      // A wheel over the panel reaches the last choice without scrolling the page instead.
      await panel.hover();
      await page.mouse.wheel(0, before.contentHeight);
      await expect(lastChoice).toBeInViewport({ ratio: 1 });
      await expect
        .poll(() =>
          panel.evaluate(
            (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
          ),
        )
        .toBeLessThanOrEqual(1);
      await expectChoiceWithRingInViewport(lastChoice);
      expect(await panel.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

      await panel.evaluate((element) => {
        element.scrollTop = 0;
      });
      await menu.focus();
      const firstChoice = nav.getByRole("link").first();
      await page.keyboard.press("Tab");
      await expect(firstChoice).toBeFocused();
      await expect(firstChoice).toHaveCSS("outline-offset", "-2px");
      await tabTo(page, lastChoice, 20);
      await expect(lastChoice).toBeFocused();
      await expect(lastChoice).toBeInViewport({ ratio: 1 });
      await expect(lastChoice).toHaveCSS("outline-width", "2px");
      await expect(lastChoice).toHaveCSS("outline-offset", "-2px");
      await expectChoiceWithRingInViewport(lastChoice);
      expect(
        await panel.evaluate((element) => element.getBoundingClientRect().bottom),
      ).toBeLessThanOrEqual(568);

      // Recalculate while open, including a rotation back into a short phone viewport.
      await page.setViewportSize({ width: 320, height: 480 });
      await expect
        .poll(() => panel.evaluate((element) => element.getBoundingClientRect().bottom))
        .toBeLessThanOrEqual(480);
      await page.setViewportSize({ width: 568, height: 320 });
      await expect
        .poll(() => panel.evaluate((element) => element.getBoundingClientRect().bottom))
        .toBeLessThanOrEqual(320);
      await page.setViewportSize({ width: 320, height: 568 });
      await expectChoiceWithRingInViewport(lastChoice);
      await expect
        .poll(() =>
          panel.evaluate((element) => Number.parseFloat(getComputedStyle(element).maxHeight)),
        )
        .toBeCloseTo(before.maxHeight, 0);

      if (fixture !== "default") {
        const growth = 48;
        await banner.locator("[data-header-announcement]").evaluate((element, growth) => {
          element.style.height = `${element.getBoundingClientRect().height + growth}px`;
        }, growth);
        await expect(menu).toHaveAttribute("aria-expanded", "true");
        await expect
          .poll(
            async () =>
              before.maxHeight -
              (await panel.evaluate((element) =>
                Number.parseFloat(getComputedStyle(element).maxHeight),
              )),
          )
          .toBeCloseTo(growth, 0);
        expect(
          await panel.evaluate((element) => element.getBoundingClientRect().bottom),
        ).toBeLessThanOrEqual(568);
      }

      await page.setViewportSize({ width: 640, height: 568 });
      await expect(panel).toHaveCSS("max-height", "none");
      await expect(panel).toHaveCSS("overflow-y", "visible");
      await expect.poll(() => panel.evaluate((element) => element.style.maxHeight)).toBe("");

      await page.setViewportSize({ width: 320, height: 568 });
      await expect.poll(() => panel.evaluate((element) => element.style.maxHeight)).not.toBe("");
      await menu.focus();
      await page.keyboard.press("Escape");
      await expect(menu).toHaveAttribute("aria-expanded", "false");
      await expect.poll(() => panel.evaluate((element) => element.style.maxHeight)).toBe("");
    });
  }

  for (const mode of ["light", "dark"] as const) {
    test(`the theme toggle has a contrasting inset focus outline on a short phone in ${mode} mode`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 568 });
      await setTheme(page, mode);
      await page.goto("/en");
      await waitForHydration(page);
      const menu = page.getByRole("banner").getByRole("button", { name: "Menu", exact: true });
      await menu.focus();
      await page.keyboard.press("Enter");
      const panel = menu.locator("..").locator(":scope > .fk-menu-panel");
      const name = mode === "light" ? "Switch to dark theme" : "Switch to light theme";
      const toggle = panel.getByRole("button", { name, exact: true });
      await expect(toggle).toHaveText(name);
      await tabTo(page, toggle, 20);
      await expect(toggle).toBeFocused();
      await expect(toggle).toHaveCSS("outline-style", "solid");
      await expect(toggle).toHaveCSS("outline-width", "2px");
      await expect(toggle).toHaveCSS("outline-offset", "-2px");
      const colors = await toggle.evaluate((element) => {
        const style = getComputedStyle(element);
        return { outline: style.outlineColor, background: style.backgroundColor };
      });
      // The ring token on the panel's background (packages/theme/src/contrast.spec.ts checks the ring's contrast).
      expect(colors.outline).not.toBe(colors.background);
      await expect(toggle).toBeInViewport({ ratio: 1 });
    });
  }

  test("the header reads Menu, logo, then the icons: the Tab order is the order on screen, no Categories button", async ({
    page,
  }) => {
    await page.goto("/en");
    await waitForHydration(page);
    const banner = page.getByRole("banner");
    await expect(banner.getByRole("button", { name: "Categories", exact: true })).toBeHidden();
    const stops = await headerTabStops(page);
    const names = stops.map((stop) => stop.name);
    expect(names).toEqual([
      "Menu",
      SHOP_NAME.en,
      "Search",
      "Cart0 items in the cart",
      "Account menu",
    ]);
    expectOneRowInTabOrder(stops);
    const nav = banner.getByRole("navigation", { name: "Main navigation" });
    await expect(nav).toHaveCount(0);
    // Back to the menu button, open it by keyboard, and Tab goes into its list.
    const menu = banner.getByRole("button", { name: "Menu", exact: true });
    await menu.focus();
    await page.keyboard.press("Enter");
    await expect(nav).toHaveCount(1);
    await page.keyboard.press("Tab");
    await expect(nav.getByRole("link", { name: "Clothing", exact: true })).toBeFocused();
  });

  test("the menu keeps the flat list, carries language and theme, and the footer has two columns", async ({
    page,
  }) => {
    await page.goto("/en");
    await waitForHydration(page);
    const banner = page.getByRole("banner");
    // The theme toggle leaves the phone's row (room for the logo); the menu's panel carries it.
    await expect(banner.locator("form.fk-theme-control")).toBeHidden();
    await expect(banner.getByRole("button", { name: "Site language: English" })).toBeHidden();
    const menu = banner.getByRole("button", { name: "Menu", exact: true });
    await tabTo(page, menu, 10);
    await page.keyboard.press("Enter");
    const nav = banner.getByRole("navigation", { name: "Main navigation" });
    await expect(nav.getByRole("link", { name: "Clothing", exact: true })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Tops", exact: true })).toBeHidden();
    const languages = banner.getByRole("navigation", { name: "Site language", exact: true });
    await expect(languages.getByRole("link", { name: "Українська" })).toHaveAttribute(
      "href",
      "/uk",
    );
    await expect(languages.locator('[lang="en"][aria-current="true"]')).toBeVisible();
    const panel = await box(page.locator("header details[open] > div"));
    expect(panel.x).toBeGreaterThanOrEqual(0);
    expect(panel.x + panel.width).toBeLessThanOrEqual(PHONE.width);
    const menuPanel = banner.locator("details[open] > .fk-menu-panel");
    await menuPanel.getByRole("button", { name: "Switch to dark theme", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(
      menuPanel.getByRole("button", { name: "Switch to light theme", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeFocused();
    await expect(menu).toHaveAttribute("aria-expanded", "false");

    // The home page's later sections load after hydration (`aria-busy`, ADR 0048) and push the footer down by about 3000 px
    // on a phone: measured before they land, the two columns can be read from two different layouts (CI, PR 426).
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    const footer = page.getByRole("contentinfo");
    const shop = await box(footer.getByRole("navigation", { name: "Customer service" }));
    const legal = await box(footer.getByRole("navigation", { name: "Legal", exact: true }));
    const contacts = await box(footer.getByRole("heading", { level: 2, name: "Contacts" }));
    expect(shop.y).toBe(legal.y);
    expect(contacts.y).toBeGreaterThan(shop.y);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBe(0);
  });

  test("the phone menu underlines the current page", async ({ page }) => {
    await page.goto("/en/catalog");
    await waitForHydration(page);
    const banner = page.getByRole("banner");
    await banner.getByRole("button", { name: "Menu", exact: true }).click();
    const nav = banner.getByRole("navigation", { name: "Main navigation" });
    const catalog = nav.getByRole("link", { name: "Catalog", exact: true });
    await expect(catalog).toHaveAttribute("aria-current", "page");
    await expect(catalog).toHaveCSS("text-decoration-line", "underline");
  });

  for (const mode of ["light", "dark"] as const) {
    test(`the footer keeps consecutive full-width contact rows at 320 px in ${mode}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 568 });
      await setTheme(page, mode);
      await page.goto("/en");
      await waitForHydration(page);
      const grid = page.getByRole("contentinfo").locator(".fk-footer-grid");
      const address = grid.locator("address");
      // The contacts column is the address's own grid cell (Playwright's engine does not take `:has(> address)`).
      const contacts = address.locator("xpath=..");
      const phone = address.locator('a[href^="tel:"]').last();
      const email = address.locator('a[href^="mailto:"]');
      await expect(phone).toBeVisible();
      await expect(email).toBeVisible();
      const [gridBox, contactsBox, phoneBox, emailBox] = await Promise.all([
        box(grid),
        box(contacts),
        box(phone),
        box(email),
      ]);
      expect(contactsBox.x).toBeCloseTo(gridBox.x);
      expect(contactsBox.width).toBeCloseTo(gridBox.width);
      expect(phoneBox.height).toBeCloseTo(44);
      expect(emailBox.y - phoneBox.y).toBeCloseTo(44);
      expect(
        await address.evaluate((element) => {
          const { left, right } = element.getBoundingClientRect();
          return (
            left >= 0 && right <= window.innerWidth && element.scrollWidth <= element.clientWidth
          );
        }),
      ).toBe(true);

      // Check the configured email with the active storefront font, without assuming every email fits.
      const { lines, singleLineWidth, availableWidth } = await email.evaluate((link) => {
        const range = document.createRange();
        range.selectNodeContents(link);
        const lines = range.getClientRects().length;
        const address = link.closest("address");
        if (address === null) throw new Error("Missing footer address");
        const style = getComputedStyle(link);
        const availableWidth =
          address.getBoundingClientRect().width -
          Number.parseFloat(style.paddingInlineStart) -
          Number.parseFloat(style.paddingInlineEnd);
        const whiteSpace = link.style.whiteSpace;
        link.style.whiteSpace = "nowrap";
        const singleLineWidth = range.getBoundingClientRect().width;
        link.style.whiteSpace = whiteSpace;
        return { lines, singleLineWidth, availableWidth };
      });
      if (singleLineWidth <= availableWidth) expect(lines).toBe(1);
    });
  }
});
