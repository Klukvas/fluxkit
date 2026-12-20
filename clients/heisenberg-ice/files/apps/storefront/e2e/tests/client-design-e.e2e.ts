import type { BrowserContext } from "@playwright/test";
import { E2E_ORIGIN } from "../support/env.ts";
import { expect, test } from "../support/fixtures.ts";

/**
 * Direction E through the template's extension points (added 2026-12-20): the frame width, card frame colour and heading
 * weight tokens of `brand-overrides.css`, `tone: "inverse"` of `config/footer.ts` and `tiles: "compact"` of the home
 * categories section.
 */

const DESKTOP = { width: 1280, height: 800 };
test.use({ viewport: DESKTOP });

// Effective values of brand-overrides.css: the light page, the dark page, and the dark `muted` surface of the pine bands.
const LIGHT_BACKGROUND = "rgb(245, 245, 241)";
const DARK_BACKGROUND = "rgb(11, 23, 17)";
const PINE_SURFACE = "rgb(16, 35, 27)";
const TEXT_ON_PINE = "rgb(238, 242, 238)";
// `--fk-color-border-card` (the hairline of surfaces) and the ink that outlined controls keep.
const LIGHT_HAIRLINE = "rgb(212, 216, 208)";
const DARK_HAIRLINE = "rgb(38, 58, 48)";
const LIGHT_INK = "rgb(16, 35, 27)";

async function setThemeCookie(context: BrowserContext, value: string): Promise<void> {
  await context.addCookies([{ name: "fluxkit_theme", value, url: E2E_ORIGIN }]);
}

test("frames are hairlines and headings are medium: the tokens reach the template's own controls", async ({
  page,
}) => {
  await page.goto("/en");
  const hero = page.getByRole("main").locator("[data-hero]");
  // The hero heading is the template's display role: weight from `--fk-font-weight-display`.
  await expect(hero.getByRole("heading", { level: 2 })).toHaveCSS("font-weight", "500");
  // The second hero link is the template's outlined button: width from `--fk-border-width-frame`.
  await expect(hero.getByRole("link", { name: "Order ice" })).toHaveCSS("border-top-width", "1px");
  await page.goto("/en/catalog");
  // A page title is the title role: weight from `--fk-font-weight-title`.
  await expect(page.getByRole("heading", { level: 1 })).toHaveCSS("font-weight", "500");
});

test("the home catalog tiles are compact: a framed name with an arrow, no picture", async ({
  page,
}) => {
  await page.goto("/en");
  const section = page.locator('[data-home-section-id="home-categories"]');
  await section.scrollIntoViewIfNeeded();
  const tiles = section.getByRole("listitem");
  expect(await tiles.count()).toBeGreaterThan(0);
  await expect(section.locator("img")).toHaveCount(0);
  const first = tiles.first().getByRole("link");
  await expect(first).toHaveCSS("border-top-width", "1px");
  await expect(first).toHaveCSS("border-top-color", LIGHT_HAIRLINE);
  await expect(first.locator("svg")).toHaveCount(1);
  expect(await first.getAttribute("href")).toMatch(/^\/en\/c\//);
  expect((await first.boundingBox())?.height ?? 0).toBeLessThan(120);
});

for (const [theme, pageBackground] of [
  ["light", LIGHT_BACKGROUND],
  ["dark", DARK_BACKGROUND],
] as const) {
  test(`the footer is a pine band from edge to edge on a ${theme} page`, async ({
    page,
    context,
  }) => {
    await setThemeCookie(context, theme);
    await page.goto("/en");
    const footer = page.getByRole("contentinfo");
    await footer.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
      pageBackground,
    );
    await expect(footer).toHaveAttribute("data-theme", "dark");
    await expect(footer).toHaveCSS("background-color", PINE_SURFACE);
    await expect(footer.getByRole("link").first()).toHaveCSS("color", TEXT_ON_PINE);
    const box = await footer.boundingBox();
    expect(box?.x).toBe(0);
    expect(box?.width).toBe(DESKTOP.width);
    // The band holds no theme control: the header's toggle is the only one.
    await expect(footer.getByRole("button")).toHaveCount(0);
  });
}

test("surfaces take the hairline colour in both themes while an outlined control keeps the ink", async ({
  page,
  context,
}) => {
  await page.goto("/en");
  const main = page.getByRole("main");
  const tile = main.locator('[data-home-section-id="home-categories"]').getByRole("link").first();
  await tile.scrollIntoViewIfNeeded();
  await expect(tile).toHaveCSS("border-top-color", LIGHT_HAIRLINE);
  // The card's add-to-cart control is the template's outlined button: the line that finds it stays the ink.
  const action = main
    .locator('[data-home-section="productRow"] article')
    .first()
    .locator(":is(a, button)[class*='border-frame']")
    .first();
  await expect(action).toHaveCSS("border-top-width", "1px");
  await expect(action).toHaveCSS("border-top-color", LIGHT_INK);
  await setThemeCookie(context, "dark");
  await page.goto("/en");
  await tile.scrollIntoViewIfNeeded();
  await expect(tile).toHaveCSS("border-top-color", DARK_HAIRLINE);
});
