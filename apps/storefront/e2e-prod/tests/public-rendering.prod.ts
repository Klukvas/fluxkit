import { hasTouch, desktopViewport } from "../support/mobile.ts";
import { expect, test } from "../support/fixtures.ts";
import { addProductToCart, openAvailableProduct, waitForStorefront } from "../support/catalog.ts";
import {
  assertFeatureOffScripts,
  captureHydrationPages,
  clsUnavailableReason,
  hiddenSegments,
  settleScriptBodies,
  supportsLayoutShift,
} from "../support/public-html.ts";
import { noOverflow } from "../support/public-ui.ts";
import { readLayoutShifts, watchLayoutShifts } from "../../e2e/support/layout-shift.ts";

const forms = ["/account/login", "/account/register", "/account/forgot-password"];
const shells = ["/cart", "/checkout", "/legal/privacy", "/legal/terms", "/legal/cookies"];
for (const locale of ["uk", "en"] as const) {
  test(`${locale}: public form and shell routes render in the first HTML`, async ({ page }) => {
    for (const route of [...forms, ...shells]) {
      await test.step(`Read the original HTML of ${route}`, async () => {
        const response = await page.goto(`/${locale}${route}`);
        if (response === null) throw new Error("Original HTML response missing");
        expect(response.status()).toBe(200);
        const html = await response.text();
        const main = /<main[\s\S]*?<\/main>/.exec(html)?.[0];
        expect(main).toBeDefined();
        expect(main).not.toMatch(/<template id="B:|<div hidden id="S:/);
        if (forms.includes(route)) {
          const form = main?.search(/<form(?![^>]*role="search")[\s>]/) ?? -1;
          expect(form).toBeGreaterThan(0);
          expect(main?.slice(0, form)).not.toContain('aria-busy="true"');
        }
        // A page form outlined anywhere into a hidden segment is absent before scripts run.
        for (const segment of hiddenSegments(html)) {
          expect(segment).not.toMatch(/<form(?![^>]*role="search")[\s>]/);
        }
      });
    }
  });

  test(
    `${locale}: home, catalog, selected product, populated cart and checkout hydrate cleanly`,
    { tag: "@mobile" },
    async ({ page, context, smoke }) => {
      const hydration = captureHydrationPages(smoke.baseURL);
      const setupScripts = hydration.observe(page);
      const selected = await openAvailableProduct(page, smoke.api, { locale });
      await addProductToCart(page, selected, locale);
      await page.waitForLoadState("load");
      await settleScriptBodies(setupScripts);
      for (const path of [
        `/${locale}`,
        `/${locale}/catalog`,
        `/${locale}/p/${selected.product.slug}`,
        `/${locale}/cart`,
        `/${locale}/checkout`,
      ]) {
        await test.step(`Hydrate ${path} without browser exceptions or mismatches`, async () => {
          // One document per guarded page avoids cancelling outgoing prefetches on hard navigation.
          // Pages share the cart cookies and stay alive so late genuine errors remain observable.
          const routePage = await context.newPage();
          const loaded = hydration.observe(routePage);
          await routePage.bringToFront();
          expect((await routePage.goto(path))?.status()).toBe(200);
          await waitForStorefront(routePage);
          await expect(routePage.locator("main h1")).toBeVisible();
          await routePage.waitForLoadState("load");
          await settleScriptBodies(loaded);
          expect(hydration.errors()).toEqual([]);
          expect(hydration.warnings()).toEqual([]);
          if (path.endsWith("/cart") || path.endsWith("/checkout")) {
            expect(await routePage.locator("[data-feature-control]").count()).toBe(0);
            expect((await routePage.content()).includes("features.coupons")).toBe(false);
            expect(
              loaded.length,
              "The feature-off script check must inspect real loaded bundles",
            ).toBeGreaterThan(0);
            // No refetch: scan every readable successful guarded bundle, with nonempty coverage required.
            await assertFeatureOffScripts(loaded, smoke.baseURL);
          }
        });
      }
      await smoke.settle();
      expect(hydration.errors()).toEqual([]);
      expect(hydration.warnings()).toEqual([]);
    },
  );
}

for (const width of [375, 1280]) {
  for (const path of ["/uk", "/uk/catalog", "/uk/account/register", "/en/account/register"]) {
    test(
      `${path} at ${width}px keeps cold and warm layout shift below 0.05`,
      { tag: width === 375 ? ["@mobile"] : [] },
      async ({ page }) => {
        await desktopViewport(page, { width, height: 812 });
        const supported = await supportsLayoutShift(page);
        if (supported) await watchLayoutShifts(page, "main h1");
        for (const state of ["cold", "warm"]) {
          await test.step(`Measure ${state} rendering and horizontal overflow`, async () => {
            if (state === "cold") await page.goto(path);
            else await page.reload();
            await waitForStorefront(page);
            await expect(page.locator("main h1")).toBeVisible();
            await page.waitForLoadState("load");
            await page.evaluate(() => document.fonts.ready);
            if (await hasTouch(page)) await page.evaluate(() => window.scrollBy(0, 2400));
            else await page.mouse.wheel(0, 2400);
            await page.waitForTimeout(500);
            if (supported) {
              const shifts = await readLayoutShifts(page);
              expect(shifts.readyAt).not.toBeNull();
              // Known product bug: warm home reload exposes the footer while a shorter streaming placeholder replaces scrolled content.
              expect(
                shifts.beforeReady + shifts.afterReady,
                shifts.sources.join(" | "),
              ).toBeLessThan(0.05);
            }
            await noOverflow(page);
          });
        }
        // Geometry failures above still fail; an unavailable CLS metric is an explicit skip, never zero.
        test.skip(!supported, clsUnavailableReason);
      },
    );
  }
}
