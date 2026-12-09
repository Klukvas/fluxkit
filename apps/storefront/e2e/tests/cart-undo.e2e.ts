import type { Locator, Page } from "@playwright/test";
import { CART_CHANGED_EVENT } from "../../src/lib/cart-events.ts";
import { expect, test } from "../support/fixtures.ts";
import { tabTo, waitForHydration } from "../support/flows.ts";

const title = "Demo Template Pack";
const undoName = `Undo removing ${title}`;

async function expectNoOverlap(notice: Locator, other: Locator) {
  await expect
    .poll(async () => {
      const [a, b] = await Promise.all([notice.boundingBox(), other.boundingBox()]);
      if (!a || !b) return null;
      return (
        a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
      );
    })
    .toBe(false);
}

async function expectPointerTarget(control: Locator) {
  await expect
    .poll(() =>
      control.evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }),
    )
    .toBe(true);
}

function quantitySaved(page: Page) {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.startsWith("/store/cart/items/") &&
      response.request().method() === "PATCH",
  );
}

function holdRequest() {
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { pending, release };
}

test.beforeEach(async ({ shopper }) => {
  // An untracked digital product, so another suite cannot consume its stock.
  const pack = (await shopper.product("demo-template-pack")).variants[0];
  if (pack === undefined) throw new Error("The seed has no variant for demo-template-pack.");
  await shopper.addToCart(pack.id, 1);
});

for (const movedToHeader of [false, true]) {
  test(`Safari-style last removal preserves focus: ${movedToHeader ? "header control" : "cart heading"}`, async ({
    page,
  }) => {
    const removal = holdRequest();
    await page.route(/\/store\/cart\/items\//, async (route) => {
      if (route.request().method() === "DELETE") await removal.pending;
      await route.continue();
    });
    await page.goto("/en/cart");
    await waitForHydration(page);
    const main = page.getByRole("main");
    const remove = main.getByRole("button", { name: `Remove ${title}`, exact: true });
    await expect(remove).toBeEnabled();
    // Chromium normally focuses the pressed button. Keep Safari's ancestor focus instead.
    await remove.evaluate((element) => {
      element.addEventListener("mousedown", (event) => event.preventDefault(), { once: true });
    });
    await main.focus();
    const requested = page.waitForRequest((request) => request.method() === "DELETE");
    await remove.click();
    await requested;
    await expect(main).toBeFocused();
    const target = movedToHeader
      ? page.locator("header a[href]:visible").first()
      : main.getByRole("heading", { name: "Cart", level: 1 });
    if (movedToHeader) await target.focus();
    removal.release();
    await expect(remove).toHaveCount(0);
    await expect(target).toBeFocused();
  });
}

test("the cart page restores the saved quantity and focuses the restored title", async ({
  page,
}) => {
  await page.goto("/en/cart");
  await waitForHydration(page);
  const main = page.getByRole("main");
  const line = main.getByRole("link", { name: title, exact: true });
  const quantity = main.getByRole("spinbutton", { name: `Quantity of ${title}` });
  const saved = quantitySaved(page);
  await main.getByRole("button", { name: `Increase quantity of ${title}` }).click();
  expect((await saved).ok()).toBe(true);
  await expect(quantity).toHaveValue("2");

  const remove = main.getByRole("button", { name: `Remove ${title}` });
  await expect(remove).toBeEnabled();
  await remove.press("Enter");
  await expect(line).toHaveCount(0);
  await expect(main.getByRole("heading", { name: "Cart", level: 1 })).toBeFocused();
  await expect(page.getByText("Item removed", { exact: true })).toBeVisible();
  const undo = page.getByRole("button", { name: undoName, exact: true });
  await expect(
    page.locator(".fk-toast-item").filter({ has: undo }).getByText(title, { exact: true }),
  ).toBeVisible();
  await tabTo(page, undo);
  await page.keyboard.press("Enter");

  await expect(undo).toHaveCount(0);
  await expect(line).toBeFocused();
  await expect(quantity).toHaveValue("2");
});

