import { pressTab } from "../support/keyboard-input.ts";
import { hasTouch, activate, desktopViewport } from "../support/mobile.ts";
import { touchNavigation } from "../support/mobile-navigation.ts";
import { expect, test } from "../support/fixtures.ts";
import { waitForStorefront } from "../support/catalog.ts";
import { insideViewport, noOverflow, openCatalogNavigation } from "../support/public-ui.ts";
import { message } from "../support/messages.ts";

for (const locale of ["uk", "en"] as const) {
  test(`${locale}: desktop navigation, theme and footer retain keyboard behavior`, async ({
    page,
    context,
  }) => {
    await page.goto(`/${locale}`);
    await waitForStorefront(page);
    await test.step("Open native categories, close with Escape and navigate with heading focus", async () => {
      await expect(page.locator("main h1")).not.toBeFocused();
      const catalog = await openCatalogNavigation(page, locale);
      const picker = page
        .getByRole("banner")
        .getByRole("button", { name: message(locale, "nav.categories"), exact: true });
      await expect(page.getByRole("banner").getByRole("menu")).toHaveCount(0);
      await insideViewport(page.locator("header details[open] > div").first());
      await page.keyboard.press("Escape");
      await expect(picker).toBeFocused();
      await picker.press("Enter");
      await activate(catalog);
      await expect(page.locator("main h1")).toBeFocused();
      await pressTab(page);
      expect(
        await page.evaluate(() => document.querySelector("main")?.contains(document.activeElement)),
      ).toBe(true);
    });
    await test.step("Toggle dark and light themes by keyboard, restore focus and retain the cookie", async () => {
      const header = page.getByRole("banner");
      const toDark = header.getByRole("button", {
        name: message(locale, "theme.toDark"),
        exact: true,
      });
      await toDark.focus();
      await toDark.press("Enter");
      const toLight = header.getByRole("button", {
        name: message(locale, "theme.toLight"),
        exact: true,
      });
      await expect(toLight).toBeFocused();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      expect(
        (await context.cookies()).find((cookie) => cookie.name === "fluxkit_theme"),
      ).toMatchObject({ value: "dark", path: "/", sameSite: "Lax" });
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
      await toLight.focus();
      await toLight.press("Space");
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      await expect(toDark).toBeFocused();
      const footer = page.getByRole("contentinfo");
      await expect(
        footer.getByRole("navigation", { name: message(locale, "footer.group.shop"), exact: true }),
      ).toBeVisible();
      await expect(
        footer.getByRole("navigation", {
          name: message(locale, "footer.group.legal"),
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        footer.getByText(message(locale, "footer.powered"), { exact: true }),
      ).toBeVisible();
      await noOverflow(page);
    });
  });
}

test(
  "mobile header, search and filter sheet close with Escape and restore focus",
  { tag: "@mobile" },
  async ({ page }) => {
    await desktopViewport(page, { width: 375, height: 812 });
    await page.goto("/uk/catalog");
    await waitForStorefront(page);
    if (await hasTouch(page)) return touchNavigation(page);
    await test.step("Keep header controls available and search reachable", async () => {
      const header = page.getByRole("banner");
      const menu = header.getByRole("button", { name: message("uk", "nav.menu"), exact: true });
      await activate(menu);
      await expect(menu).toHaveAttribute("aria-expanded", "true");
      await insideViewport(page.locator("header details[open] > div").first());
      await page.keyboard.press("Escape");
      await expect(menu).toBeFocused();
      const search = header.getByRole("link", { name: message("uk", "nav.search"), exact: true });
      await activate(search);
      const input = header.getByRole("combobox", {
        name: message("uk", "searchBox.input"),
        exact: true,
      });
      await expect(input).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(input).toBeHidden();
      await expect(search).toBeFocused();
      await noOverflow(page);
    });
    await test.step("Open the filter sheet, constrain it to the phone and restore its trigger", async () => {
      const trigger = page.getByRole("link", {
        name: message("uk", "search.filters.title"),
        exact: true,
      });
      await activate(trigger);
      const sheet = page.getByRole("dialog", {
        name: message("uk", "search.filters.title"),
        exact: true,
      });
      await expect(sheet).toBeVisible();
      await insideViewport(sheet);
      const close = sheet.getByRole("button", {
        name: message("uk", "search.filters.close"),
        exact: true,
      });
      await expect(close).toBeFocused();
      await pressTab(page, true);
      await expect(
        sheet.getByRole("button", { name: message("uk", "search.filters.apply"), exact: true }),
      ).toBeFocused();
      await pressTab(page);
      await expect(close).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(sheet).toBeHidden();
      await expect(trigger).toBeFocused();
      await page.mouse.wheel(0, 600);
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
      await expect.poll(async () => (await page.getByRole("banner").boundingBox())?.y).toBe(0);
      await noOverflow(page);
    });
  },
);
