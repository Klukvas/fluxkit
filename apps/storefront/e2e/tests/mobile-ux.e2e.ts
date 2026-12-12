import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { expect, test, uniqueEmail } from "../support/fixtures.ts";
import { sortButton, waitForCheckoutSections } from "../support/flows.ts";
import { SHOP_NAME } from "../support/shop-name.ts";

/**
 * The mobile batch of the UX review (plan `docs/plans/2026-11-03-storefront-mobile-ux.md`), on a 390 x 844 touch screen
 * unless a test says otherwise: a sticky one-row header, the product page's buy bar and cart drawer, the filter sheet, the
 * cart's and the checkout's sticky bottom bars, the checkout summary above the form, the order page's heading and link
 * callout, tap-target sizes, no horizontal scroll, and no hydration error on any of these pages.
 */

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
test.use(PHONE);

const HYDRATION = /hydrat|#418|#423|#425/i;

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

async function box(
  locator: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("the element has no box (not rendered)");
  return found;
}

/**
 * The box of an element once it has stopped changing: two equal reads 100 ms apart, within 5 s. Until ADR 0048 the header's
 * search box was a `Suspense` fallback swapped for the streamed box (it now renders inside the shell); a single read could
 * land on the swap and see no box (the flake of the "one row" test, 4 to 5 of 30 runs on `d37bb4d`, fixed in PR 217).
 */
async function stableBox(
  locator: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  let previous: { x: number; y: number; width: number; height: number } | null = null;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const current = await locator.boundingBox();
    if (
      current !== null &&
      previous !== null &&
      current.x === previous.x &&
      current.y === previous.y &&
      current.width === previous.width &&
      current.height === previous.height
    ) {
      return current;
    }
    previous = current;
    await locator.page().waitForTimeout(100);
  }
  throw new Error("the element has no stable box within 5 s");
}

/** Scrolls until the inline "Add to cart" button is above the screen: where a product with a variant choice gets its buy bar. */
async function scrollPastAddButton(page: Page): Promise<void> {
  const inline = page.getByRole("button", { name: "Add to cart", exact: true });
  const bottom = await inline.evaluate((element) => element.getBoundingClientRect().bottom);
  await page.mouse.wheel(0, bottom + 8);
  await expect(inline).not.toBeInViewport();
  // The bar yields to the footer by design: on a tall screen the short demo pages would show it right after the button.
  await expect(page.locator("footer")).not.toBeInViewport();
}

/**
 * Waits until the header's cart badge read the cart (the islands are hydrated). Enough for the header's search row too: since
 * ADR 0048 the search box, its row and the cart badge are in the shell with no `Suspense` boundary between them, so they
 * hydrate in one commit. Before, the box's own boundary could still be dehydrated when the badge was ready (the D-04 flake,
 * PR 240 waited for a `data-hydrated` marker on the box; removed with the boundary).
 */
async function hydrated(page: Page): Promise<void> {
  await expect(page.getByRole("banner").getByRole("link", { name: /Cart|Кошик/ })).toContainText(
    /in the cart|у кошику/,
  );
}

async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
}

test("the header is one sticky row; the search opens behind its icon and Escape closes it (D-04)", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await page.goto("/uk/catalog");
  await hydrated(page);
  const header = page.getByRole("banner");
  expect((await box(header)).height).toBeLessThanOrEqual(64);
  await expect(page.getByRole("combobox", { name: "Пошук товарів" })).toBeHidden();

  await page.mouse.wheel(0, 1200);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
  // Still at the top of the screen, with the cart in reach.
  expect((await box(header)).y).toBe(0);
  await expect(header.getByRole("link", { name: /Кошик/ })).toBeInViewport();

  // A button once hydrated (a link only without a script, UX plan 2026-12-09 lane D): Space presses it too.
  const toggle = header.getByRole("button", { name: "Пошук", exact: true });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const searchBox = page.getByRole("combobox", { name: "Пошук товарів" });
  await expect(searchBox).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(searchBox).toBeHidden();
  await expect(toggle).toBeFocused();
  await page.keyboard.press("Space");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(searchBox).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe("");
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  expect(errors.filter((line) => HYDRATION.test(line))).toEqual([]);
});

