import { expect, test } from "../support/fixtures.ts";
import { waitForHydration } from "../support/flows.ts";

/**
 * The variant's own order limit (ADR 0072) in the storefront. Test fixture (`seeds/src/test-fixture/products.ts`): the
 * chisel's one variant has a limit of 3 and 50 in stock, so the stock never decides here. `cart-line-states.e2e.ts` uses the chisel too (one worker; each puts the limit back).
 * The lowered-limit test changes the limit through the admin API and puts it back in a `finally`.
 */
const SLUG = "demo-chisel";
const FIXTURE_LIMIT = 3;

test("the product page says the limit under the stepper, which stops at it", async ({ page }) => {
  await page.goto(`/en/p/${SLUG}`);
  await waitForHydration(page);
  const quantity = page.getByRole("spinbutton", { name: "Quantity", exact: true });
  await expect(page.getByText("At most 3 per order.", { exact: true })).toBeVisible();
  // The hint is the quantity field's description, so a screen reader reads it with the field.
  await expect(quantity).toHaveAccessibleDescription("At most 3 per order.");
  await expect(quantity).toHaveAttribute("max", String(FIXTURE_LIMIT));
  const increase = page.getByRole("button", { name: "Increase quantity", exact: true });
  await increase.click();
  await increase.click();
  await expect(quantity).toHaveValue("3");
  await expect(increase).toBeDisabled();
});

test("a full cart line explains its limit once on the product page", async ({ page, shopper }) => {
  const product = await shopper.product(SLUG);
  const [variant] = product.variants;
  if (variant === undefined) throw new Error(`Seed has no variant on ${SLUG}`);
  await shopper.addToCart(variant.id, FIXTURE_LIMIT);
  await page.goto(`/en/p/${SLUG}`);
  await expect(
    page.getByText("You already have 3 of this item in your cart, the most one item allows (3)."),
  ).toBeVisible();
  await expect(page.getByText("At most 3 per order.", { exact: true })).toHaveCount(0);
});

test("a cart line above a lowered limit says so, blocks the checkout, and lowering it to the limit unblocks it", async ({
  page,
  shopper,
  admin,
}) => {
  const product = await shopper.product(SLUG);
  const [variant] = product.variants;
  if (variant === undefined) throw new Error(`Seed has no variant on ${SLUG}`);
  await shopper.addToCart(variant.id, FIXTURE_LIMIT);

  await admin.setMaxOrderQuantity(product.id, variant.id, 2);
  try {
    await page.goto("/en/cart");
    await waitForHydration(page);
    const line = page
      .getByRole("list", { name: "Items in the cart" })
      .getByRole("listitem")
      .first();
    await expect(line.getByText("At most 2 per order. Lower the quantity to 2.")).toBeVisible();
    const quantity = page.getByRole("spinbutton", { name: "Quantity of Demo Chisel" });
    await expect(quantity).toHaveValue("3");
    await expect(quantity).toHaveAttribute("max", "2");
    await expect(
      page.getByRole("button", { name: "Increase quantity of Demo Chisel" }),
    ).toBeDisabled();
    await expect(page.getByRole("link", { name: "Go to checkout", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Go to checkout", exact: true })).toBeDisabled();
    await expect(
      page.getByText("These items cannot be ordered in this quantity. Change them to continue:"),
    ).toBeVisible();

    // The checkout, opened directly, lists the line above the form with the limit.
    await page.goto("/en/checkout");
    const warning = page
      .getByRole("alert")
      .filter({ hasText: "Some items cannot be ordered in this quantity" });
    await expect(warning).toBeVisible();
    await expect(warning.getByText("At most 2 per order. Lower the quantity to 2.")).toBeVisible();
    await warning.getByRole("link", { name: "Demo Chisel" }).click();
    await expect(page).toHaveURL(/\/en\/cart#cart-line-/);
    await waitForHydration(page);

    // One step down lands on the limit; the server's answer clears the message and the checkout link comes back.
    await page.getByRole("button", { name: "Decrease quantity of Demo Chisel" }).click();
    await expect(quantity).toHaveValue("2");
    // At the limit the line only says why "+" stops (review Q5), without the over-limit badge and request.
    await expect(line.getByText("Lower the quantity", { exact: false })).toHaveCount(0);
    await expect(line.getByText("Over the order limit")).toHaveCount(0);
    await expect(quantity).toHaveAccessibleDescription("At most 2 per order.");
    await expect(page.getByRole("link", { name: "Go to checkout", exact: true })).toBeVisible();
  } finally {
    await admin.setMaxOrderQuantity(product.id, variant.id, FIXTURE_LIMIT);
  }
});
