import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { waitForHydration } from "../support/flows.ts";

/**
 * The product page's purchase states (plan 2026-12-09 storefront UX, lane A3). Test fixture (`seeds/src/test-fixture/products.ts`):
 * the hammer's one variant is low on stock (4 at seeding; earlier specs sell some, `cart-changes.e2e.ts` its last unit,
 * so the test leaves 3 for sale itself and then reads the count the API gives), the chisel's has an order limit of 3 (a test that lowers it puts it back in a `finally`; `order-limit.e2e.ts` uses
 * it too, the suite runs on one worker), and the T-shirt's type links the size guide.
 */
const PHONE = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true };

async function orderableCount(
  shopper: { product(slug: string): Promise<{ variants: { id: string }[] }> },
  slug: string,
): Promise<{ variantId: string; count: number }> {
  const product = (await shopper.product(slug)) as {
    variants: { id: string; orderableQuantity: number | null }[];
  };
  const [variant] = product.variants;
  if (variant === undefined) throw new Error(`Seed has no variant on ${slug}`);
  if (variant.orderableQuantity === null) throw new Error(`${slug} is not low on stock`);
  return { variantId: variant.id, count: variant.orderableQuantity };
}

/** Whether the buy bar is on screen and, if so, its top edge. */
async function barTop(page: Page): Promise<number | null> {
  const bar = page.getByTestId("buy-bar");
  if (!(await bar.isVisible())) return null;
  const box = await bar.boundingBox();
  return box === null ? null : box.y;
}

async function bottomOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("No box for the focused element");
  return box.y + box.height;
}

/** The catalog minute of the storefront's product cache plus a margin (`unpublished-product.e2e.ts`). */
const CATALOG_CACHE_BOUND_MS = 90_000;

test("a low-stock variant's stepper stops at the orderable count and says so; all of it in the cart blocks the add (Q3)", async ({
  page,
  shopper,
  admin,
}) => {
  test.setTimeout(CATALOG_CACHE_BOUND_MS + 30_000);
  const hammer = await shopper.variantBySku("demo-hammer", "DEMO-HAMMER");
  const product = await shopper.product("demo-hammer");
  await admin.leaveUnits(product.id, hammer.id, 3);
  const { count } = await orderableCount(shopper, "demo-hammer");
  expect(count, "3 units left for sale").toBe(3);

  const quantity = page.getByRole("spinbutton", { name: "Quantity", exact: true });
  const increase = page.getByRole("button", { name: "Increase quantity", exact: true });
  // The storefront keeps the product answer for the catalog minute (`lib/store-data.ts`), and an earlier file may have sold
  // the hammer out within it: reload until the page reads the new stock (bound plus a margin, as `unpublished-product`).
  await expect(async () => {
    await page.goto("/en/p/demo-hammer");
    await expect(quantity).toHaveAttribute("max", String(count), { timeout: 1_000 });
  }).toPass({ timeout: CATALOG_CACHE_BOUND_MS, intervals: [2_000] });
  await waitForHydration(page);
  await expect(page.getByText(`Only ${String(count)} available.`)).toHaveCount(0);
  for (let step = 1; step < count; step += 1) await increase.click();
  await expect(quantity).toHaveValue(String(count));
  await expect(increase).toBeDisabled();
  // The note is the field's description, and lives in the polite region.
  await expect(quantity).toHaveAccessibleDescription(`Only ${String(count)} available.`);
  await expect(
    page.locator('[aria-live="polite"]').getByText(`Only ${String(count)} available.`),
  ).toBeVisible();

  const add = page.getByRole("button", { name: "Add to cart", exact: true });
  await add.click();
  const drawer = page.getByRole("dialog", { name: /^Cart/ });
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();

  await expect(
    page.getByText(`Your cart already has ${String(count)} of this item, all there is in stock.`),
  ).toBeVisible();
  // Unavailable, not disabled: it keeps the focus and names why.
  await expect(add).toBeFocused();
  await expect(add).toHaveAttribute("aria-disabled", "true");
  await expect(add).toHaveAccessibleDescription(/all there is in stock/);
  await expect(add).toHaveCSS("border-top-style", "dashed");
});