test("Undo is keyboard-reachable inside the drawer and restores focus and quantity there", async ({
  page,
}) => {
  await page.goto("/en/catalog");
  await waitForHydration(page);
  await page.getByRole("banner").getByRole("link", { name: /Cart/ }).click();
  const drawer = page.getByRole("dialog", { name: /^Cart/ });
  const line = drawer.getByRole("link", { name: title, exact: true });
  const quantity = drawer.getByRole("group", { name: `Quantity of ${title}` });
  const displayedQuantity = quantity.locator(".fk-number-new");
  const saved = quantitySaved(page);
  await quantity.getByRole("button", { name: `Increase quantity of ${title}` }).click();
  expect((await saved).ok()).toBe(true);
  await expect(displayedQuantity).toHaveText("2");

  const remove = drawer.getByRole("button", { name: `Remove ${title}` });
  await expect(remove).toBeEnabled();
  await remove.press("Enter");
  await expect(line).toHaveCount(0);
  await expect(drawer.getByText("Item removed", { exact: true })).toBeVisible();
  await expect(page.getByText("Item removed", { exact: true })).toHaveCount(1);
  const undo = drawer.getByRole("button", { name: undoName, exact: true });
  await tabTo(page, undo);
  await page.keyboard.press("Enter");

  await expect(undo).toHaveCount(0);
  await expect(line).toBeFocused();
  await expect(displayedQuantity).toHaveText("2");
});

test("an untouched toast expires at eight seconds without restoring a line", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const start = new Date("2026-12-04T12:00:00Z");
  await page.clock.install({ time: start });
  await page.clock.pauseAt(new Date(start.getTime() + 1_000));
  await page.goto("/en/cart");
  await waitForHydration(page);
  let restores = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/store/cart/items")
      restores += 1;
  });
  const main = page.getByRole("main");
  const line = main.getByRole("link", { name: title, exact: true });
  await main.getByRole("button", { name: `Remove ${title}` }).press("Enter");
  const undo = page.getByRole("button", { name: undoName, exact: true });
  await expect(undo).toBeVisible();
  // Under reduced motion the same effect that starts the timer hides its decorative bar.
  await expect(
    page.locator(".fk-toast-item").filter({ has: undo }).locator(".fk-toast-life"),
  ).toBeHidden();
  await page.clock.runFor(4_999);
  await expect(undo).toBeVisible();
  await page.clock.runFor(3_001);
  await expect(undo).toHaveCount(0);
  await expect(line).toHaveCount(0);
  expect(restores).toBe(0);
});

test("the 375px notice and checkout stay reachable with a compact footer", async ({
  page,
  shopper,
}) => {
  const ebook = await shopper.variantBySku("demo-e-book", "DEMO-E-BOOK");
  await shopper.addToCart(ebook.id, 1);
  await page.setViewportSize({ width: 375, height: 667 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const start = new Date("2026-12-04T12:00:00Z");
  await page.clock.install({ time: start });
  await page.clock.pauseAt(new Date(start.getTime() + 1_000));
  await page.goto("/en/cart");
  await waitForHydration(page);
  const main = page.getByRole("main");
  await main.getByRole("button", { name: `Remove ${title}` }).press("Enter");
  const undo = page.getByRole("button", { name: undoName, exact: true });
  await expect(undo).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.clock.runFor(32);
  const notice = page.locator(".fk-toast-item").filter({ has: undo });
  const header = page.getByRole("banner");
  const footer = page.getByRole("contentinfo");
  const bar = main.locator("[data-cart-checkout-bar]");
  const checkout = main.getByRole("link", { name: "Go to checkout", exact: true });
  await expectNoOverlap(notice, header);
  await expectNoOverlap(notice, checkout);
  await expectPointerTarget(header.getByRole("link", { name: /^Cart/ }));
  await expectPointerTarget(checkout);
  const skip = page.getByRole("link", { name: "Skip to main content" });
  await skip.focus();
  await expect(skip).toBeFocused();
  await expectNoOverlap(notice, skip);
  await expectPointerTarget(skip);

  const initial = await checkout.boundingBox();
  if (initial === null) throw new Error("Checkout must be visible before scrolling.");
  await footer.evaluate((element) => {
    window.scrollBy(0, element.getBoundingClientRect().top - window.innerHeight * 0.6);
  });
  await expect(footer).toBeInViewport();
  // The footer has pulled the checkout bar up. Scroll precisely to the collision with the header.
  await expect
    .poll(async () => (await checkout.boundingBox())?.y ?? Infinity)
    .toBeLessThan(initial.y - 80);
  const [stickyHeader, movedBar] = await Promise.all([header.boundingBox(), bar.boundingBox()]);
  if (!stickyHeader || !movedBar) throw new Error("Missing the header or checkout bar.");
  await page.evaluate(
    (distance) => window.scrollBy(0, distance),
    movedBar.y - stickyHeader.y - stickyHeader.height,
  );
  await expect
    .poll(async () => {
      await page.clock.runFor(32);
      const [toast, checkoutBar] = await Promise.all([notice.boundingBox(), bar.boundingBox()]);
      return (
        toast !== null && checkoutBar !== null && toast.y >= checkoutBar.y + checkoutBar.height
      );
    })
    .toBe(true);
  await expect(undo).toBeInViewport({ ratio: 1 });
  await expect(checkout).toBeInViewport({ ratio: 1 });
  await expectNoOverlap(undo, checkout);
  await expectPointerTarget(undo);
  await expectPointerTarget(checkout);

  // Keep the collision at document end as well. The full site footer can otherwise scroll
  // checkout out of view altogether, independently of the notice stack.
  await footer.evaluate((element) => {
    element.style.maxBlockSize = `${window.innerHeight - element.getBoundingClientRect().top}px`;
    element.style.overflow = "clip";
    window.scrollTo(0, document.documentElement.scrollHeight);
  });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Math.abs(document.documentElement.scrollHeight - window.innerHeight - window.scrollY) <=
          1,
      ),
    )
    .toBe(true);
  await page.clock.runFor(32);
  await expect(undo).toBeInViewport({ ratio: 1 });
  await expect(checkout).toBeInViewport({ ratio: 1 });
  await expectNoOverlap(undo, checkout);
  await expectPointerTarget(undo);
  await expectPointerTarget(checkout);
});

