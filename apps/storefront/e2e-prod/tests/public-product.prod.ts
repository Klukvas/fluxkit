import { pressTab } from "../support/keyboard-input.ts";
import { closeCart } from "../support/mobile-navigation.ts";
import {
  hasTouch,
  pressOrTap,
  reachable,
  target44,
  activate,
  desktopViewport,
} from "../support/mobile.ts";
import type { SearchResult } from "@fluxkit/api-client";
import { expect, test } from "../support/fixtures.ts";
import {
  getProduct,
  openAvailableProduct,
  publicJson,
  productCards,
  waitForStorefront,
  uah,
} from "../support/catalog.ts";
import { holdScripts, noOverflow } from "../support/public-ui.ts";
import { message } from "../support/messages.ts";

for (const locale of ["uk", "en"] as const) {
  test(`${locale}: the product buy control is disabled until its scripts hydrate`, async ({
    page,
    smoke,
  }) => {
    const product = await getProduct(smoke.api, "demo-flavoured-syrup", locale);
    const release = await holdScripts(page);
    try {
      await test.step("Inspect the initial product form without running application scripts", async () => {
        await page.goto(`/${locale}/p/${product.slug}`, { waitUntil: "commit" });
        await expect(page.locator("main h1")).toHaveText(product.title);
        await expect(
          page
            .locator("[data-product-summary]")
            .getByRole("button", { name: message(locale, "product.addToCart"), exact: true }),
        ).toBeDisabled();
      });
    } finally {
      release();
    }
    await waitForStorefront(page);
    await expect(
      page
        .locator("[data-product-summary]")
        .getByRole("button", { name: message(locale, "product.addToCart"), exact: true }),
    ).toBeEnabled();
  });
}

test("an operator-attested unpublished product is absent from both public API and storefront", async ({
  smoke,
  page,
}) => {
  const slug = process.env["PROD_SMOKE_UNPUBLISHED_SLUG"];
  test.skip(
    slug === undefined || slug === "",
    "No operator-attested unpublished product slug supplied; public discovery cannot distinguish unpublished from missing.",
  );
  if (slug === undefined || slug === "") return;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 200)
    throw new Error("PROD_SMOKE_UNPUBLISHED_SLUG must be a safe catalog slug");
  await test.step("Read the attested product without changing its publication status", async () => {
    expect((await smoke.api.fetch(`/store/products/${slug}?locale=uk`)).status()).toBe(404);
    expect((await page.goto(`/uk/p/${slug}`))?.status()).toBe(404);
    await expect(page.locator("main h1")).toHaveText(message("uk", "notFound.title"));
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  });
});

test(
  "listing group links preselect real option values and display their matched offer",
  { tag: "@mobile" },
  async ({ smoke, page }) => {
    const results = await publicJson<SearchResult>(
      smoke.api,
      "/store/search?locale=uk&groupBy=listing",
    );
    const item = results.items.find((item) => item.listingOption != null);
    test.skip(
      item === undefined,
      "No split-listing group in the bounded first public result page; no fixture is created.",
    );
    if (item === undefined) return;
    const product = await getProduct(smoke.api, item.slug);
    await test.step("Find the real split card and follow its representative option address", async () => {
      await page.goto("/uk/catalog");
      const title = message("uk", "catalog.card.splitTitle", {
        title: item.title,
        value: item.listingOption?.valueName ?? "",
      });
      const card = productCards(page).filter({
        has: page.getByRole("heading", { name: title, exact: true }),
      });
      const link = card.getByRole("heading").getByRole("link");
      const href = await link.getAttribute("href");
      expect(href).toContain(`/uk/p/${item.slug}?`);
      if (href === null) throw new Error("Split listing has no product link");
      await activate(link);
      await expect(page).toHaveURL(
        (url) =>
          url.pathname === `/uk/p/${item.slug}` &&
          url.searchParams.get(`opt.${item.listingOption?.optionCode ?? ""}`) ===
            item.listingOption?.valueCode,
      );
      const url = new URL(page.url());
      expect(url.searchParams.get(`opt.${item.listingOption?.optionCode ?? ""}`)).toBe(
        item.listingOption?.valueCode,
      );
      await expect(page.locator("[data-product-summary]")).toContainText(uah(item.price.from));
      for (const option of product.options) {
        const code = url.searchParams.get(`opt.${option.code}`);
        if (code === null) continue;
        const value = option.values.find((value) => value.code === code);
        expect(value).toBeDefined();
        await expect(
          page
            .getByRole("group", { name: option.name, exact: true })
            .getByRole("radio", { name: value?.name ?? "", exact: true }),
        ).toBeChecked();
      }
      if (item.match != null) {
        await expect(page.locator("[data-product-summary]")).toContainText(
          uah(item.match.price.from),
        );
        await expect(page.locator("#product-availability")).toHaveText(
          message("uk", `availability.${item.match.availability}`),
        );
      }
    });
  },
);