test("without a script the search icon shows the search row (:target), and the box searches on every page, streamed ones too (review M2 of PR 216)", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ ...PHONE, javaScriptEnabled: false, baseURL });
  const page = await context.newPage();
  // The catalog, product and results pages streamed the header's box until ADR 0048: without a script the form must be there.
  for (const path of ["/en", "/en/catalog", "/en/p/demo-hoodie", "/en/search?q=demo"]) {
    await page.goto(path);
    await page.getByRole("banner").getByRole("link", { name: "Search", exact: true }).click();
    await page.getByRole("combobox", { name: "Search products" }).fill("screwdriver");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page, path).toHaveURL(/\/en\/search\?q=screwdriver$/);
  }
  await context.close();
});

test("the cart drawer closes before the header search row is used", async ({ page }) => {
  // A short screen: passing the add button must not bring the footer (and so hide the bar) into view.
  await page.setViewportSize({ width: 390, height: 500 });
  await page.goto("/en/p/demo-hoodie");
  await hydrated(page);
  await scrollPastAddButton(page);
  await page.getByTestId("buy-bar").locator("button").last().click();
  const drawer = page.getByRole("dialog", { name: /^Cart/ });
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  // The toggle, not the row's submit button of the same name.
  await page.getByRole("banner").locator('a[href="#site-search"][role="button"]').click();
  const searchBox = page.getByRole("combobox", { name: "Search products" });
  await expect(searchBox).toBeFocused({ timeout: 2000 });
  const hit = await searchBox.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === element;
  });
  expect(hit).toBe(true);
});

test("the product page's buy bar shows while the add button is out of view, adds, and the drawer links to the cart (D-02)", async ({
  page,
}) => {
  const errors = collectErrors(page);
  // A short screen: passing the add button must not bring the footer (and so hide the bar) into view.
  await page.setViewportSize({ width: 390, height: 500 });
  await page.goto("/en/p/demo-hoodie");
  await hydrated(page);
  const bar = page.getByTestId("buy-bar");
  const inline = page.getByRole("button", { name: "Add to cart", exact: true });
  // One add button for assistive technology: the bar is a pointer shortcut.
  await expect(inline).toHaveCount(1);
  await expect(bar).toHaveAttribute("aria-hidden", "true");
  // The hoodie has a variant choice: the bar waits until the shopper has scrolled past the button, so one tap cannot add
  // the default variant before the option picker was seen.
  await expect(inline).not.toBeInViewport();
  // Let the observers report once, so "hidden" is the rule's answer and not the state before the first observation.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await expect(bar).toBeHidden();
  await scrollPastAddButton(page);
  await expect(bar).toBeVisible();
  await expect(bar).toContainText("Black, S");
  const barAdd = bar.locator("button").last();
  expect((await box(barAdd)).height).toBeGreaterThanOrEqual(44);
  expect((await box(barAdd)).width).toBeGreaterThan(300);

  await barAdd.click();
  const drawer = page.getByRole("dialog", { name: /^Cart/ });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("link", { name: "View cart", exact: true })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(barAdd).toBeFocused();
  await expect(
    page.getByRole("banner").getByRole("link", { name: /1 item in the cart/ }),
  ).toBeVisible();

  // The inline button in view: the bar goes away; it is full width and 48 px on a phone.
  await inline.scrollIntoViewIfNeeded();
  await expect(bar).toBeHidden();
  expect((await box(inline)).height).toBeGreaterThanOrEqual(48);
  expect((await box(inline)).width).toBeGreaterThan(300);
  // Keyboard: the button keeps the focus while it adds (review A1).
  await inline.focus();
  await page.keyboard.press("Enter");
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(
    page.getByRole("banner").getByRole("link", { name: /2 items in the cart/ }),
  ).toBeVisible();
  await expect(inline).toBeFocused();
  // The footer in view: no bar over it.
  await page.getByRole("contentinfo").scrollIntoViewIfNeeded();
  await expect(bar).toBeHidden();
  expect(errors.filter((line) => HYDRATION.test(line))).toEqual([]);
});

