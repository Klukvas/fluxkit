import { hasTouch, pressOrTap, desktopViewport } from "../support/mobile.ts";
import type { CategoryList, HomeBannerList } from "@fluxkit/api-client";
import { expect, test } from "../support/fixtures.ts";
import { publicJson, waitForStorefront } from "../support/catalog.ts";
import { noOverflow } from "../support/public-ui.ts";
import { message } from "../support/messages.ts";

for (const locale of ["uk", "en"] as const) {
  test(
    `${locale}: the client home renders its configured sections, live categories and banner links`,
    { tag: "@mobile" },
    async ({ page, smoke }) => {
      const categories = await publicJson<CategoryList>(
        smoke.api,
        `/store/categories?locale=${locale}`,
      );
      const banners = await publicJson<HomeBannerList>(
        smoke.api,
        `/store/banners?locale=${locale}`,
      );
      await page.goto(`/${locale}`);
      await waitForStorefront(page);
      await test.step("Inspect the overlay's home sections and accessible hero", async () => {
        await expect(page.locator("main h1")).toHaveCount(1);
        await expect(page.locator("main [data-hero]")).toBeVisible();
        await expect(page.locator("main [data-hero]")).toContainText(
          message(locale, "custom.freshHero.title"),
        );
        const ids = await page
          .locator("main [data-home-section-id]")
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-home-section-id")));
        expect(ids.filter((id) => id !== "home-banners")).toEqual([
          "home-hero",
          "home-delivery",
          "home-categories",
          "home-new-products",
          "home-trust",
          "home-about",
        ]);
        const tiles = page.locator('main [data-home-section="categories"]');
        for (const category of categories.items.slice(0, 6)) {
          await expect(tiles.locator(`a[href="/${locale}/c/${category.slug}"]`)).toContainText(
            category.name,
          );
        }
        const row = page.locator('main [data-home-section="productRow"]');
        // Below-the-fold pictures must not compete with the initial hero paint.
        expect(
          await row
            .locator("img")
            .evaluateAll((images) => images.map((image) => image.getAttribute("loading"))),
        ).not.toContain("eager");
      });
      await test.step("Inspect each live banner against its localized public response", async () => {
        const section = page.locator('main [data-home-section="banners"]');
        if (banners.items.length === 0) {
          await expect(section).toHaveCount(0);
          test.info().annotations.push({
            type: "banners",
            description: "No active public banners; admin scheduling mutation is excluded.",
          });
        } else {
          await expect(section.getByRole("link")).toHaveCount(banners.items.length);
          for (const banner of banners.items) {
            const name = banner.title ?? banner.image.alt;
            expect(name).not.toBeNull();
            const link = section.getByRole("link", { name: name ?? "", exact: true });
            const expected = banner.href.startsWith("/") ? `/${locale}${banner.href}` : banner.href;
            await expect(link).toHaveAttribute("href", expected);
            if (banner.text) await expect(link).toHaveAccessibleDescription(banner.text);
            await link.focus();
            await expect(link).toBeFocused();
            const outline = await link.evaluate((node) => getComputedStyle(node).outlineStyle);
            expect(outline).not.toBe("none");
          }
          const internal = section.locator('a[href^="/"]').first();
          const href = (await internal.count()) > 0 ? await internal.getAttribute("href") : null;
          if (href?.startsWith(`/${locale}/`)) {
            await internal.focus();
            await pressOrTap(internal);
            await expect(page).toHaveURL(new URL(href, smoke.baseURL).href);
          }
        }
      });
    },
  );
}

test(
  "the client hero remains visible with reduced motion and the home fits phone and desktop widths",
  { tag: "@mobile" },
  async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const width of (await hasTouch(page))
      ? [page.viewportSize()?.width ?? 0]
      : [375, 768, 1280]) {
      await test.step(`Inspect reduced-motion home at ${width}px`, async () => {
        await desktopViewport(page, { width, height: 812 });
        await page.goto("/uk");
        await waitForStorefront(page);
        const hero = page.locator("main [data-hero]");
        await expect(hero).toBeVisible();
        expect(await hero.evaluate((node) => Number(getComputedStyle(node).opacity))).toBe(1);
        const running = await hero.evaluate(
          (node) =>
            node
              .getAnimations({ subtree: true })
              .filter((animation) => animation.playState === "running").length,
        );
        expect(running).toBe(0);
        await page.getByRole("contentinfo").scrollIntoViewIfNeeded();
        await noOverflow(page);
      });
    }
  },
);