test(
  "product sections, shop notes, image loading and option addresses work at mobile width",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    await desktopViewport(page, { width: 375, height: 812 });
    const selected = await openAvailableProduct(page, smoke.api);
    await test.step("Inspect selected values, delivery links and independent disclosures", async () => {
      await expect(page.locator("[data-product-summary]")).toContainText(
        uah(selected.variant.price.amount),
      );
      const note = page.locator("[data-product-note]");
      await expect(note.locator('a[href="/uk/delivery-and-payment"]')).toBeVisible();
      await expect(note.locator('a[href="/uk/returns"]')).toBeVisible();
      for (const details of await page.getByRole("main").locator("details").all()) {
        const summary = details.locator("summary");
        const wasOpen = (await details.getAttribute("open")) !== null;
        await summary.focus();
        await pressOrTap(summary);
        if (wasOpen) await expect(details).not.toHaveAttribute("open", "");
        else await expect(details).toHaveAttribute("open", "");
        await pressOrTap(summary);
      }
      await noOverflow(page);
    });
    await test.step("Validate only currently rendered same-origin images and inspect uploaded media headers when present", async () => {
      const images = page.getByRole("main").locator("img");
      for (const image of await images.all()) {
        await image.scrollIntoViewIfNeeded();
        await expect
          .poll(() =>
            image.evaluate(
              (node) => node instanceof HTMLImageElement && node.complete && node.naturalWidth > 0,
            ),
          )
          .toBe(true);
      }
      const media = await images.evaluateAll((images) =>
        images
          .map((image) => image.getAttribute("src") ?? "")
          .find((src) => /^\/media\/[a-f0-9]{32}\.[a-z]+$/.test(src)),
      );
      if (media === undefined)
        test.info().annotations.push({
          type: "media",
          description:
            "No uploaded same-origin image in this product; upload/proxy fixture mutation is excluded.",
        });
      else {
        const response = await page.goto(media);
        expect(response?.status()).toBe(200);
        expect(response?.headers()["content-type"]).toMatch(/^image\//);
        expect(response?.headers()["x-content-type-options"]).toBe("nosniff");
        expect(response?.headers()["cache-control"]).toContain("immutable");
      }
    });
  },
);

test.describe("product without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("the product is readable and explains its disabled purchase control", async ({
    page,
    smoke,
  }) => {
    const product = await getProduct(smoke.api);
    await page.goto(`/uk/p/${product.slug}`);
    await test.step("Read product content, disabled add and the localized script notice", async () => {
      await expect(page.locator("main h1")).toHaveText(product.title);
      await expect(
        page
          .locator("[data-product-summary]")
          .getByRole("button", { name: message("uk", "product.addToCart"), exact: true }),
      ).toBeDisabled();
      await expect(
        page.getByText(message("uk", "productReady.noScript"), { exact: true }),
      ).toBeVisible();
    });
  });
});

test(
  "the mobile buy bar offers the selected SKU and yields to the inline button and footer",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    await desktopViewport(page, { width: 375, height: 812 });
    const selected = await openAvailableProduct(page, smoke.api);
    await test.step("Use the pointer buy shortcut while keeping one accessible inline submitter", async () => {
      const bar = page.getByTestId("buy-bar");
      const inline = page
        .locator("[data-product-summary]")
        .getByRole("button", { name: message("uk", "product.addToCart"), exact: true });
      // The bar of a product with a variant choice waits until its button is above the screen.
      await page.evaluate(() => window.scrollTo(0, 0));
      const bottom = await inline.evaluate((element) => element.getBoundingClientRect().bottom);
      await page.mouse.wheel(0, bottom + 8);
      await expect(inline).not.toBeInViewport();
      await expect(bar).toBeVisible();
      await expect(bar).toHaveAttribute("aria-hidden", "true");
      const add = bar.locator("button").last();
      await target44(add);
      await reachable(add);
      const [saved] = await Promise.all([
        page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/store/cart/items" &&
            response.request().method() === "POST",
        ),
        activate(add),
      ]);
      expect(saved.status()).toBe(200);
      expect(saved.request().postDataJSON()).toEqual({
        variantId: selected.variant.id,
        quantity: 1,
      });
      await expect(page.getByRole("dialog")).toBeVisible();
      if (await hasTouch(page)) await closeCart(page, "uk");
      else {
        await page.keyboard.press("Escape");
        await expect(add).toBeFocused();
      }
      await inline.scrollIntoViewIfNeeded();
      await expect(bar).toBeHidden();
      await target44(inline);
      await reachable(inline);
      await page.getByRole("contentinfo").scrollIntoViewIfNeeded();
      await expect(bar).toBeHidden();
      await noOverflow(page);
    });
  },
);