test("a product with one variant shows the buy bar from the first screen while its button is below the fold", async ({
  page,
}) => {
  // A short screen keeps the add button below the fold whatever the page's layout.
  await page.setViewportSize({ width: 390, height: 500 });
  await page.goto("/en/p/demo-screwdriver");
  await hydrated(page);
  const inline = page.getByRole("button", { name: "Add to cart", exact: true });
  await expect(inline).not.toBeInViewport();
  // No choice to make: the bar shows as soon as the button is out of view, without scrolling past it.
  await expect(page.getByTestId("buy-bar")).toBeVisible();
});

test("the filters open as a sheet: focus inside, Tab kept in, Escape returns, Apply filters; full-row checkboxes (D-05, A-02)", async ({
  page,
}) => {
  await page.goto("/en/catalog");
  await hydrated(page);
  const filters = page.getByRole("link", { name: "Filters", exact: true });
  // Next to the sort.
  const sort = sortButton(page);
  expect(
    Math.abs(
      (await box(filters)).y +
        (await box(filters)).height -
        ((await box(sort)).y + (await box(sort)).height),
    ),
  ).toBeLessThan(4);

  await filters.click();
  const sheet = page.getByRole("dialog", { name: "Filters" });
  await expect(sheet).toBeVisible();
  expect((await box(sheet)).height).toBeGreaterThanOrEqual(840);
  const close = sheet.getByRole("button", { name: "Close the filters" });
  await expect(close).toBeFocused();
  // Shift+Tab from the first control goes to the last one inside the sheet, Tab from it back to the first.
  await page.keyboard.press("Shift+Tab");
  await expect(sheet.getByRole("button", { name: "Apply filters" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(filters).toBeFocused();

  await filters.click();
  const brand = sheet.getByRole("group", { name: "Brand" });
  const row = brand.locator("label").first();
  const rowBox = await box(row);
  expect(rowBox.height).toBeGreaterThanOrEqual(44);
  expect(rowBox.width).toBeGreaterThan(300);
  // A tap at the row's far end (not on the box or its words) ticks it.
  await page.mouse.click(rowBox.x + rowBox.width - 10, rowBox.y + rowBox.height / 2);
  await expect(brand.getByRole("checkbox").first()).toBeChecked();
  // The sticky Apply is on the screen without scrolling the sheet.
  await expect(sheet.getByRole("button", { name: "Apply filters" })).toBeInViewport();
  await sheet.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/f=brand%3Ademo-brand/);
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("link", { name: "Filters (1)", exact: true })).toBeVisible();
});

test("without a script the Filters link shows the form in place, and it applies", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ ...PHONE, javaScriptEnabled: false, baseURL });
  const page = await context.newPage();
  await page.goto("/en/catalog");
  const apply = page.getByRole("button", { name: "Apply filters" });
  await expect(apply).toBeHidden();
  await page.getByRole("link", { name: "Filters", exact: true }).click();
  await expect(apply).toBeVisible();
  await page.getByRole("group", { name: "Price, UAH" }).getByLabel("From").fill("1000");
  await apply.click();
  await expect(page).toHaveURL(/\/en\/catalog\?price=100000\.\.$/);
  await context.close();
});

test("the cart is stacked cards with 44 px controls, and its total and checkout stay at the bottom (D-09)", async ({
  page,
  shopper,
}) => {
  for (const sku of [
    "DEMO-HOODIE-BLACK-S",
    "DEMO-HOODIE-BLACK-M",
    "DEMO-HOODIE-BLUE-L",
    "DEMO-HOODIE-BLUE-M",
  ]) {
    const variant = await shopper.variantBySku("demo-hoodie", sku);
    await shopper.addToCart(variant.id, 1);
  }
  const tee = await shopper.variantBySku("demo-t-shirt", "DEMO-T-SHIRT-BLACK-M");
  await shopper.addToCart(tee.id, 1);
  await page.goto("/en/cart");
  await hydrated(page);
  const checkout = page.getByRole("link", { name: "Go to checkout", exact: true });
  // The lines are taller than the screen: the checkout link is still on it, at the bottom.
  await expect(checkout).toBeInViewport();
  const linkBox = await box(checkout);
  expect(linkBox.y + linkBox.height).toBeGreaterThan(700);
  expect(linkBox.height).toBeGreaterThanOrEqual(44);
  expect(linkBox.width).toBeGreaterThan(300);
  for (const remove of await page.getByRole("button", { name: /^Remove / }).all()) {
    expect((await box(remove)).height).toBeGreaterThanOrEqual(44);
  }
  // The SKU fits on one line now.
  const sku = page.getByText("SKU: DEMO-HOODIE-BLACK-S");
  expect((await box(sku)).height).toBeLessThan(30);
  expect(await horizontalOverflow(page)).toBe(0);

  const lines = page.getByRole("list", { name: "Items in the cart" });
  await lines.evaluate((list) => {
    const { top, height } = list.getBoundingClientRect();
    window.scrollTo(0, window.scrollY + top + height / 2);
  });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await expect(checkout).toBeInViewport({ ratio: 1 });
  expect((await box(checkout)).y).toBeCloseTo(linkBox.y, 0);
});

