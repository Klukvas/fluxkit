import { expect, test, uniqueEmail } from "../support/fixtures.ts";
import { fillCheckoutForm, waitForHydration } from "../support/flows.ts";

/**
 * The checkout's bottom bar (UX plan 2026-12-09, lane A4; review findings 2 and 3). The quantity block (owner's Q2) is in
 * `match-and-stock-hints.e2e.ts`. The price change is put back in a `finally`.
 */
const SHIRT = "demo-linen-shirt";
const SHIRT_SKU = "DEMO-LINEN-SHIRT-WHITE-L";

test("an open section's Continue is the one primary action; the submit leads only in the payment step", async ({
  page,
  shopper,
}, testInfo) => {
  const shirt = await shopper.variantBySku(SHIRT, SHIRT_SKU);
  await shopper.addToCart(shirt.id, 1);
  await page.goto("/en/checkout");
  await waitForHydration(page);
  const place = page.getByRole("button", { name: "Place the order" });
  const reason = page.locator("#checkout-blocked-reason");
  await expect(place).not.toHaveClass(/(^|\s)bg-primary(\s|$)/);
  await expect(place).toHaveClass(/(^|\s)border-foreground(\s|$)/);
  await expect(
    page.getByRole("button", { name: /^Continue to / }).filter({ visible: true }),
  ).toHaveClass(/(^|\s)bg-primary(\s|$)/);
  // Nothing to choose yet: the bar does not ask for a payment method.
  await expect(reason.filter({ hasText: "Choose a payment method" })).toHaveCount(0);

  await fillCheckoutForm(page, { email: uniqueEmail(testInfo, "bar") });
  await expect(place).toHaveClass(/(^|\s)bg-primary(\s|$)/);
});

test("on a phone the bar offers Review for changed prices, which brings the confirmation into view and focuses it", async ({
  page,
  shopper,
  admin,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const product = await shopper.product(SHIRT);
  const shirt = await shopper.variantBySku(SHIRT, SHIRT_SKU);
  const oldPrice = shirt.price.amount;
  await shopper.addToCart(shirt.id, 1);
  await admin.setPrice(product.id, shirt.id, oldPrice + 5_000);
  try {
    await page.goto("/en/checkout");
    await waitForHydration(page);
    await expect(page.getByRole("button", { name: /^Your order/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(
      page.locator("#checkout-summary-details").getByText(/^Was .+, now .+/),
    ).toBeVisible();
    const reason = page.locator("#checkout-blocked-reason");
    await expect(reason).toContainText(
      "Prices in your cart have changed. Check them and press OK to continue.",
    );
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const confirm = page.locator("#checkout-confirm-alert");
    await expect(confirm).not.toBeInViewport();
    await reason.getByRole("button", { name: "Review", exact: true }).click();
    await expect(confirm).toBeFocused();
    await expect(confirm).toBeInViewport();
    await expect(confirm.getByRole("button", { name: "OK", exact: true })).toBeVisible();
  } finally {
    await admin.setPrice(product.id, shirt.id, oldPrice);
  }
});
