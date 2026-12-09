import { hasTouch, activate, desktopViewport } from "../support/mobile.ts";
import { openSearch, openLocale, submitSearch } from "../support/mobile-navigation.ts";
import type { Cart } from "@fluxkit/api-client";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import {
  addProductToCart,
  getProduct,
  openAvailableProduct,
  productCards,
  publicJson,
  selectVariant,
  uah,
  waitForStorefront,
} from "../support/catalog.ts";
import { collectBrowserErrors } from "../support/console.ts";
import { message, type SmokeLocale } from "../support/messages.ts";

async function openNavigation(page: Page, locale: SmokeLocale = "uk"): Promise<void> {
  const header = page.getByRole("banner");
  const catalog = header.getByRole("link", { name: message(locale, "nav.catalog"), exact: true });
  if (await catalog.isVisible()) return;
  const picker = header.getByRole("button", {
    name: message(locale, "nav.categories"),
    exact: true,
  });
  const menu = header.getByRole("button", { name: message(locale, "nav.menu"), exact: true });
  await activate((await picker.isVisible()) ? picker : menu);
  await expect(catalog).toBeVisible();
}

test(
  "home header opens the catalog without browser errors or server failures",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    const browserErrors = collectBrowserErrors(page, smoke.baseURL);
    const serverFailures: string[] = [];
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (url.origin === smoke.baseURL && response.status() >= 500)
        serverFailures.push(`${response.status()} ${url.pathname}`);
    });
    await test.step("Open the Ukrainian home page and inspect the header", async () => {
      expect((await page.goto("/uk"))?.status()).toBe(200);
      await waitForStorefront(page);
      await expect(page.locator("html")).toHaveAttribute("lang", "uk");
      await expect(page.getByRole("banner")).toContainText(message("uk", "site.name"));
      await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeVisible();
    });
    await test.step("Use the header catalog link and check runtime health", async () => {
      await openNavigation(page);
      await activate(
        page
          .getByRole("banner")
          .getByRole("link", { name: message("uk", "nav.catalog"), exact: true }),
      );
      await expect(page).toHaveURL(/\/uk\/catalog$/);
      await expect(
        page.getByRole("heading", { level: 1, name: message("uk", "catalog.title"), exact: true }),
      ).toBeVisible();
      await expect(productCards(page).first()).toBeVisible();
      await page.waitForLoadState("load");
      expect(browserErrors()).toEqual([]);
      expect(serverFailures).toEqual([]);
    });
  },
);

test(
  "catalog cards display UAH prices, page when offered and open a product",
  { tag: "@mobile" },
  async ({ page }) => {
    await test.step("Read real product cards and their hryvnia prices", async () => {
      expect((await page.goto("/uk/catalog"))?.status()).toBe(200);
      await expect(productCards(page).first()).toBeVisible();
      expect(await productCards(page).count()).toBeGreaterThan(0);
      await expect(productCards(page).first()).toContainText(/₴|грн\.?|UAH/);
    });
    await test.step("Follow the next page if the live catalog offers one", async () => {
      const next = page
        .getByRole("navigation", {
          name: new RegExp(
            `${message("uk", "catalog.pagination.label")}|${message("uk", "search.pagination.label")}`,
          ),
        })
        .getByRole("link", { name: message("uk", "catalog.pagination.next"), exact: true });
      if (await next.isVisible()) {
        const before = await productCards(page).first().getByRole("heading").textContent();
        await activate(next);
        await expect(page).toHaveURL(/(?:\?|&)page=2(?:&|$)/);
        await expect(productCards(page).first().getByRole("heading")).not.toHaveText(before ?? "");
      } else {
        test.info().annotations.push({
          type: "catalog",
          description: "The catalog fits one page; no next-page control is offered.",
        });
      }
    });
    await test.step("Open a product through its card title", async () => {
      const link = productCards(page).first().getByRole("heading").getByRole("link");
      const href = await link.getAttribute("href");
      expect(href).toMatch(/^\/uk\/p\//);
      await activate(link);
      await expect(page).toHaveURL(new RegExp("/uk/p/"));
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator("[data-product-summary]")).toContainText(/₴|грн\.?|UAH/);
    });
  },
);

