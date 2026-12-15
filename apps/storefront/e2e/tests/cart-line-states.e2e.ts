import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { waitForHydration } from "../support/flows.ts";

/**
 * Cart line states (plan 2026-12-09 storefront UX, lane A2). Test fixture: the chisel's one variant has an order limit of 3
 * and 50 in stock (`seeds/src/test-fixture/products.ts`), so the stock never decides; tests that lower the limit put it
 * back in a `finally` (the suite runs on one worker, `order-limit.e2e.ts` uses the chisel too). The screwdriver has 120.
 */
const CHISEL = "demo-chisel";
const FIXTURE_LIMIT = 3;

async function chiselVariant(shopper: {
  product(slug: string): Promise<{ id: string; variants: { id: string }[] }>;
}) {
  const product = await shopper.product(CHISEL);
  const [variant] = product.variants;
  if (variant === undefined) throw new Error(`Seed has no variant on ${CHISEL}`);
  return { productId: product.id, variantId: variant.id };
}

async function openDrawer(page: Page) {
  await page.goto("/en/catalog");
  await waitForHydration(page);
  await page.getByRole("banner").locator('a[href="/en/cart"]').click();
  const drawer = page.getByRole("dialog", { name: /^Cart/ });
  await expect(drawer).toBeVisible();
  return drawer;
}

test("a line at its order limit says why + stops, on the cart page and in the drawer (Q5)", async ({
  page,
  shopper,
}) => {
  const { variantId } = await chiselVariant(shopper);
  await shopper.addToCart(variantId, FIXTURE_LIMIT);

  await page.goto("/en/cart");
  await waitForHydration(page);
  const quantity = page.getByRole("spinbutton", { name: "Quantity of Demo Chisel" });
  await expect(quantity).toHaveAccessibleDescription("At most 3 per order.");
  await expect(
    page.getByRole("button", { name: "Increase quantity of Demo Chisel" }),
  ).toBeDisabled();
  // At the limit is not a problem: no badge, and the checkout stays open.
  await expect(page.getByText("Over the order limit")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Go to checkout", exact: true })).toBeVisible();

  const drawer = await openDrawer(page);
  const group = drawer.getByRole("group", { name: "Quantity of Demo Chisel" });
  await expect(group).toHaveAccessibleDescription("At most 3 per order.");

  // One step down: the hint goes, the + comes back.
  await drawer.getByRole("button", { name: "Decrease quantity of Demo Chisel" }).click();
  await expect(group).not.toHaveAccessibleDescription("At most 3 per order.");
  await expect(drawer.getByText("At most 3 per order.", { exact: true })).toHaveCount(0);
  await expect(
    drawer.getByRole("button", { name: "Increase quantity of Demo Chisel" }),
  ).not.toBeDisabled();
});

test("an over-limit line leads with a badge, the checkout button stays focusable, and Undo brings it back at the limit (I2, C1, Q13)", async ({
  page,
  shopper,
  admin,
}) => {
  const { productId, variantId } = await chiselVariant(shopper);
  await shopper.addToCart(variantId, FIXTURE_LIMIT);
  try {
    await admin.setMaxOrderQuantity(productId, variantId, 2);
    for (const width of [375, 1440]) {
      await page.setViewportSize({ width, height: 812 });
      await page.goto("/en/cart");
      await waitForHydration(page);
      const reason = page.locator("#cart-checkout-reason");
      await expect(reason).toBeVisible();
      await expect(reason).not.toBeFocused();
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      await page.keyboard.press("Tab");
      await expect(page.getByRole("link", { name: "Skip to main content" })).toBeFocused();
    }
    const line = page
      .getByRole("list", { name: "Items in the cart" })
      .getByRole("listitem")
      .first();
    await expect(line.getByText("Over the order limit", { exact: true })).toBeVisible();
    await expect(line.getByText("At most 2 per order. Lower the quantity to 2.")).toBeVisible();

    // Unavailable, not disabled: the keyboard reaches it and hears why.
    const checkout = page.getByRole("button", { name: "Go to checkout", exact: true });
    await expect(checkout).toHaveAttribute("aria-disabled", "true");
    await expect(checkout).not.toHaveAttribute("disabled", /.*/);
    await checkout.focus();
    await expect(checkout).toBeFocused();
    await expect(checkout).toHaveAccessibleDescription(/Change 1 item to continue\./);

    // Removing and undoing restores 2, the most the add accepts, instead of a refused 3.
    await line.getByRole("button", { name: "Remove Demo Chisel" }).click();
    await page.getByRole("button", { name: "Undo removing Demo Chisel" }).click();
    const quantity = page.getByRole("spinbutton", { name: "Quantity of Demo Chisel" });
    await expect(quantity).toHaveValue("2");
    await expect(quantity).toHaveAccessibleDescription("At most 2 per order.");
    await expect(page.getByRole("link", { name: "Go to checkout", exact: true })).toBeVisible();
  } finally {
    await admin.setMaxOrderQuantity(productId, variantId, FIXTURE_LIMIT);
  }
});

test("the drawer's blocked checkout leads to the first problem line's stepper (Q15)", async ({
  page,
  shopper,
  admin,
}) => {
  const screwdriver = await shopper.variantBySku("demo-screwdriver", "DEMO-SCREWDRIVER");
  await shopper.addToCart(screwdriver.id, 1);
  const { productId, variantId } = await chiselVariant(shopper);
  await shopper.addToCart(variantId, FIXTURE_LIMIT);
  try {
    await admin.setMaxOrderQuantity(productId, variantId, 2);
    const drawer = await openDrawer(page);
    await expect(
      drawer.getByRole("button", { name: "Go to checkout", exact: true }),
    ).toHaveAttribute("aria-disabled", "true");
    await drawer.getByRole("button", { name: "Go to the first" }).click();
    const decrease = drawer.getByRole("button", { name: "Decrease quantity of Demo Chisel" });
    await expect(decrease).toBeFocused();
    await expect(decrease).toBeInViewport();
  } finally {
    await admin.setMaxOrderQuantity(productId, variantId, FIXTURE_LIMIT);
  }
});

test("removing a line keeps the keyboard in the list: the next line's title takes the focus (Q8b)", async ({
  page,
  shopper,
}) => {
  const { variantId } = await chiselVariant(shopper);
  await shopper.addToCart(variantId, 1);
  const screwdriver = await shopper.variantBySku("demo-screwdriver", "DEMO-SCREWDRIVER");
  await shopper.addToCart(screwdriver.id, 1);

  await page.goto("/en/cart");
  await waitForHydration(page);
  await page.getByRole("button", { name: "Remove Demo Chisel" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("link", { name: "Demo Screwdriver", exact: true })).toBeFocused();

  const drawer = await openDrawer(page);
  await drawer.getByRole("button", { name: "Remove Demo Screwdriver" }).focus();
  await page.keyboard.press("Enter");
  // The cart is empty now: the drawer's own first focus, its close button.
  // The backdrop is a second (unfocusable) "Close the cart" button: the header's is the one marked for first focus.
  await expect(drawer.locator("[data-autofocus]")).toBeFocused();
});
