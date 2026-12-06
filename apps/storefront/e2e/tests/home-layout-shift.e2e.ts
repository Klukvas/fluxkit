import { expect, test } from "../support/fixtures.ts";
import { readLayoutShifts, watchLayoutShifts } from "../support/layout-shift.ts";

// This functional check also runs on client overlays: it depends on section markers, not template copy or section order.
for (const width of [360, 375, 390, 768, 1024, 1280]) {
  test(`/uk at ${width} px: cold and warm reloads retain scroll with CLS under 0.05`, async ({
    page,
    context,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 800 });
    await watchLayoutShifts(page, "main [data-hero]");
    await page.goto("/uk");
    // CDP clears only the browser HTTP cache, preserving this document and its native scroll restoration entry.
    // The suite runs Chromium. Do not intercept requests here: routing disables the cache and would spoil the warm run.
    const session = await context.newCDPSession(page);
    try {
      for (const run of ["initial cold", "cold reload", "warm reload"] as const) {
        await expect(page.locator("main [data-hero]").first()).toBeVisible();
        await expect(page.locator('main [data-home-section][aria-busy="true"]')).toHaveCount(0);
        await page.waitForLoadState("load");
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(800);
        const shifts = await readLayoutShifts(page);
        const total = shifts.beforeReady + shifts.afterReady;
        await testInfo.attach(`${run} CLS`, {
          body: JSON.stringify({ width, run, total, ...shifts }),
          contentType: "application/json",
        });
        expect(shifts.readyAt, run).not.toBeNull();
        expect(total, `${run}: ${shifts.sources.join(" | ")}`).toBeLessThan(0.05);
        expect(await page.evaluate(() => history.scrollRestoration)).toBe("auto");
        if (run === "warm reload") break;

        await page.mouse.wheel(0, 3000);
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
        // Let wheel scrolling and entry updates settle before reloading; no scroll reset or init-script scroll emulation.
        await page.waitForTimeout(800);
        const scrollY = await page.evaluate(() => window.scrollY);
        if (run === "initial cold") await session.send("Network.clearBrowserCache");
        await page.reload();
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
        await expect
          .poll(() => page.evaluate((saved) => Math.abs(window.scrollY - saved), scrollY))
          .toBeLessThan(100);
      }
    } finally {
      await session.detach();
    }
  });
}
