import type { Page } from "@playwright/test";
import { E2E_ORIGIN } from "../support/env.ts";
import { expect, test } from "../support/fixtures.ts";
import { readLayoutShifts, watchLayoutShifts } from "../support/layout-shift.ts";

// Plan 2026-11-14-playful-default-design WS-D: the default home is static apart from the hero pop-in; stable section geometry.

/** Sideways scroll of the page, with the elements reaching past the viewport's end edge for the failure message. */
async function horizontalOverflow(page: Page): Promise<{ overflow: number; offenders: string[] }> {
  return page.evaluate(() => {
    const root = document.documentElement;
    const width = root.clientWidth;
    const offenders = [...document.querySelectorAll("body *")]
      .filter((element) => element.getBoundingClientRect().right > width + 0.5)
      .slice(0, 6)
      .map((element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const name = element.getAttribute("class") ?? "";
        return `${element.tagName.toLowerCase()}.${name.slice(0, 60)} right=${String(Math.round(box.right))} transform=${style.transform}`;
      });
    return {
      overflow: root.scrollWidth - width,
      offenders: [
        `clientWidth=${String(width)} scrollWidth=${String(root.scrollWidth)}`,
        ...offenders,
      ],
    };
  });
}
for (const locale of ["en", "uk"] as const) {
  for (const width of [1280, 360]) {
    test(`playful home ${locale} at ${width}px: opaque LCP, static sections and CLS`, async ({
      page,
      context,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await context.addCookies([
        { name: "fluxkit_theme", value: width === 360 ? "dark" : "light", url: E2E_ORIGIN },
      ]);
      await watchLayoutShifts(page, "main [data-hero]");
      await page.goto(`/${locale}`);
      const hero = page.locator("main [data-hero]");
      await expect(hero).toHaveAttribute("data-home-pop-in", "");
      await expect(hero.locator("img")).toHaveAttribute("fetchpriority", "high");
      expect(
        await hero.locator("img").evaluate((image) => {
          for (let node: Element | null = image; node !== null; node = node.parentElement) {
            if (Number(getComputedStyle(node).opacity) !== 1) return false;
          }
          return true;
        }),
      ).toBe(true);
      await expect(page.locator('main [data-home-section="productRow"] article')).toHaveCount(8);
      await expect(page.locator("main [data-home-reveal]")).toHaveCount(0);
      const sideways = await horizontalOverflow(page);
      expect(sideways.overflow, sideways.offenders.join(" | ")).toBeLessThanOrEqual(0);
      await page.mouse.wheel(0, 3000);
      await page.waitForTimeout(800);
      const shifts = await readLayoutShifts(page);
      expect(shifts.readyAt).not.toBeNull();
      expect(shifts.afterReady, shifts.sources.join(" | ")).toBeLessThan(0.05);
      expect(shifts.beforeReady).toBeLessThan(0.05);
    });
  }

  test(`playful home ${locale}: reduced motion has no hero animations and no reveals`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/${locale}`);
    const hero = page.locator("main [data-hero]");
    expect(await hero.evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(
      0,
    );
    await expect(page.locator('main [data-home-section="productRow"] article')).toHaveCount(8);
    await expect(page.locator("main [data-home-reveal]")).toHaveCount(0);
  });
}
