import { expect, test } from "../support/fixtures.ts";
import { readLayoutShifts, watchLayoutShifts } from "../support/layout-shift.ts";

interface VisibleAnchor {
  selector: string;
  top: number;
}

for (const width of [375, 1280]) {
  test(`/uk at ${width} px: cold load and immediate bottom scroll keep categories stable and CLS under 0.05`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 800 });
    await watchLayoutShifts(page, "main");
    const response = await page.goto("/uk", { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    // No visibility/streaming wait before scrolling: that used to hide the cold-load regression.
    const initial = await page.evaluate(() => {
      const categories = document.querySelector<HTMLElement>(
        'main [data-home-section="categories"]',
      );
      // Layout height: the section's scroll-driven reveal scales it, which the bounding box would include.
      return {
        height: categories?.offsetHeight ?? 0,
        busy: categories?.getAttribute("aria-busy"),
        scrollHeight: document.documentElement.scrollHeight,
      };
    });
    await page.mouse.wheel(0, initial.scrollHeight);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
    await expect(page.locator('main [data-home-section][aria-busy="true"]')).toHaveCount(0);
    const categories = page.locator('main [data-home-section="categories"]');
    // Real seed data, not DOM/API fabrication: four roots make more than one desktop row.
    expect(await categories.locator("ul > li").count()).toBeGreaterThan(3);
    const finalHeight = await categories.evaluate(
      (element) => (element as HTMLElement).offsetHeight,
    );
    await page.waitForTimeout(800);
    const shifts = await readLayoutShifts(page);
    const total = shifts.beforeReady + shifts.afterReady;
    await testInfo.attach("immediate bottom scroll", {
      body: JSON.stringify({ width, initial, finalHeight, total, ...shifts }),
      contentType: "application/json",
    });
    if (response === null) throw new Error("The cold home navigation returned no document");
    // A warm server cache can resolve categories before the wheel even on the old code. Check the original HTML too:
    // a category boundary (finished inline or pending behind its fallback) must never be in the first shell.
    const html = await response.text();
    const streamedCategories =
      /<!--\$(?:\?)?-->(?:<template[^>]*><\/template>)?<section\b[^>]*data-home-section="categories"/.test(
        html,
      );
    expect(streamedCategories, "the first HTML streams category geometry behind a boundary").toBe(
      false,
    );
    expect(initial.busy, "categories must be resolved before the home shell").not.toBe("true");
    expect(Math.abs(finalHeight - initial.height), "category height after load").toBeLessThan(0.5);
    expect(shifts.readyAt).not.toBeNull();
    expect(total, shifts.sources.join(" | ")).toBeLessThan(0.05);
  });
}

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
      let savedAnchor: VisibleAnchor | undefined;
      for (const run of ["initial cold", "cold reload", "warm reload"] as const) {
        await expect(page.locator("main [data-hero]").first()).toBeVisible();
        await expect(page.locator('main [data-home-section][aria-busy="true"]')).toHaveCount(0);
        await page.waitForLoadState("load");
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(800);
        if (savedAnchor !== undefined) {
          const anchor = page.locator(savedAnchor.selector);
          await expect(anchor).toHaveCount(1);
          const top = await anchor.evaluate((element) => element.getBoundingClientRect().top);
          await testInfo.attach(`${run} visible anchor`, {
            body: JSON.stringify({ ...savedAnchor, restoredTop: top }),
            contentType: "application/json",
          });
          expect(Math.abs(top - savedAnchor.top), `${run}: ${savedAnchor.selector}`).toBeLessThan(
            24,
          );
        }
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

        // Scroll a below-the-fold home section near the viewport top, so every overlay leaves an anchor in view.
        const delta = await page.evaluate(() => {
          const sections = [...document.querySelectorAll("main [data-home-section-id]")];
          const below = sections
            .map((section) => section.getBoundingClientRect().top + window.scrollY)
            .filter((top) => top > window.innerHeight);
          const target = below[0];
          if (target === undefined) throw new Error("No home section below the first screen");
          return target - window.scrollY - 80;
        });
        await page.mouse.wheel(0, delta);
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
        // Let wheel scrolling and entry updates settle before reloading; no scroll reset or init-script scroll emulation.
        await page.waitForTimeout(800);
        savedAnchor = await page.evaluate(() => {
          // Section ids and product links survive a reload in both the template and custom card registries.
          const candidates = document.querySelectorAll(
            "main [data-home-section], main [data-home-section] article",
          );
          for (const element of candidates) {
            const { top, height } = element.getBoundingClientRect();
            if (height === 0 || top < 0 || top >= window.innerHeight) continue;
            const section = element.closest("[data-home-section-id]");
            const id = section?.getAttribute("data-home-section-id");
            if (id === undefined || id === null) continue;
            const sectionSelector = `main [data-home-section-id="${CSS.escape(id)}"]`;
            if (element === section) return { selector: sectionSelector, top };
            const href = element.querySelector("h2 a, h3 a")?.getAttribute("href");
            if (href) {
              return {
                selector: `${sectionSelector} article:has(:is(h2, h3) a[href="${CSS.escape(href)}"])`,
                top,
              };
            }
          }
          throw new Error("No visible home section or product card to anchor the reload");
        });
        if (run === "initial cold") await session.send("Network.clearBrowserCache");
        await page.reload();
      }
    } finally {
      await session.detach();
    }
  });
}
