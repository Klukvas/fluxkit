import { pressTab } from "../support/keyboard-input.ts";
import { hasTouch, pressOrTap, activate, choose, desktopViewport } from "../support/mobile.ts";
import type { Cart, SearchResult, StoreConfig } from "@fluxkit/api-client";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import {
  chooseAvailableProduct,
  facetDisclosure,
  findUnavailableProduct,
  getProduct,
  productCards,
  publicJson,
  selectVariant,
  waitForStorefront,
} from "../support/catalog.ts";
import { message } from "../support/messages.ts";

async function resultCount(page: Page): Promise<number> {
  const text = await page.locator("#search-results-heading").textContent();
  const count = Number(text?.match(/\d+/)?.[0]);
  expect(Number.isInteger(count)).toBe(true);
  return count;
}

async function chooseSort(page: Page, sort: "price_asc" | "price_desc"): Promise<void> {
  const summary = page.getByRole("button", {
    name: new RegExp(`^${message("uk", "search.sort.label")} `),
  });
  await activate(summary);
  await activate(
    page
      .locator("details")
      .filter({ has: summary })
      .getByRole("link", {
        name: message("uk", `search.sort.${sort}`),
        exact: true,
      }),
  );
  await expect(page).toHaveURL(new RegExp(`(?:\\?|&)sort=${sort}(?:&|$)`));
  await expect(page.locator("#search-results-heading")).toBeFocused();
}

test("catalog facets narrow the results and reset to the full list", async ({ page, smoke }) => {
  const baseline = await publicJson<SearchResult>(
    smoke.api,
    "/store/search?locale=uk&groupBy=listing",
  );
  const facet = baseline.facets.find((item) => item.key === "category");
  const value = facet?.values.find(
    (item) =>
      item.label !== null && item.count !== null && item.count > 0 && item.count < baseline.total,
  );
  expect(
    value,
    "The coffee demo must expose a category facet that narrows its catalog",
  ).toBeDefined();
  if (value === undefined || value.label === null)
    throw new Error("No narrowing category facet in the public catalog");
  await page.goto("/uk/catalog");
  await waitForStorefront(page);
  const total = await resultCount(page);
  await test.step("Select a live category facet and apply it", async () => {
    const filters = page.getByRole("complementary", {
      name: message("uk", "search.filters.title"),
      exact: true,
    });
    // The cart badge can hydrate before this independently streamed search island.
    await expect(filters.locator("form")).toHaveJSProperty("noValidate", true);
    const disclosure = facetDisclosure(page, filters, message("uk", "search.facet.category"));
    if ((await disclosure.getAttribute("open")) === null)
      await activate(disclosure.locator("summary"));
    const group = disclosure.getByRole("group", {
      name: message("uk", "search.facet.category"),
      exact: true,
    });
    // The accessible name includes the API's count, while its label is the localized category name.
    const checkbox = group.getByRole("checkbox", {
      name: new RegExp(`^${escapeRegex(value.label ?? "")}(?: \\(\\d+\\))?$`),
    });
    await choose(checkbox);
    await activate(
      filters.getByRole("button", { name: message("uk", "search.filters.apply"), exact: true }),
    );
    await expect(page).toHaveURL(
      new RegExp(`(?:\\?|&)f=category%3A${encodeURIComponent(value.code)}(?:&|$)`),
    );
    await expect(page.locator("#search-results-heading")).toBeFocused();
    const narrowed = await resultCount(page);
    expect(narrowed).toBeGreaterThan(0);
    expect(narrowed).toBeLessThan(total);
    await expect(
      page.getByRole("list", { name: message("uk", "search.filters.selected"), exact: true }),
    ).toContainText(value.label ?? "");
  });
  await test.step("Clear the chosen facet and restore the unfiltered result count", async () => {
    await activate(
      page.getByRole("link", { name: message("uk", "search.filters.clear"), exact: true }).first(),
    );
    await expect(page).toHaveURL(/\/uk\/catalog$/);
    expect(await resultCount(page)).toBe(total);
    await expect(
      page.getByRole("list", { name: message("uk", "search.filters.selected"), exact: true }),
    ).toHaveCount(0);
  });
});