test("four quick removals keep their named actions and dismissal returns focus to the heading", async ({
  page,
  shopper,
}) => {
  const items = [
    { slug: "demo-e-book", sku: "DEMO-E-BOOK", name: "Demo E-book" },
    { slug: "demo-hammer", sku: "DEMO-HAMMER", name: "Demo Hammer" },
    { slug: "demo-screwdriver", sku: "DEMO-SCREWDRIVER", name: "Demo Screwdriver" },
  ];
  for (const { slug, sku } of items) {
    const variant = await shopper.variantBySku(slug, sku);
    await shopper.addToCart(variant.id, 1);
  }
  const start = new Date("2026-12-04T12:00:00Z");
  await page.clock.install({ time: start });
  await page.clock.pauseAt(new Date(start.getTime() + 1_000));
  await page.goto("/en/cart");
  await waitForHydration(page);
  const main = page.getByRole("main");
  for (const name of [title, ...items.map((item) => item.name)]) {
    await main.getByRole("button", { name: `Remove ${name}`, exact: true }).press("Enter");
    await expect(
      main.getByRole("button", { name: `Undo removing ${name}`, exact: true }),
    ).toBeVisible();
  }
  await expect(main.getByRole("button", { name: /^Undo removing / })).toHaveCount(4);
  const first = main.locator(".fk-toast-item").filter({
    has: page.getByRole("button", { name: undoName, exact: true }),
  });
  const dismiss = first.getByRole("button", { name: "Dismiss the message" });
  await dismiss.press("Enter");
  await expect(first).toHaveCount(0);
  await expect(main.getByRole("heading", { name: "Cart", level: 1 })).toBeFocused();
  await expect(main.getByRole("button", { name: /^Undo removing / })).toHaveCount(3);
});