test.describe("desktop cart", () => {
  test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false, isMobile: false });

  test("the cart summary sits beside the first line at 1280 px", async ({ page, shopper }) => {
    const tee = await shopper.variantBySku("demo-t-shirt", "DEMO-T-SHIRT-BLACK-M");
    await shopper.addToCart(tee.id, 1);
    await page.goto("/en/cart");
    await hydrated(page);
    const firstLine = page
      .getByRole("list", { name: "Items in the cart" })
      .getByRole("listitem")
      .first();
    const heading = page.getByRole("heading", { name: "Order summary" });
    const lineBox = await box(firstLine);
    expect((await box(heading)).x).toBeGreaterThan(lineBox.x + lineBox.width);
  });
});

test("the checkout shows the order collapsed above the form and a sticky 'Place the order' with the total (D-03)", async ({
  page,
  shopper,
}) => {
  const tee = await shopper.variantBySku("demo-t-shirt", "DEMO-T-SHIRT-BLACK-M");
  await shopper.addToCart(tee.id, 2);
  await page.goto("/en/checkout");
  await hydrated(page);
  await waitForCheckoutSections(page);
  for (const id of ["contact", "delivery", "payment"]) {
    const sectionHeader = page.locator(`#checkout-section-${id}-header`);
    expect((await box(sectionHeader)).height).toBeGreaterThanOrEqual(44);
  }
  const toggle = page.getByRole("button", { name: /^Your order/ });
  await expect(toggle).toBeInViewport();
  await expect(toggle).toContainText("2 items");
  await expect(toggle).toContainText("UAH 1,198.00");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  const lines = page.getByRole("list", { name: "Items in the order" });
  await expect(lines).toBeHidden();
  await toggle.click();
  await expect(lines).toBeVisible();
  // Above the form.
  expect((await box(lines)).y).toBeLessThan(
    (await box(page.getByLabel("Email", { exact: true }))).y,
  );

  const submit = page.getByRole("button", { name: "Place the order" });
  await expect(submit).toBeInViewport();
  expect((await box(submit)).height).toBeGreaterThanOrEqual(48);
  // A focused field is never under the bar.
  const phone = page.getByLabel("Phone", { exact: true });
  await phone.focus();
  expect((await box(phone)).y + (await box(phone)).height).toBeLessThan((await box(submit)).y);
  expect(await horizontalOverflow(page)).toBe(0);
});

test("the order page keeps the number on one line and shows the link as a compact callout (D-10)", async ({
  page,
  shopper,
}, testInfo) => {
  const tee = await shopper.variantBySku("demo-t-shirt", "DEMO-T-SHIRT-BLACK-M");
  await shopper.addToCart(tee.id, 1);
  const order = await shopper.checkout({
    email: uniqueEmail(testInfo, "mobile-order"),
    idempotencyKey: randomUUID(),
    shipping: true,
  });
  await page.goto(`/uk/order/${order.number}#t=${String(order.accessToken)}`);
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText(`Замовлення ${order.number}`);
  const lineHeight = await heading.evaluate((element) =>
    parseFloat(getComputedStyle(element).lineHeight),
  );
  expect((await box(heading)).height).toBeLessThan(lineHeight * 1.5);
  const field = page.getByLabel("Посилання на ваше замовлення");
  const copy = page.getByRole("button", { name: "Скопіювати посилання" });
  // On a phone the button sits under a full-width field (review m5 of PR 216: beside it the field was 97 px).
  expect((await box(field)).width).toBeGreaterThan(300);
  expect((await box(copy)).y).toBeGreaterThan((await box(field)).y);
  expect((await box(copy)).height).toBeGreaterThanOrEqual(44);
  expect((await box(field)).y).toBeGreaterThan((await box(heading)).y);
  expect(await horizontalOverflow(page)).toBe(0);
});