test.describe("on a phone", () => {
  test.use(PHONE);

  test("the buy bar explains why both quantity buttons stop with one unit left under the order limit", async ({
    page,
    shopper,
  }) => {
    const { variants } = await shopper.product("demo-chisel");
    const [variant] = variants;
    if (!variant) throw new Error("Seed has no variant on demo-chisel");
    await shopper.addToCart(variant.id, 2);
    await page.goto("/en/p/demo-chisel");
    await waitForHydration(page);
    const inline = page.getByRole("button", { name: "Add to cart", exact: true });
    const below = await inline.evaluate((element) => element.getBoundingClientRect().bottom);
    await page.mouse.wheel(0, below + 8);
    const bar = page.getByTestId("buy-bar");
    await expect(bar.getByText("At most 3 per order.")).toBeVisible();
    for (const name of ["Decrease quantity", "Increase quantity"]) {
      await expect(bar.getByRole("button", { name, includeHidden: true })).toBeDisabled();
    }
    await expect(bar.locator("button.fk-action-button")).toBeEnabled();
  });

  test("a refused add shows in the buy bar, and the server's lower limit replaces the page's (Q7, Q14)", async ({
    page,
    shopper,
    admin,
  }) => {
    const product = await shopper.product("demo-chisel");
    const [variant] = product.variants;
    if (variant === undefined) throw new Error("Seed has no variant on demo-chisel");
    await page.goto("/en/p/demo-chisel");
    await waitForHydration(page);
    try {
      // The shop lowers the limit after the page loaded with 3.
      await admin.setMaxOrderQuantity(product.id, variant.id, 2);
      // The bar shows once the inline add button has scrolled out of view (above the screen).
      const inline = page.getByRole("button", { name: "Add to cart", exact: true });
      const below = await inline.evaluate((element) => element.getBoundingClientRect().bottom);
      await page.mouse.wheel(0, below + 8);
      await expect(inline).not.toBeInViewport();
      const bar = page.getByTestId("buy-bar");
      await expect(bar).toBeVisible();
      const plus = bar.getByRole("button", { name: "Increase quantity", includeHidden: true });
      await plus.click();
      await plus.click();
      await expect(bar).toContainText("3");
      await bar.locator("button.fk-action-button").click();

      const failure = bar.locator(".text-danger");
      await expect(failure).toHaveText("You can order at most 2 of this item.");
      // The page now goes by the server's 2.
      const quantity = page.getByRole("spinbutton", { name: "Quantity", exact: true });
      await expect(quantity).toHaveAttribute("max", "2");
      await expect(quantity).toHaveAccessibleDescription("At most 2 per order.");
      await expect(page.getByRole("dialog", { name: /^Cart/ })).toBeHidden();
    } finally {
      await admin.setMaxOrderQuantity(product.id, variant.id, 3);
    }
  });

  test("a control the keyboard reaches is never left under the buy bar (WCAG 2.4.11)", async ({
    page,
  }) => {
    // A short screen: passing the add button must not bring the footer (and so hide the bar) into view.
    await page.setViewportSize({ width: 375, height: 500 });
    await page.goto("/en/p/demo-t-shirt");
    await waitForHydration(page);
    // A product with a variant choice shows the bar once its button is above the screen.
    const inline = page.getByRole("button", { name: "Add to cart", exact: true });
    const below = await inline.evaluate((element) => element.getBoundingClientRect().bottom);
    await page.mouse.wheel(0, below + 8);
    await expect(inline).not.toBeInViewport();
    await expect(page.locator("footer")).not.toBeInViewport();
    await expect(page.getByTestId("buy-bar")).toBeVisible();
    const guide = page.getByRole("link", { name: "Size guide", exact: true });
    let reached = false;
    for (let press = 0; press < 60 && !reached; press += 1) {
      await page.keyboard.press("Tab");
      reached = await guide.evaluate((element) => element === document.activeElement);
      const focused = page.locator(":focus");
      const top = await barTop(page);
      if (top !== null && (await focused.count()) === 1) {
        expect(await bottomOf(focused), `press ${String(press + 1)}`).toBeLessThanOrEqual(top);
      }
    }
    expect(reached, "Tab reaches the size guide").toBe(true);
  });
});
