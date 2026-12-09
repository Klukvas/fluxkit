import type { Page } from "@playwright/test";
import { E2E_SEARCH_ENABLED } from "../support/env.ts";
import { expect, test } from "../support/fixtures.ts";
import { waitForHydration } from "../support/flows.ts";

test.use({ reducedMotion: "reduce" });

const productPath = "/en/p/demo-screwdriver";
const productName = "Demo Screwdriver";
const pendingBar = (page: Page) => page.locator("header .fk-navigation-pending");

async function holdProductNavigation(page: Page) {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let responseReady = false;
  await page.route(
    (url) => url.pathname === productPath,
    async (route) => {
      const request = route.request();
      const headers = request.headers();
      if (request.isNavigationRequest() || headers["rsc"] !== "1") {
        await route.continue();
        return;
      }
      // A warmed Router Cache could make the actual click skip the network. Hold only navigation, not prefetch.
      if (
        headers["next-router-prefetch"] !== undefined ||
        headers["next-router-segment-prefetch"] !== undefined ||
        (headers["purpose"] ?? headers["sec-purpose"])?.includes("prefetch")
      ) {
        await route.abort();
        return;
      }
      const response = await route.fetch();
      responseReady = true;
      await held;
      await route.fulfill({ response });
    },
  );
  return { release, responseReady: () => responseReady };
}

async function markDocument(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.documentElement.dataset["navigationFeedbackDocument"] = "original";
  });
}

async function expectProductCommitted(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { level: 1, name: productName })).toBeVisible();
  await Promise.all([
    expect(pendingBar(page)).toBeHidden({ timeout: 2_000 }),
    expect(page.getByRole("main")).not.toHaveAttribute("aria-busy", "true", { timeout: 2_000 }),
  ]);
  await expect(page.locator("html")).toHaveAttribute(
    "data-navigation-feedback-document",
    "original",
  );
}

test("the shell reveals delayed product navigation and clears it on commit", async ({ page }) => {
  const gate = await holdProductNavigation(page);
  const main = page.getByRole("main");
  const bar = pendingBar(page);
  const product = main.getByRole("link", { name: productName, exact: true });
  try {
    await page.goto("/en/c/demo-tools");
    await waitForHydration(page);
    await markDocument(page);
    await expect(bar).toHaveAttribute("hidden", "");
    await expect(main).not.toHaveAttribute("aria-busy", "true");

    const timing = await bar.evaluateHandle((barElement) => {
      const mainElement = document.querySelector("main");
      if (mainElement === null) throw new Error("Missing main landmark");

      return {
        delay: new Promise<number>((resolve) => {
          let start: number | undefined;
          const observer = new MutationObserver(() => {
            if (start === undefined && mainElement.getAttribute("aria-busy") === "true") {
              start = performance.now();
            }
            if (start !== undefined && !barElement.hasAttribute("hidden")) {
              observer.disconnect();
              resolve(performance.now() - start);
            }
          });
          observer.observe(mainElement, { attributeFilter: ["aria-busy"] });
          observer.observe(barElement, { attributeFilter: ["hidden"] });
        }),
      };
    });

    await product.click();
    await expect.poll(gate.responseReady).toBe(true);
    await expect(bar).toBeInViewport({ ratio: 0.9 });
    // From lg the header is not sticky: the bar must stay in view on a page scrolled past the header.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await expect(bar).toBeInViewport({ ratio: 0.9 });
    await expect(main).toHaveAttribute("aria-busy", "true");
    await expect(product).toBeVisible();
    // UX contract is 200 ms, with a small allowance for the DOM observer scheduling on CI.
    expect(await timing.evaluate(({ delay }) => delay)).toBeGreaterThanOrEqual(180);
    expect(await bar.evaluate((node) => getComputedStyle(node, "::after").animationName)).toBe(
      "none",
    );
  } finally {
    gate.release();
  }

  await expectProductCommitted(page);
});

test("clicking Catalog clears a held product navigation without leaving the page", async ({
  page,
}) => {
  const gate = await holdProductNavigation(page);
  const header = page.getByRole("banner");
  const main = page.getByRole("main");
  const bar = pendingBar(page);

  try {
    await page.goto("/en/catalog");
    await waitForHydration(page);
    await markDocument(page);
    await main.getByRole("link", { name: productName, exact: true }).click();
    await expect.poll(gate.responseReady).toBe(true);
    await expect(main).toHaveAttribute("aria-busy", "true");
    await expect(bar).not.toHaveAttribute("hidden", "");

    await header.getByRole("button", { name: "Categories", exact: true }).click();
    await header.getByRole("link", { name: "Catalog", exact: true }).click();
    await Promise.all([
      expect(main).not.toHaveAttribute("aria-busy", "true", { timeout: 2_000 }),
      expect(bar).toHaveAttribute("hidden", "", { timeout: 2_000 }),
    ]);
    await expect(page).toHaveURL(/\/en\/catalog$/);
    await expect(main.getByRole("heading", { level: 1, name: "Catalog" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute(
      "data-navigation-feedback-document",
      "original",
    );
  } finally {
    gate.release();
  }
});

test("opening the cart drawer does not mark the page busy", async ({ page }) => {
  await page.goto("/en/catalog");
  await waitForHydration(page);
  await page.getByRole("banner").getByRole("link", { name: /Cart/ }).click();
  await expect(page.getByRole("dialog", { name: /^Cart/ })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.locator("main")).not.toHaveAttribute("aria-busy", /.+/);
  await expect(pendingBar(page)).toHaveAttribute("hidden", "");
});

test("a mobile search suggestion starts feedback at the bottom of the scrolled sticky header", async ({
  page,
}) => {
  test.skip(!E2E_SEARCH_ENABLED, "needs the API with search on");
  await page.setViewportSize({ width: 390, height: 800 });
  const gate = await holdProductNavigation(page);

  try {
    await page.goto("/en/catalog");
    await waitForHydration(page);
    await markDocument(page);
    const header = page.getByRole("banner");
    // The toggle (a button once hydrated), not the open row's submit button of the same name.
    const toggle = header.locator('a[href="#site-search"][role="button"]');
    const bar = pendingBar(page);
    await page.mouse.wheel(0, 1200);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await header.getByRole("combobox", { name: "Search products" }).fill("screwdriver");
    await page.getByRole("option", { name: productName }).click();

    await expect.poll(gate.responseReady).toBe(true);
    await expect(page.getByRole("main")).toHaveAttribute("aria-busy", "true");
    await expect(bar).toBeInViewport({ ratio: 0.9 });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const headerBox = await header.boundingBox();
    const barBox = await bar.boundingBox();
    if (headerBox === null || barBox === null) throw new Error("Missing sticky header or bar box");
    expect(headerBox.y).toBe(0);
    expect(Math.abs(barBox.y - (headerBox.y + headerBox.height))).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
  } finally {
    gate.release();
  }

  await expectProductCommitted(page);
});
