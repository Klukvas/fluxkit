import { expect, test } from "../support/fixtures.ts";
import { openAvailableProduct, waitForStorefront } from "../support/catalog.ts";
import { contrastFailures } from "../support/public-contrast.ts";

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: rendered public text and fields retain accessible contrast`, async ({
    page,
    context,
    smoke,
  }) => {
    await context.addCookies([{ name: "fluxkit_theme", value: theme, url: smoke.baseURL }]);
    const selected = await openAvailableProduct(page, smoke.api);
    for (const path of [
      "/uk",
      "/en/catalog",
      `/uk/p/${selected.product.slug}`,
      "/en/cart",
      "/uk/contacts",
      "/en/faq",
      "/uk/legal/privacy",
    ]) {
      await test.step(`Inspect actual computed colors on ${path}`, async () => {
        await page.goto(path);
        await waitForStorefront(page);
        await expect(page.locator("main h1")).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        expect(await contrastFailures(page)).toEqual([]);
      });
    }
  });
}
