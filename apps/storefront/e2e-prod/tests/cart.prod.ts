import { closeCart } from "../support/mobile-navigation.ts";
import {
  hasTouch,
  pressOrTap,
  reachable,
  target44,
  activate,
  desktopViewport,
} from "../support/mobile.ts";
import { test, expect } from "../support/fixtures.ts";
import {
  addProductToCart,
  lowStockCandidates,
  openAvailableProduct,
  selectVariant,
  waitForStorefront,
} from "../support/catalog.ts";
import { cartLines, expectCartBadge, readCart } from "../support/journeys.ts";
import { message } from "../support/messages.ts";

test(
  "guest cart adds, changes quantity, removes the line and empties its badge",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    const locale = "en";
    await test.step("Add one available product through its product page", async () => {
      const selected = await openAvailableProduct(page, smoke.api, { locale });
      await addProductToCart(page, selected, locale);
      await expectCartBadge(page, 1, locale);
    });
    await test.step("Change the quantity and wait for the saved cart and badge", async () => {
      await page.goto(`/${locale}/cart`);
      const lines = cartLines(page, locale);
      await expect(lines.locator(":scope > li")).toHaveCount(1);
      const quantity = lines.getByRole("spinbutton");
      await expect(quantity).toHaveValue("1");
      const [saved] = await Promise.all([
        page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname.startsWith("/store/cart/items/") &&
            response.request().method() === "PATCH",
        ),
        quantity.fill("2").then(() => quantity.blur()),
      ]);
      expect(saved.status()).toBe(200);
      await expect(quantity).toHaveValue("2");
      await expectCartBadge(page, 2, locale);
      expect((await readCart(smoke, locale)).itemCount).toBe(2);
    });
    await test.step("Remove the only line and verify the empty state survives reload", async () => {
      const cart = await readCart(smoke, locale);
      const line = cart.lines[0];
      expect(line).toBeDefined();
      if (line === undefined) throw new Error("Smoke cart unexpectedly has no line");
      await activate(
        cartLines(page, locale).getByRole("button", {
          name: message(locale, "cart.line.remove", { title: line.title }),
          exact: true,
        }),
      );
      await expect(
        page.getByRole("heading", { name: message(locale, "cart.empty.title"), exact: true }),
      ).toBeVisible();
      await expectCartBadge(page, 0, locale);
      await page.reload();
      await expect(
        page.getByRole("heading", { name: message(locale, "cart.empty.title"), exact: true }),
      ).toBeVisible();
      await expectCartBadge(page, 0, locale);
      expect((await readCart(smoke, locale)).lines).toEqual([]);
    });
  },
);

test(
  "the cart drawer exposes a readable localized title and item count",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    const selected = await openAvailableProduct(page, smoke.api);
    await addProductToCart(page, selected);
    await test.step("Check the accessible dialog name including the separating space", async () => {
      const dialog = page.getByRole("dialog").filter({
        has: page.getByRole("link", { name: message("uk", "cart.drawer.viewCart"), exact: true }),
      });
      // Known product bug: adjacent drawer title and count currently omit this separating space.
      await expect(dialog).toHaveAccessibleName(
        `${message("uk", "cart.title")} ${message("uk", "cart.count.one", { count: 1 })}`,
      );
    });
  },
);

