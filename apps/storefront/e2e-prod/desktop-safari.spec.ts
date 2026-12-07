import { devices, type BrowserContext, type Page } from "@playwright/test";
import { expect, it, vi } from "vitest";
import { batches, desktopBatches, desktopSafariBatches } from "./budget.ts";
import { pressTab } from "./support/keyboard-input.ts";
import { configureTouch } from "./support/mobile.ts";
import { supportsLayoutShift } from "./support/public-html.ts";

it("repeats all 20 desktop batches with identical selection and every quota including orders", () => {
  expect(Object.keys(desktopBatches)).toHaveLength(20);
  expect(Object.keys(desktopSafariBatches)).toHaveLength(20);
  for (const name of Object.keys(desktopBatches)) {
    expect(batches[`desktop-safari-${name}`], name).toEqual(batches[name]);
    expect(desktopSafariBatches[`desktop-safari-${name}`]?.grep).toBe(desktopBatches[name]?.grep);
  }
});

it("configures every Safari project as the non-touch Desktop Safari descriptor", async () => {
  vi.stubEnv("PROD_SMOKE_BASE_URL", "https://smoke.invalid");
  vi.stubEnv("PROD_SMOKE_EMAIL_TEMPLATE", "qa+{tag}@example.com");
  try {
    const { default: config } = await import("./playwright.config.ts");
    expect(config.projects).toHaveLength(74);
    for (const name of Object.keys(desktopBatches)) {
      const safari = config.projects?.find((project) => project.name === `desktop-safari-${name}`);
      const chrome = config.projects?.find((project) => project.name === name);
      expect(safari?.testMatch).toEqual(chrome?.testMatch);
      expect(safari?.grep).toEqual(chrome?.grep);
      expect(safari?.use).toMatchObject({
        browserName: "webkit",
        viewport: { width: 1280, height: 720 },
        hasTouch: false,
        isMobile: false,
        userAgent: devices["Desktop Safari"]?.userAgent,
      });
      expect(chrome?.use?.browserName).toBe("chromium");
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

function inputPage(engine: string, touch: boolean, supported = false) {
  const context = { browser: () => ({ browserType: () => ({ name: () => engine }) }) };
  configureTouch(context as unknown as BrowserContext, touch);
  const page = {
    context: () => context,
    keyboard: { press: vi.fn() },
    evaluate: vi.fn().mockResolvedValue(supported),
  };
  return { page, typed: page as unknown as Page };
}

it.each([
  ["webkit", false, "Alt+Tab", "Alt+Shift+Tab"],
  ["chromium", false, "Tab", "Shift+Tab"],
  ["webkit", true, "Tab", "Shift+Tab"],
] as const)("uses real focus keys for %s touch=%s", async (engine, touch, next, previous) => {
  const { page, typed } = inputPage(engine, touch);
  await pressTab(typed);
  await pressTab(typed, true);
  expect(page.keyboard.press.mock.calls).toEqual([[next], [previous]]);
  expect(page.evaluate).not.toHaveBeenCalled();
});

it("keeps unavailable WebKit CLS unmeasured and refuses to weaken Chromium CLS coverage", async () => {
  await expect(supportsLayoutShift(inputPage("webkit", false).typed)).resolves.toBe(false);
  await expect(supportsLayoutShift(inputPage("chromium", false).typed)).rejects.toThrow(
    "Chromium must expose layout-shift telemetry",
  );
  await expect(supportsLayoutShift(inputPage("chromium", false, true).typed)).resolves.toBe(true);
  await expect(supportsLayoutShift(inputPage("webkit", false, true).typed)).resolves.toBe(true);
});