test(
  "price sorting changes card order and agrees with the public search results",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    await page.goto("/uk/catalog");
    await waitForStorefront(page);
    const orders: string[][] = [];
    for (const sort of ["price_asc", "price_desc"] as const) {
      await test.step(`Choose ${sort} and verify the displayed ordering`, async () => {
        await chooseSort(page, sort);
        const expected = await publicJson<SearchResult>(
          smoke.api,
          `/store/search?locale=uk&groupBy=listing&sort=${sort}`,
        );
        expect(expected.items.length).toBeGreaterThan(1);
        const titles = expected.items.map((item) =>
          item.listingOption == null
            ? item.title
            : message("uk", "catalog.card.splitTitle", {
                title: item.title,
                value: item.listingOption.valueName,
              }),
        );
        await expect(productCards(page).getByRole("heading")).toHaveText(titles);
        orders.push(titles);
      });
    }
    expect(orders[0]).not.toEqual(orders[1]);
  },
);

test("an unavailable SKU cannot be added to the cart", async ({ page, smoke }) => {
  const selected =
    await test.step("Discover an out-of-stock variant using public catalog reads", () =>
      findUnavailableProduct(smoke.api));
  test.skip(
    selected === undefined,
    "No unavailable sellable SKU found in the live public catalog's bounded discovery; no inventory is changed for this check.",
  );
  if (selected === undefined) return;
  await test.step("Select that exact SKU and verify its unavailable purchase state", async () => {
    await page.goto(`/uk/p/${selected.product.slug}`);
    await selectVariant(page, selected.product, selected.variant);
    await expect(page.locator("#product-availability")).toHaveText(
      message("uk", "availability.out_of_stock"),
    );
    const add = page.locator("[data-product-summary]").getByRole("button", {
      name: message("uk", "availability.out_of_stock"),
      exact: true,
    });
    await expect(add).toBeDisabled();
    const cart = await publicJson<Cart>(smoke.api, "/store/cart?locale=uk");
    expect(cart.lines).toEqual([]);
  });
});

test("the cart calculates prices and rejects quantity zero at the public boundary", async ({
  smoke,
}) => {
  const selected = await chooseAvailableProduct(smoke.api);
  await test.step("Reject quantity zero without creating a cart line", async () => {
    const response = await smoke.api.fetch("/store/cart/items?locale=uk", {
      method: "POST",
      data: { variantId: selected.variant.id, quantity: 0 },
    });
    expect(response.status()).toBe(400);
    const problem = (await response.json()) as {
      code: string;
      errors: { path: string; code: string; message: string }[];
    };
    expect(problem.code).toBe("validation_failed");
    expect(problem.errors).toContainEqual(
      expect.objectContaining({
        path: "quantity",
        code: "invalid_quantity",
        message: expect.any(String),
      }),
    );
    expect((await publicJson<Cart>(smoke.api, "/store/cart?locale=uk")).lines).toEqual([]);
  });
  await test.step("Use only variant and quantity while the server returns unit price and totals", async () => {
    const response = await smoke.api.fetch("/store/cart/items?locale=uk", {
      method: "POST",
      data: { variantId: selected.variant.id, quantity: 2 },
    });
    expect(response.status()).toBe(200);
    const cart = (await response.json()) as Cart;
    expect(cart.lines).toHaveLength(1);
    expect(cart.lines[0]).toMatchObject({
      variantId: selected.variant.id,
      quantity: 2,
      unitPrice: { amount: selected.variant.price.amount, currency: "UAH" },
      lineTotal: { amount: selected.variant.price.amount * 2, currency: "UAH" },
    });
    expect(cart.subtotal).toEqual({ amount: selected.variant.price.amount * 2, currency: "UAH" });
    expect(cart.total).toEqual(cart.subtotal);
    const changed = await smoke.api.fetch(`/store/cart/items/${selected.variant.id}?locale=uk`, {
      method: "PATCH",
      data: { quantity: 3 },
    });
    expect(changed.status()).toBe(200);
    const updated = (await changed.json()) as Cart;
    expect(updated.lines[0]?.quantity).toBe(3);
    expect(updated.total).toEqual({ amount: selected.variant.price.amount * 3, currency: "UAH" });
  });
});

