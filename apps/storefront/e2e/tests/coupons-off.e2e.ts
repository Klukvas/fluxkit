import type { Page, Response } from "@playwright/test";
import { E2E_FEATURES } from "../support/env.ts";
import { expect, test } from "../support/fixtures.ts";
import { waitForHydration } from "../support/flows.ts";

/**
 * The coupons slice with its feature off, the template's default (discounts plan 4.1 and 11, PR 4): the control-only slice is on
 * disk, but while `GET /store/config` does not list `coupons` the cart and the checkout render no promo code control, carry none
 * of its texts and never load its script. Runs in the default mode; `tests/coupons.e2e.ts` runs with `E2E_FEATURES=coupons`.
 */
test.skip(
  E2E_FEATURES.includes("coupons"),
  "needs the API with coupons off: run without E2E_FEATURES=coupons",
);

test.use({ viewport: { width: 1280, height: 800 } });

/**
 * Every script the page loads from now on, read inside the response handler. Chromium drops a response body once the page
 * navigates on, so a read left pending across a `goto` rejects ("No resource with given identifier"): `settled()` is awaited
 * before each navigation. A body that still cannot be read is recorded as unread (unless the same URL was read on another
 * load: chunk URLs carry content hashes) and fails the test, so no script goes unchecked.
 */
function scriptsOf(page: Page): {
  settled(): Promise<{ bodies: ReadonlyMap<string, string>; unread: readonly string[] }>;
} {
  const bodies = new Map<string, string>();
  const failed = new Set<string>();
  const reads: Promise<void>[] = [];
  page.on("response", (response: Response) => {
    if (response.request().resourceType() !== "script") return;
    const url = response.url();
    reads.push(
      response.text().then(
        (text) => {
          bodies.set(url, text);
        },
        () => {
          failed.add(url);
        },
      ),
    );
  });
  return {
    async settled() {
      // A script requested while the reads ran is read too.
      for (let count = -1; count !== reads.length;) {
        count = reads.length;
        await Promise.all(reads);
      }
      return { bodies, unread: [...failed].filter((url) => !bodies.has(url)) };
    },
  };
}

test("the API has no coupons: the config does not list it and the code route answers 404", async ({
  page,
}) => {
  const config = (await (await page.request.get("/store/config")).json()) as { features: string[] };
  expect(config.features).not.toContain("coupons");
  const put = await page.request.put("/store/cart/coupon", {
    headers: { "X-Fluxkit-CSRF": "1" },
    data: { code: "SAVE10" },
  });
  expect(put.status()).toBe(404);
});

test("the cart and the checkout have no promo code control, none of its texts and never load its script", async ({
  page,
  shopper,
}) => {
  const product = await shopper.product("demo-screwdriver");
  await shopper.addToCart(product.variants[0]?.id ?? "", 1);
  const scripts = scriptsOf(page);
  // The summary of each page, where an enabled control would render (`cart.code`, `checkout.code`).
  // The cart's summary is its aside (complementary), the checkout's a section (region).
  for (const [path, role, summary] of [
    ["/en/cart", "complementary", "Order summary"],
    ["/uk/checkout", "region", "Ваше замовлення"],
  ] as const) {
    // Read the previous page's scripts before navigating away from it.
    await scripts.settled();
    const response = await page.goto(path);
    const html = (await response?.text()) ?? "";
    await waitForHydration(page);
    await expect(page.getByRole(role, { name: summary })).toBeVisible();
    expect(html, path).not.toContain("features.coupons");
    expect(html, path).not.toContain("data-feature-control");
    await expect(page.locator("[data-feature-control]")).toHaveCount(0);
    await expect(page.getByRole("group", { name: /^(Promo code|Промокод)$/ })).toHaveCount(0);
  }
  const { bodies, unread } = await scripts.settled();
  expect(unread, "scripts whose body could not be read").toEqual([]);
  expect(bodies.size).toBeGreaterThan(0);
  for (const [url, text] of bodies) {
    expect(text, url).not.toContain("/store/cart/coupon");
  }
});
