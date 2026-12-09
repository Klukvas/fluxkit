import { activate } from "./mobile.ts";
import type {
  ProductDetail,
  ProductList,
  ProductVariant,
  SearchResult,
  StoreConfig,
} from "@fluxkit/api-client";
import type { APIResponse, Locator, Page } from "@playwright/test";
import { expect } from "./fixtures.ts";
import { escapeRegex } from "./journeys.ts";
import { message, type SmokeLocale } from "./messages.ts";

/** Deliberately accepts the harness's guarded client, never a separate request context. */
export interface PublicApi {
  fetch(
    path: string,
    options?: {
      method?: string;
      data?: unknown;
      headers?: Record<string, string>;
    },
  ): Promise<APIResponse>;
}

export interface ProductSelection {
  product: ProductDetail;
  variant: ProductVariant;
}

export interface ProductChoice {
  slug?: string;
  locale?: SmokeLocale;
}

export async function publicJson<T>(api: PublicApi, path: string): Promise<T> {
  const response = await api.fetch(path);
  expect(response.status(), `public read ${path}`).toBe(200);
  return response.json() as Promise<T>;
}

export async function getProduct(
  api: PublicApi,
  slug = "demo-flavoured-syrup",
  locale: SmokeLocale = "uk",
): Promise<ProductDetail> {
  return publicJson<ProductDetail>(
    api,
    `/store/products/${encodeURIComponent(slug)}?locale=${locale}`,
  );
}

export async function chooseAvailableProduct(
  api: PublicApi,
  { slug = "demo-flavoured-syrup", locale = "uk" }: ProductChoice = {},
): Promise<ProductSelection> {
  const product = await getProduct(api, slug, locale);
  const variant = product.variants.find((item) => item.availability === "in_stock");
  if (variant === undefined)
    throw new Error(`No in-stock variant in the requested demo product ${slug}`);
  return { product, variant };
}

export async function waitForStorefront(page: Page): Promise<void> {
  await expect(page.getByRole("banner").getByRole("link", { name: /Cart|Кошик/ })).toContainText(
    /in the cart|у кошику/,
  );
}

export function productCards(page: Page, locale: SmokeLocale = "uk"): Locator {
  return page
    .getByRole("main")
    .getByRole("list", {
      name: message(locale, "catalog.list.label"),
      exact: true,
    })
    .getByRole("article");
}

export function facetDisclosure(page: Page, filters: Locator, title: string): Locator {
  return filters.locator("details").filter({
    has: page.locator("summary").getByText(title, { exact: true }),
  });
}

/** Pick options in their API order: choosing an earlier axis may repair subsequent choices. */
export async function selectVariant(
  page: Page,
  product: ProductDetail,
  variant: ProductVariant,
): Promise<void> {
  await waitForStorefront(page);
  for (const option of product.options) {
    const choice = variant.optionValues.find((entry) => entry.optionCode === option.code);
    const value = option.values.find((entry) => entry.code === choice?.valueCode);
    if (value === undefined) throw new Error(`Missing public option value for ${option.code}`);
    const group = page.getByRole("group", { name: option.name, exact: true });
    await activate(group.getByText(value.name, { exact: true }));
    await expect(group.getByRole("radio", { name: value.name, exact: true })).toBeChecked();
  }
}

export async function openAvailableProduct(
  page: Page,
  api: PublicApi,
  options: ProductChoice = {},
): Promise<ProductSelection> {
  const selected = await chooseAvailableProduct(api, options);
  const response = await page.goto(`/${options.locale ?? "uk"}/p/${selected.product.slug}`);
  expect(response?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { level: 1, name: selected.product.title, exact: true }),
  ).toBeVisible();
  await selectVariant(page, selected.product, selected.variant);
  return selected;
}

/** Ordinary shopper add: verifies both the selected SKU in the request and the server answer. */
export async function addProductToCart(
  page: Page,
  selected: ProductSelection,
  locale: SmokeLocale = "uk",
): Promise<void> {
  const add = page.locator("[data-product-summary]").getByRole("button", {
    name: message(locale, "product.addToCart"),
    exact: true,
  });
  await expect(add).toBeEnabled();
  await expect(add).toHaveAttribute("aria-disabled", "false");
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/store/cart/items" &&
        response.request().method() === "POST",
    ),
    activate(add),
  ]);
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toEqual({
    variantId: selected.variant.id,
    quantity: 1,
  });
  // Keep unrelated journeys independent of the dedicated drawer naming regression.
  await expect(
    page.getByRole("dialog").filter({
      has: page.getByRole("link", { name: message(locale, "cart.drawer.viewCart"), exact: true }),
    }),
  ).toBeVisible();
}

export function cartDialogName(locale: SmokeLocale, count: number): RegExp {
  const title = message(locale, "cart.title");
  const plural = new Intl.PluralRules(locale).select(count);
  const quantity = message(locale, `cart.count.${plural}`, { count });
  // Known product bug: adjacent title/count nodes currently omit the separating space.
  return new RegExp(`^${escapeRegex(title)} ${escapeRegex(quantity)}$`);
}

/** Bounded discovery; no admin reads, fixture creation, inventory changes or exhaustive crawl. */
export async function findUnavailableProduct(
  api: PublicApi,
): Promise<ProductSelection | undefined> {
  const config = await publicJson<StoreConfig>(api, "/store/config");
  const listing = config.search
    ? await publicJson<SearchResult>(api, "/store/search?locale=uk&f=inStock%3Afalse&limit=8")
    : await publicJson<ProductList>(api, "/store/products?locale=uk&limit=100");
  const slugs = [
    ...listing.items
      .filter((item) => config.search || item.availability === "out_of_stock")
      .map((item) => item.slug),
    "demo-flavoured-syrup",
  ];
  for (const slug of [...new Set(slugs)].slice(0, 8)) {
    const product = await getProduct(api, slug);
    const variant = product.variants.find((item) => item.availability === "out_of_stock");
    if (variant !== undefined) return { product, variant };
  }
  return undefined;
}

export function uah(amount: number, locale: SmokeLocale = "uk"): string {
  return new Intl.NumberFormat(locale, { style: "currency", currency: "UAH" }).format(amount / 100);
}

/** Read at most eight real products and return up to three low-stock options for a disposable-cart check. */
export async function lowStockCandidates(api: PublicApi): Promise<ProductSelection[]> {
  const listing = await publicJson<ProductList>(api, "/store/products?locale=en&limit=100");
  const eligible = listing.items.filter((item) => item.availability !== "out_of_stock");
  const ordered = [
    ...eligible.filter((item) => item.availability === "low_stock"),
    ...eligible.filter((item) => item.availability !== "low_stock"),
  ];
  const candidates: ProductSelection[] = [];
  for (const slug of [...new Set(ordered.map((item) => item.slug))].slice(0, 8)) {
    const product = await getProduct(api, slug, "en");
    for (const variant of product.variants.filter(
      (variant) => variant.availability === "low_stock",
    )) {
      candidates.push({ product, variant });
      if (candidates.length === 3) return candidates;
    }
  }
  return candidates;
}