const privateKeys = new Set([
  "optionSignature",
  "isDefault",
  "barcode",
  "position",
  "status",
  "createdAt",
  "updatedAt",
  "isInternal",
  "isVisibleOnStorefront",
  "onHand",
  "reserved",
  "inventoryLevels",
  "stockMovements",
  "trackInventory",
  "allowBackorder",
  "passwordHash",
  "tokenHash",
  "stack",
  "sql",
]);

function privateFields(value: unknown, path = ""): string[] {
  if (typeof value !== "object" || value === null) return [];
  if (Array.isArray(value))
    return value.flatMap((entry, index) => privateFields(entry, `${path}[${index}]`));
  return Object.entries(value).flatMap(([key, entry]) => [
    ...(privateKeys.has(key) ? [`${path}.${key}`] : []),
    ...privateFields(entry, `${path}.${key}`),
  ]);
}

test("public product responses omit internal data and ordinary API errors omit stack traces", async ({
  smoke,
}) => {
  await test.step("Read a demo product with a known internal supplier attribute", async () => {
    const cup = await getProduct(smoke.api, "paper-cup-single-wall-white");
    expect(cup.variants.length).toBeGreaterThan(0);
    expect(Object.keys(cup.attributes).length).toBeGreaterThan(0);
    expect(cup.attributeDefinitions.some((definition) => definition.code === "supplier_code")).toBe(
      false,
    );
    const serialized = JSON.stringify(cup);
    expect(serialized).not.toContain("supplier_code");
    expect(serialized).not.toContain("SUP-CP-0101");
    expect(privateFields(cup)).toEqual([]);
    for (const variant of cup.variants) {
      expect(variant.price.currency).toBe("UAH");
      expect(Number.isSafeInteger(variant.price.amount)).toBe(true);
    }
  });
  await test.step("Check documented missing-product and invalid-pagination errors", async () => {
    for (const [path, status, code] of [
      ["/store/products/fluxkit-smoke-missing-product?locale=uk", 404, "not_found"],
      ["/store/products?locale=uk&limit=0", 400, "validation_failed"],
    ] as const) {
      const response = await smoke.api.fetch(path);
      expect(response.status()).toBe(status);
      expect(response.headers()["content-type"]).toContain("application/problem+json");
      const problem = (await response.json()) as Record<string, unknown>;
      expect(problem["status"]).toBe(status);
      expect(problem["code"]).toBe(code);
      // Problem.status is public; every other private key remains forbidden.
      const details = Object.fromEntries(
        Object.entries(problem).filter(([key]) => key !== "status"),
      );
      expect(privateFields(details)).toEqual([]);
      expect(JSON.stringify(details)).not.toMatch(
        /node_modules|at \w+ \([^)]*:\d+:\d+\)|SELECT .* FROM|postgresql:\/\//i,
      );
    }
  });
});