test(
  "product options select an available SKU and add it at the public price",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    const selected =
      await test.step("Discover and select another available syrup variant", async () => {
        const initial = await openAvailableProduct(page, smoke.api);
        const variant = initial.product.variants.find(
          (item) => item.availability === "in_stock" && item.id !== initial.variant.id,
        );
        expect(
          variant,
          "The flavoured syrup exposes another available option combination",
        ).toBeDefined();
        if (variant === undefined)
          throw new Error("The demo syrup has no second available variant");
        await selectVariant(page, initial.product, variant);
        return { product: initial.product, variant };
      });
    await test.step("Verify the selected price and add through the product form", async () => {
      expect(selected.product.options.length).toBeGreaterThan(0);
      await expect(page.locator("[data-product-summary]")).toContainText(
        uah(selected.variant.price.amount),
      );
      await addProductToCart(page, selected);
      const cart = await publicJson<Cart>(smoke.api, "/store/cart?locale=uk");
      expect(cart.lines).toHaveLength(1);
      expect(cart.lines[0]).toMatchObject({
        variantId: selected.variant.id,
        quantity: 1,
        unitPrice: { amount: selected.variant.price.amount, currency: "UAH" },
      });
    });
  },
);

test(
  "header search finds the real localized syrup and shows the empty state for nonsense",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    const syrup = await getProduct(smoke.api);
    await page.goto("/uk");
    await waitForStorefront(page);
    await test.step("Search for the actual localized catalog title", async () => {
      const search = await openSearch(page, "uk");
      await search.fill(syrup.title);
      await submitSearch(search, "uk");
      await expect(page).toHaveURL(/\/uk\/search\?q=/);
      const results = page.getByRole("list", {
        name: message("uk", "search.list.label"),
        exact: true,
      });
      await expect(
        results.getByRole("heading").filter({ hasText: syrup.title }).first(),
      ).toBeVisible();
    });
    await test.step("Submit a non-matching word and verify a useful empty state", async () => {
      const search = await openSearch(page, "uk");
      await search.fill("zzfluxsmokenomatchqq");
      await submitSearch(search, "uk");
      await expect(
        page.getByRole("heading", { name: message("uk", "search.empty.title"), exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("main").getByRole("article")).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: message("uk", "search.empty.catalog"), exact: true }),
      ).toBeVisible();
    });
  },
);

test(
  "language selection returns uk to en to uk on the same catalog page",
  { tag: "@mobile" },
  async ({ page }) => {
    await page.goto("/uk/catalog?sort=price_asc");
    await waitForStorefront(page);
    for (const [from, to] of [
      ["uk", "en"],
      ["en", "uk"],
    ] as const) {
      await test.step(`Switch ${from} to ${to} while preserving the page and sort`, async () => {
        await openLocale(page, from);
        const link = page
          .getByRole("banner")
          .getByRole("link", { name: message(from, `locale.name.${to}`), exact: true });
        await expect(link).toHaveAttribute("href", `/${to}/catalog?sort=price_asc`);
        await activate(link);
        await expect(page).toHaveURL(new RegExp(`/${to}/catalog\\?sort=price_asc$`));
        await expect(page.locator("html")).toHaveAttribute("lang", to);
        await expect(
          page.getByRole("heading", { level: 1, name: message(to, "catalog.title"), exact: true }),
        ).toBeVisible();
      });
    }
  },
);

for (const path of ["/uk/p/fluxkit-smoke-missing-product", "/uk/fluxkit-smoke-missing-page"]) {
  test(`${path} returns a real HTTP 404`, async ({ page }) => {
    await test.step("Read the missing page and its localized not-found response", async () => {
      expect((await page.goto(path))?.status()).toBe(404);
      await expect(
        page.getByRole("heading", { level: 1, name: message("uk", "notFound.title"), exact: true }),
      ).toBeVisible();
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
      await expect(
        page.getByRole("link", { name: message("uk", "notFound.home"), exact: true }).first(),
      ).toBeVisible();
    });
  });
}