test(
  "mobile drawer saves quantity, restores focus, explains delivery and removes the last line by keyboard",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    await desktopViewport(page, { width: 375, height: 812 });
    const selected = await openAvailableProduct(page, smoke.api);
    const header = page
      .getByRole("banner")
      .getByRole("link", { name: new RegExp(message("uk", "nav.cart")) });
    await test.step("Open the empty drawer and dismiss with its real backdrop control", async () => {
      await activate(header);
      const dialog = page.getByRole("dialog");
      await expect(
        dialog.getByRole("link", { name: message("uk", "cart.empty.action"), exact: true }),
      ).toHaveAttribute("href", "/uk/catalog");
      await activate(
        dialog
          .getByRole("button", { name: message("uk", "cart.drawer.close"), exact: true })
          .first(),
        { position: { x: 10, y: 10 } },
      );
      await expect(dialog).toBeHidden();
      await expect(header).toBeFocused();
    });
    await addProductToCart(page, selected);
    await test.step("Save two units in the drawer and dismiss back to the product submitter", async () => {
      const dialog = page.getByRole("dialog");
      const increase = dialog.getByRole("button", {
        name: message("uk", "cart.line.increase", { title: selected.product.title }),
        exact: true,
      });
      await increase.focus();
      await pressOrTap(increase);
      await expect.poll(async () => (await readCart(smoke, "uk")).itemCount).toBe(2);
      await expectCartBadge(page, 2, "uk");
      if (await hasTouch(page)) await closeCart(page, "uk");
      else await page.keyboard.press("Escape");
      await expect(
        page
          .locator("[data-product-summary]")
          .getByRole("button", { name: message("uk", "product.addToCart"), exact: true }),
      ).toBeFocused();
      await expect(
        page.getByText(message("uk", "product.quantity.inCart", { count: 2 }), { exact: true }),
      ).toBeVisible();
      await activate(header);
      await expect(dialog).toBeVisible();
      const savedCart = await readCart(smoke, "uk");
      if (savedCart.freeShipping !== null) {
        const remaining = savedCart.freeShipping.remaining.amount;
        const label =
          remaining === 0
            ? message("uk", "cart.freeShipping.reached")
            : message("uk", "cart.freeShipping.remaining", {
                amount: new Intl.NumberFormat("uk", { style: "currency", currency: "UAH" }).format(
                  remaining / 100,
                ),
              });
        await expect(dialog.getByText(label, { exact: true })).toBeVisible();
      }
      await activate(
        dialog.getByRole("link", { name: message("uk", "cart.drawer.viewCart"), exact: true }),
      );
      await expect(page).toHaveURL(/\/uk\/cart$/);
      const checkout = page.getByRole("link", {
        name: message("uk", "cart.checkout"),
        exact: true,
      });
      await target44(checkout);
      await reachable(checkout);
      await expect(
        page.getByText(message("uk", "cartDelivery.note"), { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("navigation", { name: message("uk", "funnel.label"), exact: true }),
      ).toBeVisible();
    });
    await test.step("Remove the final line and restore heading focus while retaining the live announcement", async () => {
      const remove = cartLines(page, "uk").getByRole("button", {
        name: message("uk", "cart.line.remove", { title: selected.product.title }),
        exact: true,
      });
      await remove.focus();
      await pressOrTap(remove);
      await expect(
        page.getByRole("heading", { name: message("uk", "cart.empty.title"), exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { level: 1, name: message("uk", "cart.title"), exact: true }),
      ).toBeFocused();
      await expectCartBadge(page, 0, "uk");
      const total = new Intl.NumberFormat("uk", { style: "currency", currency: "UAH" }).format(0);
      await expect(
        page
          .getByRole("status")
          .filter({ hasText: message("uk", "cart.announce.removed", { count: 0, total }) }),
      ).toBeVisible();
    });
  },
);

test(
  "a live single-variant card adds its exact SKU and rapid quantity clicks save one server-priced update",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    const listing = await smoke.api.json<import("@fluxkit/api-client").ProductList>(
      "/store/products?locale=en&limit=100",
    );
    const item = listing.items.find(
      (item) => item.defaultVariantId !== null && item.availability === "in_stock",
    );
    expect(item).toBeDefined();
    if (item === undefined || item.defaultVariantId === null)
      throw new Error("No in-stock single-variant listing");
    await page.goto("/en/catalog");
    await test.step("Add through a catalog card, with no price supplied by the browser", async () => {
      let card = page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: item.title, exact: true }) });
      // Search the actual title only if the chosen live product is outside the first catalog page.
      if ((await card.count()) === 0) {
        await page.goto(`/en/search?q=${encodeURIComponent(item.title)}`);
        card = page
          .getByRole("article")
          .filter({ has: page.getByRole("heading", { name: item.title, exact: true }) });
      }
      // CardActionLabel exposes its short label below sm and its full label above it.
      const label = (await page.evaluate(() => matchMedia("(min-width: 640px)").matches))
        ? message("en", "product.addToCart")
        : message("en", "product.card.addShort");
      const add = card.getByRole("button", {
        name: `${label} ${item.title}`,
        exact: true,
      });
      expect((await add.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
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
        variantId: item.defaultVariantId,
        quantity: 1,
      });
      await expect(page.getByRole("dialog")).toContainText(item.title);
      if (await hasTouch(page)) await closeCart(page, "en");
      else await page.keyboard.press("Escape");
      await expectCartBadge(page, 1, "en");
      await expect(card.getByRole("status")).toHaveText(message("en", "product.added"));
    });
    await page.goto("/en/cart");
    await test.step("Debounce three quick increments and display only the server's totals", async () => {
      await expect(
        page.getByRole("banner").getByRole("link", { name: /Cart.*1 item/ }),
      ).toBeVisible();
      const writes: { quantity: number }[] = [];
      page.on("request", (request) => {
        if (
          request.method() === "PATCH" &&
          new URL(request.url()).pathname.startsWith("/store/cart/items/")
        )
          writes.push(request.postDataJSON() as { quantity: number });
      });
      const increase = cartLines(page, "en").getByRole("button", {
        name: message("en", "cart.line.increase", { title: item.title }),
        exact: true,
      });
      await activate(increase, { clickCount: 3, delay: 20 });
      await expect(cartLines(page, "en").getByRole("spinbutton")).toHaveValue("4");
      await expect.poll(async () => (await readCart(smoke, "en")).itemCount).toBe(4);
      expect(writes).toEqual([{ quantity: 4 }]);
      const cart = await readCart(smoke, "en");
      const amount = new Intl.NumberFormat("en", { style: "currency", currency: "UAH" }).format(
        cart.total.amount / 100,
      );
      await expect(page.getByRole("definition").filter({ hasText: amount }).first()).toBeVisible();
      await expect(
        page.getByText(message("en", "cartDelivery.note"), { exact: true }),
      ).toBeVisible();
      await expect(
        page
          .getByRole("status")
          .filter({ hasText: message("en", "cart.announce.updated", { count: 4, total: amount }) }),
      ).toBeVisible();
    });
  },
);