for (const placement of ["page", "drawer"] as const) {
  test(`a queued removal disables the ${placement} quantity controls through DELETE`, async ({
    page,
  }) => {
    await page.goto(placement === "page" ? "/en/cart" : "/en/catalog");
    await waitForHydration(page);
    if (placement === "drawer") {
      await page.getByRole("banner").getByRole("link", { name: /^Cart/ }).click();
    }
    const surface =
      placement === "page" ? page.getByRole("main") : page.getByRole("dialog", { name: /^Cart/ });
    const increase = surface.getByRole("button", { name: `Increase quantity of ${title}` });
    const quantity =
      placement === "page"
        ? surface.getByRole("spinbutton", { name: `Quantity of ${title}` })
        : increase;
    await expect(quantity).toBeEnabled();

    const read = holdRequest();
    const deletion = holdRequest();
    await page.route(
      /\/store\/cart\?/,
      async (route) => {
        await read.pending;
        await route.continue();
      },
      { times: 1 },
    );
    await page.route(
      /\/store\/cart\/items\//,
      async (route) => {
        await deletion.pending;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      const reading = page.waitForRequest(
        (request) => new URL(request.url()).pathname === "/store/cart",
      );
      // Exercise the real reconciliation read with the same signal as another cart publisher.
      await page.evaluate((name) => {
        window.dispatchEvent(new CustomEvent(name, { detail: { itemCount: 0 } }));
      }, CART_CHANGED_EVENT);
      await reading;
      await surface.getByRole("button", { name: `Remove ${title}` }).press("Enter");
      await expect(quantity).toBeDisabled();
      await expect(increase).toBeDisabled();
      const deleting = page.waitForRequest((request) => request.method() === "DELETE");
      read.release();
      await deleting;
      await expect(quantity).toBeDisabled();
      await expect(increase).toBeDisabled();
      deletion.release();
      await expect(quantity).toHaveCount(0);
      await expect(surface.getByRole("button", { name: undoName, exact: true })).toBeVisible();
    } finally {
      read.release();
      deletion.release();
    }
  });
}

test("overlapping removals focus the heading after the last line disappears", async ({
  page,
  shopper,
}) => {
  const ebook = await shopper.variantBySku("demo-e-book", "DEMO-E-BOOK");
  await shopper.addToCart(ebook.id, 1);
  const first = holdRequest();
  const last = holdRequest();
  const ebookPath = `/store/cart/items/${ebook.id}`;
  await page.route(/\/store\/cart\/items\//, async (route) => {
    if (route.request().method() === "DELETE") {
      await (new URL(route.request().url()).pathname === ebookPath ? first : last).pending;
    }
    await route.continue();
  });
  await page.goto("/en/cart");
  await waitForHydration(page);
  const main = page.getByRole("main");
  const remove = (name: string) =>
    main.getByRole("button", { name: `Remove ${name}`, exact: true });
  const firstDelete = page.waitForRequest(
    (request) => request.method() === "DELETE" && new URL(request.url()).pathname === ebookPath,
  );
  await remove("Demo E-book").press("Enter");
  await firstDelete;
  const lastDelete = page.waitForRequest(
    (request) => request.method() === "DELETE" && new URL(request.url()).pathname !== ebookPath,
  );
  await remove(title).press("Enter");
  await lastDelete;
  first.release();
  await expect(remove("Demo E-book")).toHaveCount(0);
  await expect(remove(title)).toBeVisible();
  last.release();
  await expect(remove(title)).toHaveCount(0);
  await expect(main.getByRole("heading", { name: "Cart", level: 1 })).toBeFocused();
});

test("Undo reads a variant re-added in another tab without adding it twice", async ({
  page,
  context,
  shopper,
}) => {
  const ebook = await shopper.variantBySku("demo-e-book", "DEMO-E-BOOK");
  await shopper.addToCart(ebook.id, 1);
  const other = await context.newPage();
  await other.goto("/en/p/demo-template-pack");
  await waitForHydration(other);
  const start = new Date("2026-12-04T12:00:00Z");
  await page.clock.install({ time: start });
  await page.clock.pauseAt(new Date(start.getTime() + 1_000));
  await page.goto("/en/cart");
  await waitForHydration(page);
  const main = page.getByRole("main");
  await main.getByRole("button", { name: `Remove ${title}` }).press("Enter");
  const undo = main.getByRole("button", { name: undoName, exact: true });
  await expect(undo).toBeVisible();
  const readded = other.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/store/cart/items" &&
      response.request().method() === "POST",
  );
  await other.getByRole("button", { name: "Add to cart", exact: true }).click();
  expect((await readded).ok()).toBe(true);

  let restores = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/store/cart/items")
      restores += 1;
  });
  const fresh = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/store/cart" && response.request().method() === "GET",
  );
  await undo.press("Enter");
  expect((await fresh).ok()).toBe(true);
  await expect(main.getByRole("spinbutton", { name: `Quantity of ${title}` })).toHaveValue("1");
  await expect(undo).toHaveCount(0);
  expect(restores).toBe(0);
});