test("touch targets: breadcrumbs 44 px, the card's brand is not a separate target (A-02, N5)", async ({
  page,
}) => {
  await page.goto("/en/p/demo-hoodie");
  const crumb = page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link").first();
  expect((await box(crumb)).height).toBeGreaterThanOrEqual(44);
  await page.goto("/en/catalog");
  const brand = page.getByRole("link", { name: "Demo Brand" }).first();
  expect(await brand.evaluate((element) => getComputedStyle(element).pointerEvents)).toBe("none");
});

for (const width of [360, 390, 768]) {
  test(`no horizontal scroll and no hydration error at ${String(width)} px`, async ({
    page,
    shopper,
  }) => {
    const errors = collectErrors(page);
    await page.setViewportSize({ width, height: 844 });
    const tee = await shopper.variantBySku("demo-t-shirt", "DEMO-T-SHIRT-BLACK-M");
    await shopper.addToCart(tee.id, 1);
    for (const path of [
      "/uk",
      "/uk/catalog",
      "/en/p/demo-hoodie",
      "/uk/cart",
      "/en/checkout",
      "/uk/search?q=demo",
    ]) {
      await page.goto(path);
      await hydrated(page);
      expect(await horizontalOverflow(page), path).toBe(0);
    }
    expect(errors.filter((line) => HYDRATION.test(line))).toEqual([]);
  });
}

// Review B1 of PR 216: the search icon is for phones and tablets only. An unlayered component class beat `lg:hidden`, so the
// icon showed between the category links and the search box on desktop; no test noticed.
for (const width of [1024, 1280]) {
  test.describe(`desktop ${String(width)} px`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: false, isMobile: false });

    test("the header has no search icon and keeps its one row: logo, search box, cart (review B1 of PR 216)", async ({
      page,
    }) => {
      await page.goto("/en/catalog");
      await hydrated(page);
      const header = page.getByRole("banner");
      await expect(header.locator('a[href="#site-search"]')).toBeHidden();
      // The whole banner keeps a 64 px budget, minus a filled header.top slot (its items render before the row).
      const aboveRow = await header.evaluate((banner) => {
        const row = banner.querySelector(":scope > .fk-header-row");
        const before = [...banner.children].slice(
          0,
          row === null ? 0 : [...banner.children].indexOf(row),
        );
        return before.reduce((sum, item) => sum + item.getBoundingClientRect().height, 0);
      });
      expect((await stableBox(header)).height - aboveRow).toBeLessThanOrEqual(64);
      const logo = await stableBox(header.getByRole("link", { name: SHOP_NAME.en, exact: true }));
      const search = await stableBox(header.getByRole("combobox", { name: "Search products" }));
      const cart = await stableBox(header.getByRole("link", { name: /Cart/ }));
      const middle = (item: { y: number; height: number }) => item.y + item.height / 2;
      expect(Math.abs(middle(logo) - middle(search))).toBeLessThan(8);
      expect(Math.abs(middle(search) - middle(cart))).toBeLessThan(8);
      expect(logo.x).toBeLessThan(search.x);
      expect(search.x).toBeLessThan(cart.x);
    });

    test("without a script the header still has a working search box on a streamed page (review M2 of PR 216)", async ({
      browser,
      baseURL,
    }) => {
      const context = await browser.newContext({
        viewport: { width, height: 800 },
        javaScriptEnabled: false,
        baseURL,
      });
      const page = await context.newPage();
      await page.goto("/en/catalog");
      await page.getByRole("combobox", { name: "Search products" }).fill("screwdriver");
      await page.getByRole("button", { name: "Search", exact: true }).click();
      await expect(page).toHaveURL(/\/en\/search\?q=screwdriver$/);
      await context.close();
    });
  });
}