test("desktop product layout keeps purchase, SKU, discounts, option focus and gallery controls coherent", async ({
  page,
  smoke,
}) => {
  const selected = await openAvailableProduct(page, smoke.api, { locale: "en" });
  await test.step("Inspect the sticky purchase summary and public SKU specifications", async () => {
    const summary = page.locator("[data-product-summary]");
    const gallery = page.getByRole("group", {
      name: message("en", "product.gallery.label"),
      exact: true,
    });
    const summaryBox = await summary.boundingBox();
    const galleryBox = await gallery.boundingBox();
    expect(summaryBox).not.toBeNull();
    expect(galleryBox).not.toBeNull();
    expect(summaryBox?.x ?? 0).toBeGreaterThanOrEqual(
      (galleryBox?.x ?? 0) + (galleryBox?.width ?? 0),
    );
    expect(await summary.evaluate((node) => getComputedStyle(node).position)).toBe("sticky");
    await expect(
      page.getByRole("region", { name: message("en", "product.attributes.title"), exact: true }),
    ).toContainText(selected.variant.sku);
    await expect(
      summary.getByRole("list", { name: message("en", "trust.label"), exact: true }),
    ).toBeVisible();
    const compare = selected.variant.price.compareAtAmount;
    if (compare !== null && compare > selected.variant.price.amount) {
      await expect(summary).toContainText(uah(compare, "en"));
      const percent = Math.floor(((compare - selected.variant.price.amount) * 100) / compare);
      await expect(summary).toContainText(message("en", "product.discount.label", { percent }));
    }
    const ring = await page
      .getByRole("banner")
      .locator(".fk-logo")
      .evaluate((node) => {
        const style = getComputedStyle(node);
        return {
          color: style.getPropertyValue("--fk-color-ring").trim(),
          width: style.outlineWidth,
        };
      });
    expect(ring.color).not.toBe("");
  });
  await test.step("Select gallery pictures by keyboard when the live product has several", async () => {
    const gallery = page.getByRole("group", {
      name: message("en", "product.gallery.label"),
      exact: true,
    });
    const buttons = gallery.getByRole("button");
    if ((await buttons.count()) > 1) {
      const second = buttons.nth(1);
      await buttons.first().focus();
      await pressTab(page);
      await expect(second).toBeFocused();
      expect(await second.evaluate((node) => getComputedStyle(node).outlineStyle)).not.toBe("none");
      await second.press("Enter");
      await expect(second).toHaveAttribute("aria-pressed", "true");
    } else
      test.info().annotations.push({
        type: "gallery",
        description: "Live product has a single image; multi-image fixture creation is excluded.",
      });
  });
  await test.step("Switch locale without losing the actual selected option query", async () => {
    const before = new URL(page.url());
    const control = page.getByRole("banner").getByRole("button", {
      name: message("en", "locale.switcher.current", { name: message("en", "locale.name.en") }),
      exact: true,
    });
    await activate(control);
    const ukrainian = page
      .getByRole("banner")
      .getByRole("link", { name: message("en", "locale.name.uk"), exact: true });
    await expect(ukrainian).toHaveAttribute(
      "href",
      `/uk/p/${selected.product.slug}${before.search}`,
    );
    await activate(ukrainian);
    await expect(page).toHaveURL(
      (url) => url.pathname === `/uk/p/${selected.product.slug}` && url.search === before.search,
    );
  });
});

test.describe("native card purchase links", () => {
  test.use({ javaScriptEnabled: false });
  test("single-variant cards expose a product link instead of an inert add button", async ({
    page,
    smoke,
  }) => {
    const listing = await publicJson<import("@fluxkit/api-client").ProductList>(
      smoke.api,
      "/store/products?locale=uk&limit=100",
    );
    const item = listing.items.find(
      (item) => item.defaultVariantId !== null && item.availability === "in_stock",
    );
    expect(item).toBeDefined();
    if (item === undefined) throw new Error("No in-stock single-variant public card");
    await page.goto(`/uk/search?q=${encodeURIComponent(item.title)}`);
    await test.step("Read and follow the native purchase fallback", async () => {
      const card = page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: item.title, exact: true }) });
      await expect(card.getByRole("button")).toHaveCount(0);
      const fallback = card.getByRole("link", {
        name: `${message("uk", "product.addToCart")} ${item.title}`,
        exact: true,
      });
      await expect(fallback).toHaveAttribute("href", `/uk/p/${item.slug}`);
      expect((await fallback.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      await activate(fallback);
      await expect(page.locator("main h1")).toHaveText(item.title);
    });
  });
});
