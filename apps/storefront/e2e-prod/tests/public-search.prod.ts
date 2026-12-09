import { openSearch, submitSearch } from "../support/mobile-navigation.ts";
import { desktopViewport, activate, choose } from "../support/mobile.ts";
import { parseSearchForm, searchPath } from "../../src/lib/search-query";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { getProduct, waitForStorefront } from "../support/catalog.ts";
import { holdScripts, noOverflow } from "../support/public-ui.ts";
import { message } from "../support/messages.ts";

const box = (page: Page, locale: "uk" | "en") =>
  page
    .getByRole("banner")
    .getByRole("combobox", { name: message(locale, "searchBox.input"), exact: true });

test("suggestions expose keyboard selection, Escape retains words and Enter opens the selected product", async ({
  page,
  smoke,
}) => {
  const product = await getProduct(smoke.api, "demo-flavoured-syrup", "en");
  await page.goto("/en");
  await waitForStorefront(page);
  const input = box(page, "en");
  await test.step("Type one real title once and inspect its ARIA suggestion", async () => {
    await input.fill(product.title);
    const option = page.getByRole("option", { name: product.title, exact: true });
    await expect(option).toBeVisible();
    await expect(input).toHaveAttribute("aria-expanded", "true");
    await expect(input).toHaveAttribute("aria-controls", /.+/);
    await input.press("ArrowDown");
    await expect(option).toHaveAttribute("aria-selected", "true");
    await expect(input).toHaveAttribute(
      "aria-activedescendant",
      (await option.getAttribute("id")) ?? "",
    );
    await expect(input).toBeFocused();
    await input.press("Escape");
    await expect(input).toHaveValue(product.title);
    await expect(input).toHaveAttribute("aria-expanded", "false");
    await input.press("ArrowDown");
    await submitSearch(input, "en");
    await expect(page).toHaveURL(new RegExp(`/en/p/${product.slug}`));
    await expect(page.locator("main h1")).toHaveText(product.title);
  });
});

for (const path of ["/uk", "/uk/catalog", "/uk/account/login"]) {
  test(`${path}: search words typed before hydration survive and produce suggestions`, async ({
    page,
    smoke,
  }) => {
    const product = await getProduct(smoke.api);
    const release = await holdScripts(page);
    try {
      await test.step("Hold application scripts and type into the server-rendered header", async () => {
        await page.goto(path, { waitUntil: "commit" });
        const input = box(page, "uk");
        await input.fill(product.title.slice(0, -1));
        expect(
          await input.evaluate((node) =>
            Object.keys(node).some((key) => key.startsWith("__reactProps")),
          ),
        ).toBe(false);
      });
    } finally {
      release();
    }
    await test.step("Hydrate the original input and request the complete word", async () => {
      await waitForStorefront(page);
      const input = box(page, "uk");
      await expect(input).toHaveValue(product.title.slice(0, -1));
      await input.press("End");
      await input.pressSequentially(product.title.slice(-1));
      await expect(page.getByRole("option", { name: product.title, exact: true })).toBeVisible();
    });
  });
}