test("real low-stock hints cap a disposable cart and recover after lowering its quantity", async ({
  page,
  smoke,
}) => {
  type Blocker = { selected: import("../support/catalog.ts").ProductSelection; cap: number };
  const found =
    await test.step("Find a genuine counted stock blocker without changing inventory", async (): Promise<
      Blocker | undefined
    > => {
      // Six is a conservative test-write ceiling, never an expected stock count. The API supplies the actual cap.
      const writeCeiling = 6;
      const candidates = await lowStockCandidates(smoke.api);
      for (const selected of candidates) {
        const response = await smoke.api.fetch("/store/cart/items?locale=en", {
          method: "POST",
          data: { variantId: selected.variant.id, quantity: writeCeiling },
        });
        expect(response.status()).toBe(200);
        const cart = (await response.json()) as import("@fluxkit/api-client").Cart;
        expect(cart.lines).toHaveLength(1);
        const line = cart.lines[0];
        expect(line?.variantId).toBe(selected.variant.id);
        if (
          cart.requiresShipping &&
          line?.insufficientStock &&
          line.maxQuantity !== null &&
          line.maxQuantity > 0 &&
          line.maxQuantity < writeCeiling
        ) {
          return { selected, cap: line.maxQuantity };
        }
        // No blocker (for example backorders), sold-out meanwhile, or no modest disclosed cap: release only our own cart.
        expect((await smoke.api.fetch("/store/cart", { method: "DELETE" })).status()).toBe(204);
      }
      return undefined;
    });
  test.skip(
    found === undefined,
    "Bounded discovery found no physical low_stock variant whose own six-unit guest cart exposes a positive maxQuantity below six; no inventory/order is changed.",
  );
  if (found === undefined) return;
  const { selected, cap } = found;
  const quantityLabel = message("en", "cart.line.quantity", { title: selected.product.title });
  const hint = message("en", "cart.stock.only", { count: cap });
  const blockedQuantity = cap + 1;
  await test.step("Read one existing cart unit on the product page before introducing the blocker", async () => {
    const saved = await smoke.api.fetch(`/store/cart/items/${selected.variant.id}?locale=en`, {
      method: "PATCH",
      data: { quantity: 1 },
    });
    expect(saved.status()).toBe(200);
    const cart = (await saved.json()) as import("@fluxkit/api-client").Cart;
    expect(cart.lines[0]).toMatchObject({
      quantity: 1,
      insufficientStock: false,
      maxQuantity: null,
    });
    await page.goto(`/en/p/${selected.product.slug}`);
    await selectVariant(page, selected.product, selected.variant);
    await expect(
      page.getByText(
        message("en", "product.quantity.inCart", { count: cart.lines[0]?.quantity ?? 0 }),
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      page
        .locator("[data-product-summary]")
        .getByRole("button", { name: message("en", "product.addToCart"), exact: true }),
    ).toHaveAttribute("aria-disabled", "false");
  });
  await test.step("Exceed only the actual disclosed cap and show the actionable cart hint", async () => {
    await page.goto("/en/cart");
    await waitForStorefront(page);
    const line = cartLines(page, "en").locator(":scope > li");
    const quantity = line.getByRole("spinbutton", { name: quantityLabel, exact: true });
    const [saved] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/store/cart/items/${selected.variant.id}` &&
          response.request().method() === "PATCH",
      ),
      quantity.fill(String(blockedQuantity)).then(() => quantity.blur()),
    ]);
    expect(saved.status()).toBe(200);
    const cart = (await saved.json()) as import("@fluxkit/api-client").Cart;
    expect(cart.lines[0]).toMatchObject({
      quantity: blockedQuantity,
      insufficientStock: true,
      maxQuantity: cap,
    });
    await expect(line.getByText(hint, { exact: true })).toBeVisible();
    await expect(
      line.getByRole("button", {
        name: message("en", "cart.line.increase", { title: selected.product.title }),
        exact: true,
      }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: message("en", "cart.checkout"), exact: true }),
    ).toBeDisabled();
    await expect(
      page.getByRole("link", { name: message("en", "cart.checkout"), exact: true }),
    ).toHaveCount(0);
  });
  await test.step("The selected product uses current API quantity and remaining stock to refuse another add", async () => {
    const cart = await readCart(smoke, "en");
    await page.goto(`/en/p/${selected.product.slug}`);
    await selectVariant(page, selected.product, selected.variant);
    const plural = new Intl.PluralRules("en").select(cap);
    await expect(
      page.getByText(
        message("en", `product.quantity.stockLimit.${plural}`, {
          count: cap,
          inCart: cart.lines[0]?.quantity ?? 0,
        }),
        { exact: true },
      ),
    ).toBeVisible();
    const summary = page.locator("[data-product-summary]");
    await expect(
      summary.getByRole("button", { name: message("en", "product.addToCart"), exact: true }),
    ).toHaveAttribute("aria-disabled", "true");
    await expect(summary.getByRole("spinbutton")).toHaveAttribute("max", "1");
    await expect(summary.getByRole("spinbutton")).toBeDisabled();
  });
  await test.step("Direct checkout explains the stock blocker before its form without attempting an order", async () => {
    await page.goto("/en/checkout");
    await waitForStorefront(page);
    const warning = page.getByRole("status").filter({
      has: page.getByText(message("en", "checkout.stock.description"), { exact: true }),
    });
    await expect(warning).toBeVisible();
    await expect(warning.getByText(hint, { exact: true })).toBeVisible();
    const submit = page.getByRole("button", {
      name: message("en", "checkout.submit"),
      exact: true,
    });
    await expect(submit).toBeDisabled();
    expect(
      await warning.evaluate((node) => {
        const form = document.querySelector("main form:not([role=search])");
        return (
          form !== null &&
          Boolean(node.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING)
        );
      }),
    ).toBe(true);
    const link = warning.getByRole("link");
    await expect(link).toHaveAttribute("href", `/en/cart#cart-line-${selected.variant.id}`);
    await activate(link);
  });
  await test.step("One decrease lands on the server cap, clears the hint and restores the checkout link", async () => {
    const line = cartLines(page, "en").locator(":scope > li");
    const [saved] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/store/cart/items/${selected.variant.id}` &&
          response.request().method() === "PATCH",
      ),
      activate(
        line.getByRole("button", {
          name: message("en", "cart.line.decrease", { title: selected.product.title }),
          exact: true,
        }),
      ),
    ]);
    expect(saved.status()).toBe(200);
    const cart = (await saved.json()) as import("@fluxkit/api-client").Cart;
    expect(cart.lines[0]).toMatchObject({
      quantity: cap,
      insufficientStock: false,
      maxQuantity: null,
    });
    await expect(line.getByRole("spinbutton", { name: quantityLabel, exact: true })).toHaveValue(
      String(cap),
    );
    await expect(line.getByText(hint, { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: message("en", "cart.checkout"), exact: true }),
    ).toBeVisible();
    await expect(
      line.getByText(message("en", "availability.low_stock"), { exact: true }),
    ).toBeVisible();
  });
});
