import type { Locator, Page } from "@playwright/test";
import { placeOrderWithCode } from "../support/coupons.ts";
import { ADMIN_E2E_FEATURES, SPA } from "../support/env.ts";
import { expect, test, unique } from "../support/fixtures.ts";

/**
 * Two optional features on at once (discounts plan 13, PR 5 acceptance: the combined-feature smoke; ADR 0049 E8):
 * `ADMIN_E2E_FEATURES=blog,coupons`. Both navigation entries show, both slices' lazy messages load (a blog screen and a
 * coupon screen show their own text, never a message key), and the order detail's Discount panel still links the coupon
 * (the manifests' `discountSources`) with the blog's manifest registered too. It runs only when both features are on;
 * it uses the coupons' e2e helper, so it is deleted with the coupons (their README's removal steps); without the blog it
 * skips itself.
 */

const COMBINED = ["blog", "coupons"].every((name) => ADMIN_E2E_FEATURES.includes(name));

function navigation(page: Page): Locator {
  return page.getByRole("navigation", { name: "Admin sections" });
}

test.describe("the blog and the coupons together (ADMIN_E2E_FEATURES=blog,coupons)", () => {
  test.skip(!COMBINED, "needs the API with FEATURES_ENABLED=blog,coupons (ADMIN_E2E_FEATURES)");

  test("both entries show, both slices' messages load, and an order's discount links its coupon", async ({
    page,
    signIn,
    owner,
    apiContext,
  }, testInfo) => {
    const code = `BOTH${unique(testInfo)}`
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 32);
    const coupon = await owner.post<{ id: string; revision: number }>(
      "/admin/coupons",
      { code, type: "percentage", basisPoints: 1000, scope: "order" },
      201,
    );
    await owner.patch(`/admin/coupons/${coupon.id}`, { revision: coupon.revision, active: true });
    const order = await placeOrderWithCode(
      await apiContext("combined-shopper"),
      `e2e-both-${unique(testInfo)}@example.com`,
      code,
    );

    await signIn("manager");
    const main = page.getByRole("main");
    const blogEntry = navigation(page).getByRole("link", { name: "Blog", exact: true });
    const couponsEntry = navigation(page).getByRole("link", { name: "Promo codes" });
    await expect(blogEntry).toBeVisible();
    await expect(couponsEntry).toBeVisible();

    // The blog slice's screen and messages.
    await blogEntry.click();
    await expect(page.getByRole("heading", { level: 1, name: "Blog" })).toBeVisible();
    await expect(main.getByRole("link", { name: "New post" }).first()).toBeVisible();
    await expect(main).not.toContainText("features.blog.");

    // The coupons slice's screen and messages, the blog's entry still there.
    await couponsEntry.click();
    await expect(page.getByRole("heading", { level: 1, name: "Promo codes" })).toBeVisible();
    await expect(main.getByRole("link", { name: "New promo code" }).first()).toBeVisible();
    await expect(main.getByRole("link", { name: code, exact: true })).toBeVisible();
    await expect(main).not.toContainText("features.coupons.");
    await expect(blogEntry).toBeVisible();

    // The order detail's Discount panel links the definition id to the coupon with both features registered.
    await page.goto(`${SPA}/orders/${await owner.orderIdByNumber(order.number)}`);
    const link = main.getByRole("link", { name: `Open the promo code: ${coupon.id}` });
    await expect(link).toBeVisible();
    await link.click();
    await expect(page.getByRole("heading", { level: 1, name: code })).toBeVisible();
    await expect(navigation(page).getByRole("link", { name: "Blog", exact: true })).toBeVisible();
  });
});