test.describe("native public controls", () => {
  test.use({ javaScriptEnabled: false });
  test(
    "without JavaScript search, list views, category disclosure and dark theme render",
    { tag: "@mobile" },
    async ({ page, smoke, context }) => {
      const product = await getProduct(smoke.api, "demo-flavoured-syrup", "en");
      await context.addCookies([{ name: "fluxkit_theme", value: "dark", url: smoke.baseURL }]);
      await test.step("Submit the server-rendered GET search form", async () => {
        await page.goto("/en");
        const input = await openSearch(page, "en");
        await input.fill(product.title);
        await submitSearch(input, "en");
        await expect(page).toHaveURL(/\/en\/search\?q=/);
        await expect(
          page
            .getByRole("main")
            .getByRole("article")
            .getByRole("heading")
            .filter({ hasText: product.title })
            .first(),
        ).toBeVisible();
        await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
        await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
        await page.waitForLoadState("load");
        await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
      });
      await test.step("Use the native view links and category disclosure on a phone", async () => {
        await desktopViewport(page, { width: 375, height: 812 });
        await page.goto("/uk/catalog");
        const group = page.getByRole("group", {
          name: message("uk", "catalog.view.label"),
          exact: true,
        });
        await activate(
          group.getByRole("link", { name: message("uk", "catalog.view.list"), exact: true }),
        );
        await expect(page).toHaveURL(/view=list/);
        await expect(
          group.getByRole("link", { name: message("uk", "catalog.view.list"), exact: true }),
        ).toHaveAttribute("aria-current", "true");
        await noOverflow(page);
        const filterLink = page.getByRole("link", {
          name: message("uk", "search.filters.title"),
          exact: true,
        });
        await activate(filterLink);
        const filters = page.locator("#search-filters-panel");
        const category = filters.getByRole("group", {
          name: message("uk", "search.facet.category"),
          exact: true,
        });
        const disclosure = category.locator("xpath=ancestor::details[1]");
        if ((await disclosure.getAttribute("open")) === null)
          await activate(disclosure.locator("summary"));
        const selectedCategory = category.getByRole("checkbox").first();
        await choose(selectedCategory);
        const categoryValue = await selectedCategory.getAttribute("value");
        let nativeURL: URL | undefined;
        const nativeFormRequest = (url: URL) =>
          url.origin === smoke.baseURL &&
          url.pathname === "/uk/catalog" &&
          url.searchParams.has("priceMin");
        await page.route(nativeFormRequest, async (route) => {
          expect(route.request().isNavigationRequest()).toBe(true);
          expect(route.request().method()).toBe("GET");
          nativeURL = new URL(route.request().url());
          await route.fulfill({
            status: 200,
            contentType: "text/html",
            body: "<!doctype html><title>Captured native search</title>",
          });
        });
        await activate(
          filters.getByRole("button", { name: message("uk", "search.filters.apply"), exact: true }),
        );
        await expect.poll(() => nativeURL !== undefined).toBe(true);
        if (nativeURL === undefined) throw new Error("Native filter request was not captured");
        expect(nativeURL.searchParams.get("view")).toBe("list");
        expect(nativeURL.searchParams.getAll("f")).toEqual([categoryValue]);
        const normalized = parseSearchForm(nativeURL.searchParams.entries(), 2);
        expect(normalized.ok).toBe(true);
        if (!normalized.ok) throw new Error("Native filter form contains invalid fields");
        await page.unroute(nativeFormRequest);
        // The guard forbids redirects: inspect native serialization locally, then read the canonical result separately.
        await page.goto(`/uk${searchPath(normalized.query, "/catalog")}`);
        await expect(page).toHaveURL(
          (url) =>
            url.searchParams.get("view") === "list" &&
            url.searchParams.getAll("f").includes(categoryValue ?? ""),
        );
        await activate(
          page.getByRole("link", {
            name: message("uk", "search.filters.withCount", { count: 1 }),
            exact: true,
          }),
        );
        await expect(category.getByRole("checkbox").first()).toBeChecked();
        // The native :target panel is inline and has no scripted sheet close control.
        // Following the current view link keeps its query and leaves the panel's hash target.
        await expect(filters).toBeVisible();
        await activate(
          group.getByRole("link", { name: message("uk", "catalog.view.list"), exact: true }),
        );
        await expect(page).toHaveURL(
          (url) =>
            url.hash === "" &&
            url.searchParams.get("view") === "list" &&
            url.searchParams.getAll("f").includes(categoryValue ?? ""),
        );
        await expect(filters).toBeHidden();
        await expect(page.getByRole("main").getByRole("article").first()).toBeVisible();
        const sort = page.getByRole("button", {
          name: new RegExp(`^${message("uk", "search.sort.label")} `),
        });
        await activate(sort);
        await activate(
          page
            .locator("details")
            .filter({ has: sort })
            .getByRole("link", { name: message("uk", "search.sort.price_asc"), exact: true }),
        );
        await expect(page).toHaveURL(
          (url) =>
            url.searchParams.get("view") === "list" &&
            url.searchParams.get("sort") === "price_asc" &&
            url.searchParams.has("f"),
        );
        const menu = page
          .getByRole("banner")
          .getByRole("button", { name: message("uk", "nav.menu"), exact: true });
        await activate(menu);
        await expect(
          page
            .getByRole("banner")
            .getByRole("link", { name: message("uk", "nav.catalog"), exact: true }),
        ).toBeVisible();
        await activate(
          page
            .getByRole("banner")
            .getByRole("link", { name: message("uk", "nav.search"), exact: true }),
        );
        await expect(box(page, "uk")).toBeVisible();
      });
    },
  );
});

test.describe("native theme preference form", () => {
  test.use({ javaScriptEnabled: false });
  test("the native theme control encodes only its enum choice and same-page return before network", async ({
    page,
    smoke,
    context,
  }) => {
    await context.addCookies([{ name: "fluxkit_theme", value: "dark", url: smoke.baseURL }]);
    await page.goto("/en/catalog");
    await test.step("Inspect the server-rendered current choice and native form contract", async () => {
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      const toLight = page.getByRole("banner").getByRole("button", {
        name: message("en", "theme.toLight"),
        exact: true,
      });
      await expect(toLight).toBeVisible();
      const form = toLight.locator("xpath=ancestor::form");
      await expect(form).toHaveAttribute("method", "post");
      await expect(form).toHaveAttribute("action", "/theme");
      await expect(toLight).toHaveAttribute("name", "mode");
      await expect(toLight).toHaveAttribute("value", "light");
      let captured: { method: string; body: string; url: string } | undefined;
      // Consume only this native preference navigation locally; no production write or redirect is forwarded.
      await page.route(`${smoke.baseURL}/theme`, async (route) => {
        const request = route.request();
        captured = { method: request.method(), body: request.postData() ?? "", url: request.url() };
        await route.abort("blockedbyclient");
      });
      await activate(toLight);
      await expect.poll(() => captured !== undefined).toBe(true);
      expect(captured?.method).toBe("POST");
      expect(captured?.url).toBe(`${smoke.baseURL}/theme`);
      expect([...new URLSearchParams(captured?.body)]).toEqual([
        ["return", "/en/catalog"],
        ["mode", "light"],
      ]);
    });
  });
});

test(
  "touch search suggestions open the selected real product",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    const product = await getProduct(smoke.api);
    await page.goto("/uk");
    await waitForStorefront(page);
    const input = await openSearch(page, "uk");
    await input.fill(product.title);
    const option = page
      .getByRole("listbox")
      .getByRole("option")
      .filter({ hasText: product.title })
      .first();
    await expect(option).toBeVisible();
    await activate(option);
    await expect(page).toHaveURL((url) => url.pathname === `/uk/p/${product.slug}`);
    await expect(page.locator("main h1")).toHaveText(product.title);
    await noOverflow(page);
  },
);
