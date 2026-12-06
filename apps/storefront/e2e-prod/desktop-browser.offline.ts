import { chromium, webkit, devices, expect } from "@playwright/test";
import { pressTab } from "./support/keyboard-input.ts";
import { configureTouch } from "./support/mobile.ts";
import { supportsLayoutShift } from "./support/public-html.ts";

// Synthetic documents only: every URL is aborted before transport; no runtime or ledger.
for (const [name, engine, descriptor] of [
  ["safari", webkit, devices["Desktop Safari"]],
  ["chromium", chromium, devices["Desktop Chrome"]],
] as const) {
  if (!descriptor) throw new Error("Missing desktop descriptor.");
  const browser = await engine.launch({ headless: true });
  try {
    const context = await browser.newContext({ ...descriptor, serviceWorkers: "block" });
    configureTouch(context, descriptor.hasTouch);
    let requests = 0;
    await context.route("**/*", async (route) => {
      requests += 1;
      await route.abort("blockedbyclient");
    });
    const page = await context.newPage();
    await page.setContent(
      '<!doctype html><input aria-label="Start"><a href="#target">Link</a><button>Continue</button><div id="target">Destination</div>',
    );
    expect(page.viewportSize()).toEqual({ width: 1280, height: 720 });
    expect(await page.evaluate(() => navigator.userAgent)).toBe(descriptor.userAgent);
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(false);
    await page.getByRole("textbox").focus();
    await pressTab(page);
    await expect(page.getByRole("link")).toBeFocused();
    await pressTab(page);
    await expect(page.getByRole("button")).toBeFocused();
    await pressTab(page, true);
    await expect(page.getByRole("link")).toBeFocused();
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => location.hash)).toBe("#target");
    expect(await supportsLayoutShift(page)).toBe(name === "chromium");
    expect(requests).toBe(0);
    await context.close();
  } finally {
    await browser.close();
  }
  process.stdout.write(`${name}: offline desktop descriptor, keyboard and CLS checks passed\n`);
}
