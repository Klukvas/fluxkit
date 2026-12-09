import { readFileSync } from "node:fs";
import { test, expect } from "../support/admin-fixtures.ts";
import { assertViewportGeometry, reachable, target44 } from "../support/mobile.ts";

function text(locale: "en" | "uk", area: string, key: string): string {
  const messages = JSON.parse(
    readFileSync(
      new URL(`../../../admin/src/messages/${locale}/${area}.json`, import.meta.url),
      "utf8",
    ),
  ) as Record<string, string>;
  const value = messages[key];
  if (!value) throw new Error("Admin mobile shell source label is missing.");
  return value;
}

test("admin mobile shell: localized menu tap, current help link and deep-link reload", async ({
  admin,
}) => {
  const page = await admin.context.newPage();
  await page.goto("/admin-ui/help");
  const panel = page.locator("#admin-navigation");
  const menu = page.locator('header button[aria-controls="admin-account admin-navigation"]');
  for (const locale of ["en", "uk"] as const) {
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(panel).toBeHidden();
    await target44(menu);
    await reachable(menu);
    await menu.tap();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    await expect(panel).toBeVisible();
    // Language changes are browser preferences; no credential or settings fields are touched.
    const language = page.locator(`#admin-account button[lang="${locale}"]`);
    await language.tap();
    await expect(language).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(menu).toHaveAccessibleName(text(locale, "shell", "shell.menuClose"));
    const helpTitle = text(locale, "navigation", "page.help.title");
    const help = panel.getByRole("link", { name: helpTitle, exact: true });
    await expect(help).toHaveAttribute("aria-current", "page");
    await target44(help);
    await reachable(help);
    // React Router closes the menu even for the current route via its new navigation key.
    await help.tap();
    await expect(page).toHaveURL(/\/admin-ui\/help$/);
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(menu).toHaveAccessibleName(text(locale, "shell", "shell.menuOpen"));
    await expect(panel).toBeHidden();
    await expect(
      page.getByRole("heading", { level: 1, name: helpTitle, exact: true }),
    ).toBeVisible();
    assertViewportGeometry(
      await page.evaluate(() => ({
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        touch: true,
      })),
      page.viewportSize()?.width,
    );
    await page.reload();
    await expect(
      page.getByRole("heading", { level: 1, name: helpTitle, exact: true }),
    ).toBeVisible();
    await expect(menu).toHaveAttribute("aria-expanded", "false");
  }
});
