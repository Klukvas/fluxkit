import { expect, test } from "../support/fixtures.ts";
import { waitForHydration } from "../support/flows.ts";

/**
 * The quantity field of `QuantityInput` (plan `docs/plans/2026-12-09-storefront-ux-consolidated.md`, A1). Review Q1: the
 * controlled field could not be emptied, so select-all, Backspace and 3 gave 13, and the cart autosaved it. Review Q8a: a
 * step button that reached its bound was natively disabled and dropped the keyboard focus to the page body.
 * Test fixture: the screwdriver has one variant with 120 in stock and no order limit.
 */
const SLUG = "demo-screwdriver";

test("the product page field can be emptied and retyped, left empty it goes back to the last number, and 0 with Enter adds 1", async ({
  page,
}) => {
  await page.goto(`/en/p/${SLUG}`);
  await waitForHydration(page);
  const quantity = page.getByRole("spinbutton", { name: "Quantity", exact: true });
  await quantity.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await expect(quantity).toHaveValue("");
  await page.keyboard.type("3");
  await expect(quantity).toHaveValue("3");

  // Emptied and left, the field shows the last valid number again.
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Tab");
  await expect(quantity).toHaveValue("3");

  // Focus selects the number, so typing replaces it.
  await quantity.focus();
  await page.keyboard.type("4");
  await expect(quantity).toHaveValue("4");

  // A number below 1 left with Enter becomes 1, and the add sends it.
  await page.keyboard.press("Tab");
  await quantity.focus();
  await page.keyboard.type("0");
  await expect(quantity).toHaveValue("0");
  const adding = page.waitForRequest(
    (request) =>
      request.method() === "POST" && new URL(request.url()).pathname === "/store/cart/items",
  );
  await page.keyboard.press("Enter");
  expect((await adding).postDataJSON()).toMatchObject({ quantity: 1 });
  await expect(quantity).toHaveValue("1");
});

test("a step button that reaches its bound keeps the keyboard focus (review Q8a)", async ({
  page,
}) => {
  await page.goto(`/en/p/${SLUG}`);
  await waitForHydration(page);
  const quantity = page.getByRole("spinbutton", { name: "Quantity", exact: true });
  const increase = page.getByRole("button", { name: "Increase quantity", exact: true });
  const decrease = page.getByRole("button", { name: "Decrease quantity", exact: true });
  await increase.click();
  await expect(quantity).toHaveValue("2");
  await decrease.focus();
  await page.keyboard.press("Enter");
  await expect(quantity).toHaveValue("1");
  await expect(decrease).toBeFocused();
  await expect(decrease).toHaveAttribute("aria-disabled", "true");
  // Pressed again at the bound, nothing changes and the focus stays.
  await page.keyboard.press("Enter");
  await expect(quantity).toHaveValue("1");
  await expect(decrease).toBeFocused();
});

test("the cart page saves only the retyped number, never the emptied field or a merged 13", async ({
  page,
  shopper,
}) => {
  const product = await shopper.product(SLUG);
  const [variant] = product.variants;
  if (variant === undefined) throw new Error(`Seed has no variant on ${SLUG}`);
  await shopper.addToCart(variant.id, 1);
  const saved: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "PATCH" && request.url().includes("/store/cart/items/")) {
      saved.push(request.postDataJSON());
    }
  });

  await page.goto("/en/cart");
  await waitForHydration(page);
  const quantity = page.getByRole("spinbutton", { name: "Quantity of Demo Screwdriver" });
  await expect(quantity).toHaveValue("1");
  await quantity.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await expect(quantity).toHaveValue("");
  const saving = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" && response.url().includes("/store/cart/items/"),
  );
  await page.keyboard.type("3");
  await saving;
  await expect(quantity).toHaveValue("3");
  // Leaving the field commits nothing more; a later step is the next save, so a stray write in between would show up.
  await page.keyboard.press("Tab");
  const stepping = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" && response.url().includes("/store/cart/items/"),
  );
  await page.getByRole("button", { name: "Increase quantity of Demo Screwdriver" }).click();
  await stepping;
  await expect(quantity).toHaveValue("4");
  expect(saved.map((body) => (body as { quantity: number }).quantity)).toEqual([3, 4]);
});
