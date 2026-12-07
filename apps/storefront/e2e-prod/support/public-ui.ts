import { assertViewportGeometry, activate, hasTouch } from "./mobile.ts";
import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures.ts";
import { message, type SmokeLocale } from "./messages.ts";

export async function noOverflow(page: Page): Promise<void> {
  assertViewportGeometry(
    {
      ...(await page.evaluate(() => ({
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
      }))),
      touch: await hasTouch(page),
    },
    page.viewportSize()?.width,
  );
}

export async function insideViewport(locator: Locator): Promise<void> {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  if (box === null) throw new Error("Expected a rendered control");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(locator.page().viewportSize()?.width ?? 0);
}

export async function openCatalogNavigation(page: Page, locale: SmokeLocale): Promise<Locator> {
  const header = page.getByRole("banner");
  const link = header.getByRole("link", { name: message(locale, "nav.catalog"), exact: true });
  if (!(await link.isVisible())) {
    const picker = header.getByRole("button", {
      name: message(locale, "nav.categories"),
      exact: true,
    });
    await activate(
      (await picker.isVisible())
        ? picker
        : header.getByRole("button", { name: message(locale, "nav.menu"), exact: true }),
    );
  }
  await expect(link).toBeVisible();
  return link;
}

/** Delay only application scripts; fallback retains the context's production network guard. */
export async function holdScripts(page: Page): Promise<() => void> {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/_next/static/chunks/**", async (route) => {
    if (route.request().resourceType() === "script") await gate;
    await route.fallback();
  });
  return release;
}