test("the public shop config agrees with the target currency and locales", async ({ smoke }) => {
  await test.step("Read the documented public configuration", async () => {
    const config = await publicJson<StoreConfig>(smoke.api, "/store/config");
    expect(config.currency).toBe("UAH");
    expect(config.defaultLocale).toBe("uk");
    expect(config.locales).toEqual(expect.arrayContaining(["uk", "en"]));
    expect(config.search).toBe(true);
  });
});

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("list view preserves real filters, sort and locale while the canonical stays plain", async ({
  page,
  smoke,
}) => {
  const results = await publicJson<SearchResult>(
    smoke.api,
    "/store/search?locale=uk&groupBy=listing",
  );
  const facet = results.facets.find((facet) => facet.key === "category");
  const value = facet?.values.find(
    (value) => value.count !== null && value.count > 0 && value.label !== null,
  );
  expect(value).toBeDefined();
  if (value === undefined) throw new Error("No live category facet");
  await page.goto("/uk/catalog");
  await waitForStorefront(page);
  await test.step("Switch grid to list and retain the same listing groups", async () => {
    const count = await productCards(page).count();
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
    await expect(productCards(page)).toHaveCount(count);
    const lefts = await productCards(page).evaluateAll((cards) =>
      cards.map((card) => card.getBoundingClientRect().left),
    );
    expect(new Set(lefts).size).toBe(1);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /\/uk\/catalog$/);
  });
  await test.step("Apply a category, choose a sort and switch language with the full query", async () => {
    const filters = page.getByRole("complementary", {
      name: message("uk", "search.filters.title"),
      exact: true,
    });
    // The cart badge can hydrate before this independently streamed search island.
    await expect(filters.locator("form")).toHaveJSProperty("noValidate", true);
    const disclosure = facetDisclosure(page, filters, message("uk", "search.facet.category"));
    if ((await disclosure.getAttribute("open")) === null)
      await activate(disclosure.locator("summary"));
    await choose(
      disclosure.getByRole("checkbox", {
        name: new RegExp(`^${escapeRegex(value.label ?? "")}(?: \\(\\d+\\))?$`),
      }),
    );
    await activate(
      filters.getByRole("button", { name: message("uk", "search.filters.apply"), exact: true }),
    );
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get("view") === "list" &&
        url.searchParams.getAll("f").includes(`category:${value.code}`),
    );
    await chooseSort(page, "price_desc");
    const query = new URL(page.url()).search;
    const control = page.getByRole("banner").getByRole("button", {
      name: message("uk", "locale.switcher.current", { name: message("uk", "locale.name.uk") }),
      exact: true,
    });
    await activate(control);
    const english = page
      .getByRole("banner")
      .getByRole("link", { name: message("uk", "locale.name.en"), exact: true });
    await expect(english).toHaveAttribute("href", `/en/catalog${query}`);
    await activate(english);
    await expect(page).toHaveURL((url) => url.pathname === "/en/catalog" && url.search === query);
    await activate(
      page.getByRole("link", { name: message("en", "search.filters.clear"), exact: true }).first(),
    );
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get("sort") === "price_desc" &&
        url.searchParams.get("view") === "list" &&
        !url.searchParams.has("f"),
    );
  });
});

test("a real variant facet displays the matching offer and preselects its representative SKU", async ({
  page,
  smoke,
}) => {
  const baseline = await publicJson<SearchResult>(
    smoke.api,
    "/store/search?locale=uk&groupBy=listing",
  );
  const facet = baseline.facets.find(
    (facet) => facet.key.startsWith("opt.") && facet.values.length > 0,
  );
  const value = facet?.values[0];
  test.skip(
    facet === undefined || value === undefined,
    "No option facet available in the live catalog; no product type is changed.",
  );
  if (facet === undefined || value === undefined) return;
  const filter = `${facet.key}:${value.code}`;
  const result = await publicJson<SearchResult>(
    smoke.api,
    `/store/search?locale=uk&groupBy=listing&f=${encodeURIComponent(filter)}`,
  );
  const item = result.items.find((item) => item.match != null);
  expect(item).toBeDefined();
  if (item === undefined || item.match == null)
    throw new Error("No matching variant for a public option facet");
  await page.goto(`/uk/catalog?f=${encodeURIComponent(filter)}`);
  await test.step("Check the card's matched price, availability and exact representative link", async () => {
    const title =
      item.listingOption == null
        ? item.title
        : message("uk", "catalog.card.splitTitle", {
            title: item.title,
            value: item.listingOption.valueName,
          });
    const card = productCards(page).filter({
      has: page.getByRole("heading", { name: title, exact: true }),
    });
    const link = card.getByRole("heading").getByRole("link");
    const href = await link.getAttribute("href");
    if (href === null) throw new Error("Matching card has no product address");
    const url = new URL(href, smoke.baseURL);
    for (const option of item.match?.optionValues ?? [])
      expect(url.searchParams.get(`opt.${option.optionCode}`)).toBe(option.valueCode);
    const expectedPrice = new Intl.NumberFormat("uk", {
      style: "currency",
      currency: "UAH",
    }).format((item.match?.price.from ?? 0) / 100);
    await expect(card).toContainText(expectedPrice);
    if (item.match?.availability !== "in_stock")
      await expect(card).toContainText(
        message("uk", `availability.${item.match?.availability ?? "out_of_stock"}`),
      );
    await activate(link);
    const product = await getProduct(smoke.api, item.slug);
    for (const selected of item.match?.optionValues ?? []) {
      const option = product.options.find((option) => option.code === selected.optionCode);
      const value = option?.values.find((value) => value.code === selected.valueCode);
      expect(option).toBeDefined();
      expect(value).toBeDefined();
      await expect(
        page
          .getByRole("group", { name: option?.name ?? "", exact: true })
          .getByRole("radio", { name: value?.name ?? "", exact: true }),
      ).toBeChecked();
    }
    await expect(page.locator("#product-availability")).toHaveText(
      message("uk", `availability.${item.match?.availability ?? "out_of_stock"}`),
    );
  });
});