test(
  "mobile menu and product add work at 375 by 812",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    await desktopViewport(page, { width: 375, height: 812 });
    await test.step("Open the mobile navigation and follow the catalog link", async () => {
      await page.goto("/uk");
      await waitForStorefront(page);
      const menu = page
        .getByRole("banner")
        .getByRole("button", { name: message("uk", "nav.menu"), exact: true });
      await activate(menu);
      await expect(menu).toHaveAttribute("aria-expanded", "true");
      await activate(
        page
          .getByRole("banner")
          .getByRole("link", { name: message("uk", "nav.catalog"), exact: true }),
      );
      await expect(page).toHaveURL(/\/uk\/catalog$/);
      await expect(productCards(page).first()).toBeVisible();
    });
    await test.step("Select an available variant and add from the mobile product form", async () => {
      const selected = await openAvailableProduct(page, smoke.api);
      await addProductToCart(page, selected);
      await expect(
        page.getByRole("dialog").filter({
          has: page.getByRole("link", { name: message("uk", "cart.drawer.viewCart"), exact: true }),
        }),
      ).toContainText(selected.product.title);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        page.viewportSize()?.width ?? 0,
      );
    });
  },
);

for (const locale of ["uk", "en"] as const) {
  test(`${locale}: missing category and page use localized title, home link and noindex`, async ({
    page,
  }) => {
    for (const path of [
      `/${locale}/c/fluxkit-smoke-missing-category`,
      `/${locale}/fluxkit-smoke-missing-page`,
    ]) {
      await test.step(`Inspect the real 404 at ${path}`, async () => {
        expect((await page.goto(path))?.status()).toBe(404);
        const title = message(locale, "notFound.title");
        await expect(page.locator("main h1")).toHaveText(title);
        await expect(page.locator("html")).toHaveAttribute("lang", locale);
        await expect(page).toHaveTitle(new RegExp(`^${title}`));
        await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
        await expect(
          page
            .getByRole("main")
            .getByRole("link", { name: message(locale, "notFound.home"), exact: true }),
        ).toHaveAttribute("href", `/${locale}`);
      });
    }
  });
}

test(
  "catalog rows keep equal card heights and readable nonwrapping prices at desktop and phone widths",
  { tag: "@mobile" },
  async ({ page }) => {
    for (const width of (await hasTouch(page)) ? [page.viewportSize()?.width ?? 0] : [1280, 375]) {
      await test.step(`Inspect actual card geometry at ${width}px`, async () => {
        await desktopViewport(page, { width, height: 812 });
        await page.goto("/uk/catalog");
        await waitForStorefront(page);
        await page.evaluate(() => document.fonts.ready);
        const cards = productCards(page);
        const boxes = await cards.evaluateAll((nodes) =>
          nodes.map((node) => {
            const rect = node.getBoundingClientRect();
            return { top: Math.round(rect.top), height: rect.height };
          }),
        );
        expect(boxes.length).toBeGreaterThan(1);
        const firstRow = boxes.filter((box) => box.top === boxes[0]?.top);
        expect(
          Math.max(...firstRow.map((box) => box.height)) -
            Math.min(...firstRow.map((box) => box.height)),
        ).toBeLessThanOrEqual(1);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
        ).toBeLessThanOrEqual(0);
        for (const card of (await cards.all()).slice(0, 4)) {
          const prices = await card.locator("span").evaluateAll((nodes) =>
            nodes
              .filter(
                (node) => /₴|UAH/.test(node.textContent ?? "") && node.childElementCount === 0,
              )
              .map((node) => ({
                height: node.getBoundingClientRect().height,
                line: Number.parseFloat(getComputedStyle(node).lineHeight),
              })),
          );
          expect(prices.length).toBeGreaterThan(0);
          for (const price of prices) expect(price.height).toBeLessThanOrEqual(price.line + 1);
        }
      });
    }
  },
);