test("a normal price range retains search words and shows current matching offer prices", async ({
  page,
  smoke,
}) => {
  const product = await getProduct(smoke.api);
  const amount = product.variants.find((variant) => variant.availability === "in_stock")?.price
    .amount;
  if (amount === undefined) throw new Error("No available demo syrup price");
  const words = product.title;
  await page.goto(`/uk/search?q=${encodeURIComponent(words)}`);
  await waitForStorefront(page);
  await test.step("Apply a valid inclusive price range through the visible form", async () => {
    const group = page.getByRole("group", {
      name: message("uk", "search.facet.price", { currency: "UAH" }),
      exact: true,
    });
    const decimal = String(amount / 100);
    await group.getByLabel(message("uk", "search.facet.min"), { exact: true }).fill(decimal);
    await group.getByLabel(message("uk", "search.facet.max"), { exact: true }).fill(decimal);
    await activate(
      page
        .getByRole("complementary", { name: message("uk", "search.filters.title"), exact: true })
        .getByRole("button", { name: message("uk", "search.filters.apply"), exact: true }),
    );
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get("q") === words &&
        url.searchParams.get("price") === `${amount}..${amount}`,
    );
    await expect(page.locator("#search-results-heading")).toBeFocused();
    const expected = await publicJson<SearchResult>(
      smoke.api,
      `/store/search?locale=uk&groupBy=listing&q=${encodeURIComponent(words)}&price=${amount}..${amount}`,
    );
    expect(expected.items.length).toBeGreaterThan(0);
    for (const item of expected.items) {
      expect(item.match?.price.from).toBe(amount);
      expect(item.match?.price.to).toBe(amount);
    }
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    const canonical = await page.locator('link[rel="canonical"]').getAttribute("href");
    if (canonical === null) throw new Error("Search canonical is missing");
    const canonicalURL = new URL(canonical);
    expect(canonicalURL.pathname).toBe("/uk/search");
    expect([...canonicalURL.searchParams]).toEqual([["q", words]]);
  });
});

test(
  "keyboard sorting opens, returns focus with Escape and preserves list view on selection",
  { tag: "@mobile" },
  async ({ page }) => {
    await desktopViewport(page, { width: 375, height: 812 });
    await page.goto("/uk/catalog?view=list");
    await waitForStorefront(page);
    const summary = page.getByRole("button", {
      name: new RegExp(`^${message("uk", "search.sort.label")} `),
    });
    const panel = page.locator("details").filter({ has: summary }).getByRole("list");
    await test.step("Open with Enter, inspect touch targets, then Escape restores the summary", async () => {
      await expect(summary).toHaveAttribute("aria-expanded", "false");
      await summary.focus();
      await pressOrTap(summary);
      await expect(panel).toBeVisible();
      for (const link of await panel.getByRole("link").all())
        expect((await link.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      const box = await panel.boundingBox();
      expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
        page.viewportSize()?.width ?? 0,
      );
      if (await hasTouch(page)) await activate(summary);
      else {
        await pressTab(page);
        await expect(panel.getByRole("link").first()).toBeFocused();
        await page.keyboard.press("Escape");
      }
      await expect(panel).toBeHidden();
      if (!(await hasTouch(page))) await expect(summary).toBeFocused();
    });
    await test.step("Choose high-to-low using only Tab and Enter and focus the new count", async () => {
      await pressOrTap(summary);
      if (!(await hasTouch(page))) for (let index = 0; index < 3; index += 1) await pressTab(page);
      const descending = panel.getByRole("link", {
        name: message("uk", "search.sort.price_desc"),
        exact: true,
      });
      if (!(await hasTouch(page))) await expect(descending).toBeFocused();
      await pressOrTap(descending);
      await expect(page).toHaveURL(
        (url) =>
          url.pathname === "/uk/catalog" &&
          url.searchParams.get("sort") === "price_desc" &&
          url.searchParams.get("view") === "list",
      );
      await expect(page.locator("#search-results-heading")).toBeFocused();
      await expect(summary).toHaveAttribute("aria-expanded", "false");
      await pressOrTap(summary);
      await expect(descending).toHaveAttribute("aria-current", "true");
    });
  },
);

test("a real category scopes filtered offers, hides its category facet and retains child category links", async ({
  page,
  smoke,
}) => {
  const categories = await publicJson<import("@fluxkit/api-client").CategoryList>(
    smoke.api,
    "/store/categories?locale=uk",
  );
  const flatten = (
    nodes: import("@fluxkit/api-client").CategoryNode[],
  ): import("@fluxkit/api-client").CategoryNode[] =>
    nodes.flatMap((node) => [node, ...flatten(node.children)]);
  const parents = flatten(categories.items)
    .filter((category) => category.children.length > 0)
    .slice(0, 3);
  let selected:
    { category: import("@fluxkit/api-client").CategoryNode; result: SearchResult } | undefined;
  for (const category of parents) {
    const result = await publicJson<SearchResult>(
      smoke.api,
      `/store/search?locale=uk&groupBy=listing&f=${encodeURIComponent(`category:${category.id}`)}`,
    );
    if (result.items.length > 0 && result.price !== null) {
      selected = { category, result };
      break;
    }
  }
  test.skip(
    selected === undefined,
    "No populated parent category with children and a public price range in bounded discovery; no category is created.",
  );
  if (selected === undefined || selected.result.price === null) return;
  const category = selected.category;
  const max = selected.result.price.max;
  const query = `price=..${max}&sort=price_asc&view=list`;
  const expected = await publicJson<SearchResult>(
    smoke.api,
    `/store/search?locale=uk&groupBy=listing&f=${encodeURIComponent(`category:${category.id}`)}&price=..${max}&sort=price_asc`,
  );
  await page.goto(`/uk/c/${category.slug}?${query}`);
  await waitForStorefront(page);
  await test.step("Compare the filtered cards to the same category-scoped public request", async () => {
    await expect(page.locator("main h1")).toHaveText(category.name);
    await expect(
      page.getByRole("complementary", { name: message("uk", "search.filters.title"), exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("group", { name: message("uk", "search.facet.category"), exact: true }),
    ).toHaveCount(0);
    const titles = expected.items.map((item) =>
      item.listingOption == null
        ? item.title
        : message("uk", "catalog.card.splitTitle", {
            title: item.title,
            value: item.listingOption.valueName,
          }),
    );
    expect(titles.length).toBeGreaterThan(0);
    await expect(productCards(page).getByRole("heading")).toHaveText(titles);
    await expect(
      page
        .getByRole("group", { name: message("uk", "catalog.view.label"), exact: true })
        .getByRole("link", { name: message("uk", "catalog.view.list"), exact: true }),
    ).toHaveAttribute("aria-current", "true");
  });
  await test.step("Keep child categories as ordinary localized links and follow one by keyboard", async () => {
    const region = page.getByRole("region", {
      name: message("uk", "catalog.subcategories"),
      exact: true,
    });
    for (const child of category.children)
      await expect(region.getByRole("link", { name: child.name, exact: true })).toHaveAttribute(
        "href",
        `/uk/c/${child.slug}`,
      );
    const child = category.children[0];
    if (child === undefined) throw new Error("Discovered parent lost its child category");
    const link = region.getByRole("link", { name: child.name, exact: true });
    await link.focus();
    await link.press("Enter");
    await expect(page).toHaveURL(
      (url) => url.pathname === `/uk/c/${child.slug}` && url.search === "",
    );
    await expect(page.locator("main h1")).toHaveText(child.name);
  });
});
