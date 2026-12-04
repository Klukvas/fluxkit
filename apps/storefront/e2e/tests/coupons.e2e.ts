import { randomUUID } from "node:crypto";
import type { Locator, Page, Request, Route } from "@playwright/test";
import { E2E_FEATURES, E2E_ORIGIN } from "../support/env.ts";
import {
  EXTRA_PORTS,
  startExtraStack,
  startRedisRelay,
  type ExtraStack,
  type RedisRelay,
} from "../support/extra-stack.ts";
import { expect, test, uniqueEmail } from "../support/fixtures.ts";
import { inLocale, newestLink } from "../support/mailbox.ts";
import {
  fillCheckoutForm,
  fillContactDetails,
  openCheckoutSection,
  orderNumberOnPage,
  rowValue,
  uah,
  waitForHydration,
} from "../support/flows.ts";
import { returnFromProvider, stubProviderPages } from "../support/payment-pages.ts";
import { installVisualFonts } from "../support/visual/fonts.ts";

/**
 * The coupons feature's storefront slice (discounts plan 4.1 and 11, PR 4): the promo code control at the cart and the
 * checkout, against an API with `coupons` on. Run with `E2E_FEATURES=coupons` (`e2e/README.md`):
 * `E2E_FEATURES=coupons pnpm --filter @fluxkit/storefront test:e2e coupons`. Coupons are created through the admin API (the
 * owner holds `discounts.manage`), each with a code unique to the test attempt (codes are reserved for ever). Shipping methods
 * are created by the tests that need them and deactivated after each test.
 *
 * Two scenarios start a SECOND API on the same database (`support/extra-stack.ts`): one with the feature switched off (the page
 * was rendered with the control; the browser now talks to an API without it), one whose rate-limit Redis is cut at runtime.
 */
test.skip(
  !E2E_FEATURES.includes("coupons"),
  "needs the API with the coupons feature on: run with E2E_FEATURES=coupons",
);

test.use({ viewport: { width: 1280, height: 800 } });
test.describe.configure({ mode: "serial" });

test.afterEach(async ({ admin }) => {
  await admin.deactivateShippingMethods();
});

/** A product without a compare-at price (codes skip sale lines by default): 189.00. */
const SCREWDRIVER = { slug: "demo-screwdriver", price: 18900 } as const;

/** A code unique to this test attempt: codes are reserved for ever, also on a retry. */
function codeOf(stem: string, retry: number): string {
  return `${stem}-R${String(retry)}`;
}

function percentage(code: string, basisPoints: number): Record<string, unknown> {
  return { code, type: "percentage", basisPoints, scope: "order" };
}

function control(page: Page, name = "Promo code"): Locator {
  return page.getByRole("group", { name });
}

async function addScrewdriver(shopper: {
  product(slug: string): Promise<{ variants: { id: string }[] }>;
  addToCart(id: string, quantity: number): Promise<void>;
}): Promise<void> {
  const product = await shopper.product(SCREWDRIVER.slug);
  const variant = product.variants[0];
  if (variant === undefined) throw new Error("the screwdriver has no variant");
  await shopper.addToCart(variant.id, 1);
}

async function applyCode(
  group: Locator,
  code: string,
  how: "click" | "enter" = "click",
): Promise<void> {
  const field = group.getByRole("textbox");
  await field.fill(code);
  if (how === "enter") await field.press("Enter");
  else await group.getByRole("button", { name: /^(Apply|Застосувати)$/ }).click();
}

test("cart, uk then en: apply, a failed replacement keeps the code, replace, remove, a bad format; every change announced", async ({
  page,
  shopper,
  admin,
}, testInfo) => {
  const save = codeOf("SAVE10", testInfo.retry);
  const next = codeOf("NEXT20", testInfo.retry);
  await admin.createCoupon(percentage(save, 1000));
  await admin.createCoupon(percentage(next, 2000));
  await addScrewdriver(shopper);

  await page.goto("/uk/cart");
  await waitForHydration(page);
  const uk = control(page, "Промокод");
  await expect(uk).toBeVisible();
  const summary = page.getByRole("complementary", { name: "Підсумок замовлення" });

  // Typed in lower case; the server normalizes it.
  await applyCode(uk, save.toLowerCase(), "enter");
  await expect(uk.getByText(`Код ${save}`, { exact: true })).toBeVisible();
  await expect(uk.getByRole("status")).toHaveText(`Промокод ${save} застосовано.`);
  await expect(rowValue(summary, `Знижка \\(${save}\\)`)).toContainText("18,90");
  await expect(uk.getByRole("textbox")).toHaveValue("");

  // A code the shop does not offer: the generic answer, inline, the field keeps the focus and what was typed; the old code stays.
  await applyCode(uk, `NOPE-${String(testInfo.retry)}`);
  const ukField = uk.getByRole("textbox");
  await expect(uk.getByText("Цей код не можна застосувати до цього кошика.").first()).toBeVisible();
  await expect(ukField).toBeFocused();
  await expect(ukField).toHaveAttribute("aria-invalid", "true");
  await expect(ukField).toHaveValue(`NOPE-${String(testInfo.retry)}`);
  await expect(uk.getByText(`Код ${save}`, { exact: true })).toBeVisible();

  // Replace: one code per cart, swapped in one step.
  await applyCode(uk, next);
  await expect(uk.getByText(`Код ${next}`, { exact: true })).toBeVisible();
  await expect(uk.getByText(`Код ${save}`, { exact: true })).toHaveCount(0);
  await expect(rowValue(summary, `Знижка \\(${next}\\)`)).toContainText("37,80");

  // Remove: the focus moves to the field (the button left with the code).
  await uk.getByRole("button", { name: `Прибрати код ${next}` }).click();
  await expect(uk.getByRole("status")).toHaveText("Промокод прибрано.");
  await expect(uk.getByRole("textbox")).toBeFocused();
  await expect(summary.getByRole("term").filter({ hasText: /^Знижка/ })).toHaveCount(0);

  // English, same cart: a format the code pattern refuses (400, never looked up), then a code applied by the button.
  await page.goto("/en/cart");
  await waitForHydration(page);
  const en = control(page);
  await applyCode(en, "ab");
  await expect(
    en.getByText("Check the code: 3 to 32 letters, digits, hyphens or underscores.").first(),
  ).toBeVisible();
  await applyCode(en, save);
  await expect(en.getByText(`Code ${save}`, { exact: true })).toBeVisible();
  await expect(en.getByRole("status")).toHaveText(`Promo code ${save} applied.`);
  await expect(
    rowValue(page.getByRole("complementary", { name: "Order summary" }), `Discount \\(${save}\\)`),
  ).toContainText("18.90");
  await expect(page.getByText(uah(SCREWDRIVER.price - 1890)).first()).toBeVisible();
});

test("wide promo codes fit the stacked and two-column cart summaries", async ({
  page,
  shopper,
  admin,
}, testInfo) => {
  const suffix = codeOf(String(testInfo.repeatEachIndex), testInfo.retry);
  const code = "W".repeat(32 - suffix.length) + suffix;
  const shipping = `S${code.slice(1)}`;
  await admin.createCoupon(percentage(code, 1000));
  await admin.createCoupon({ code: shipping, type: "free_shipping", scope: "order" });
  await addScrewdriver(shopper);
  await installVisualFonts(page, E2E_ORIGIN);
  await page.setViewportSize({ width: 1023, height: 900 });
  await page.goto("/uk/cart");
  await waitForHydration(page);
  const group = control(page, "Промокод");
  const heading = page.getByRole("heading", { name: "Підсумок замовлення" });
  const lines = page.getByRole("list", { name: "Товари в кошику" });
  const label = page.getByText(`Знижка (${code})`, { exact: true });
  const discountRow = page.locator('[data-discount-row="merchandise"]');
  await applyCode(group, code);
  await expect(label).toBeVisible();
  await page.evaluate(async () => {
    await document.fonts.ready;
  });

  for (const width of [1023, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    const remove = group.getByRole("button", { name: `Прибрати код ${code}`, exact: true });
    const lineBox = await lines.boundingBox();
    const headingBox = await heading.boundingBox();
    const controlBox = await group.boundingBox();
    const removeBox = await remove.boundingBox();
    if (!lineBox || !headingBox || !controlBox || !removeBox) {
      throw new Error(`Missing cart geometry at ${String(width)} px`);
    }
    if (width === 1023) {
      expect(headingBox.y).toBeGreaterThanOrEqual(lineBox.y + lineBox.height);
    } else {
      expect(headingBox.x).toBeGreaterThanOrEqual(lineBox.x + lineBox.width);
      await expect(remove).toBeInViewport({ ratio: 1 });
    }
    expect(removeBox.x).toBeGreaterThanOrEqual(0);
    expect(removeBox.x + removeBox.width).toBeLessThanOrEqual(width);
    expect(removeBox.x + removeBox.width).toBeLessThanOrEqual(controlBox.x + controlBox.width);
    expect(await discountRow.evaluate((row) => row.scrollWidth - row.clientWidth)).toBe(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBe(0);
  }

  // A shipping code has no merchandise discount row. Its long code appears in the status note instead (its wording
  // depends on the delivery methods, which this test does not set up; only the wrapping matters here).
  await applyCode(group, shipping);
  const note = page.getByRole("status").filter({ hasText: new RegExp(`^Код ${shipping}\\b`) });
  await expect(note).toBeVisible();
  expect(await note.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
});

test("delivery states: pending in the cart, applied with a courier, no benefit with a carrier, not usable once the uses are spent", async ({
  page,
  shopper,
  otherShopper,
  admin,
}, testInfo) => {
  const free = codeOf("FREESHIP", testInfo.retry);
  await admin.createCoupon({ code: free, type: "free_shipping", scope: "order", totalLimit: 1 });
  const courier = `courier_c${String(testInfo.retry)}`;
  const carrier = `zcarrier_c${String(testInfo.retry)}`;
  await admin.createShippingMethod({
    code: courier,
    title: "Courier",
    kind: "address",
    pricing: { type: "flat", amount: 5000 },
  });
  await admin.createShippingMethod({
    code: carrier,
    title: "Carrier on delivery",
    kind: "address",
    pricing: { type: "carrier_on_delivery" },
  });
  await addScrewdriver(shopper);
  expect((await shopper.applyCoupon(free)).status).toBe(200);

  await page.goto("/en/cart");
  await waitForHydration(page);
  await expect(
    page.getByText(
      `Code ${free}: the delivery saving is shown when you choose a delivery method at checkout.`,
    ),
  ).toBeVisible();

  await page.goto("/en/checkout");
  await waitForHydration(page);
  await fillContactDetails(page, { email: uniqueEmail(testInfo, "freeship") });
  await openCheckoutSection(page, "Delivery");
  const summary = page.getByRole("region", { name: "Your order" });
  const delivery = page.getByRole("group", { name: "Delivery" });
  await delivery.getByRole("radio", { name: /^Courier/ }).check();
  await expect(rowValue(summary, "Delivery discount")).toContainText("50.00");
  await expect(rowValue(summary, "Total")).toHaveText(uah(SCREWDRIVER.price));

  await delivery.getByRole("radio", { name: /^Carrier on delivery/ }).check();
  await expect(summary.getByText(`Code ${free} gives no saving for this order.`)).toBeVisible();
  await expect(summary.getByRole("term").filter({ hasText: "Delivery discount" })).toHaveCount(0);

  // Someone else spends the code's only use on a courier order: for this cart the courier waiver is not usable any more.
  await addScrewdriver(otherShopper);
  expect((await otherShopper.applyCoupon(free)).status).toBe(200);
  await otherShopper.checkoutWithCode({
    email: uniqueEmail(testInfo, "freeship-other"),
    idempotencyKey: randomUUID(),
    code: free,
    methodCode: courier,
  });
  await page.reload();
  await waitForHydration(page);
  await openCheckoutSection(page, "Delivery");
  await page
    .getByRole("group", { name: "Delivery" })
    .getByRole("radio", { name: /^Courier/ })
    .check();
  await expect(
    page
      .getByRole("region", { name: "Your order" })
      .getByText(`Code ${free} cannot be used for this order now.`),
  ).toBeVisible();
  await expect(rowValue(page.getByRole("region", { name: "Your order" }), "Total")).toHaveText(
    uah(SCREWDRIVER.price + 5000),
  );
  // The shopper removes it from the checkout's own control.
  await control(page)
    .getByRole("button", { name: `Remove code ${free}` })
    .click();
  await expect(control(page).getByRole("status")).toHaveText("Promo code removed.");
  await expect(page.getByText(`Code ${free} cannot be used for this order now.`)).toHaveCount(0);
});

test("a slow quantity answer that arrives after the code's newer answer is dropped: the code stays shown", async ({
  page,
  shopper,
  admin,
}, testInfo) => {
  const save = codeOf("SLOW10", testInfo.retry);
  await admin.createCoupon(percentage(save, 1000));
  await addScrewdriver(shopper);
  await page.goto("/en/cart");
  await waitForHydration(page);

  // The quantity write reaches the API at once; only its ANSWER is held back until the code's answer was shown.
  let releaseAnswer: () => void = () => {};
  const answerHeld = new Promise<void>((done) => (releaseAnswer = done));
  let quantityDone: () => void = () => {};
  const quantityApplied = new Promise<void>((done) => (quantityDone = done));
  await page.route("**/store/cart/items/**", async (route: Route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    const answer = await route.fetch();
    quantityDone();
    await answerHeld;
    await route.fulfill({ response: answer });
  });

  await page.getByRole("button", { name: /^Increase quantity of/ }).click();
  await quantityApplied;
  const group = control(page);
  await applyCode(group, save);
  await expect(group.getByText(`Code ${save}`, { exact: true })).toBeVisible();
  // The code's answer already holds both changes (the server ran the quantity first).
  const summary = page.getByRole("complementary", { name: "Order summary" });
  await expect(rowValue(summary, `Discount \\(${save}\\)`)).toContainText("37.80");

  const stale = page.waitForResponse((response) => response.request().method() === "PATCH");
  releaseAnswer();
  await stale;
  // The older answer (quantity 2, no code) is not applied over the newer one.
  await expect(group.getByText(`Code ${save}`, { exact: true })).toBeVisible();
  await expect(rowValue(summary, `Discount \\(${save}\\)`)).toContainText("37.80");
  await page.unroute("**/store/cart/items/**");
});

test("an expired code is refused with the generic text; a code switched off after it was applied shows as not usable", async ({
  page,
  shopper,
  admin,
}, testInfo) => {
  const expired = codeOf("OLD10", testInfo.retry);
  const live = codeOf("LIVE10", testInfo.retry);
  await admin.createCoupon({
    ...percentage(expired, 1000),
    startsAt: "2026-01-01T00:00:00.000Z",
    endsAt: "2026-02-01T00:00:00.000Z",
  });
  const switched = await admin.createCoupon(percentage(live, 1000));
  await addScrewdriver(shopper);

  await page.goto("/en/cart");
  await waitForHydration(page);
  const group = control(page);
  await applyCode(group, expired);
  await expect(group.getByText("This code cannot be used for this cart.").first()).toBeVisible();
  await expect(group.getByText(/^Code /)).toHaveCount(0);

  await applyCode(group, live);
  await expect(group.getByText(`Code ${live}`, { exact: true })).toBeVisible();
  await admin.updateCoupon(switched.id, { revision: switched.revision, active: false });
  await page.reload();
  await waitForHydration(page);
  await expect(page.getByText(`Code ${live} cannot be used for this order now.`)).toBeVisible();
  // Still shown with Remove until the shopper takes it off (plan 6.3).
  await expect(control(page).getByRole("button", { name: `Remove code ${live}` })).toBeVisible();
});

test("a network failure offers Try again; after the apply limit the field says to wait (429 with Retry-After) and Apply stays disabled", async ({
  page,
  shopper,
  admin,
}, testInfo) => {
  const save = codeOf("WAIT10", testInfo.retry);
  await admin.createCoupon(percentage(save, 1000));
  await addScrewdriver(shopper);
  await page.goto("/en/cart");
  await waitForHydration(page);
  const group = control(page);
  const apply = group.getByRole("button", { name: "Apply" });

  // No answer at all: the field says so and offers the same request again.
  await page.route("**/store/cart/coupon**", (route) => route.abort("internetdisconnected"));
  await applyCode(group, save);
  await expect(
    group.getByText("Could not reach the shop. Check your connection.").first(),
  ).toBeVisible();
  const retry = group.getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();
  await page.unroute("**/store/cart/coupon**");

  // The cart owner's apply window (10 per 10 minutes) spent through the API with the page's own cookies and address.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    expect((await shopper.applyCoupon(`MISS-${String(attempt)}`)).status).toBe(409);
  }
  // The retry is the same apply, now over the cart's window.
  await retry.click();
  await expect(
    group.getByText(/^Too many attempts with promo codes\. Try again in \d+ seconds?\.$/).first(),
  ).toBeVisible();
  await expect(group.getByRole("button", { name: "Try again" })).toHaveCount(0);
  // Apply waits for the Retry-After time, also after typing (the wait's message stays).
  await expect(apply).toBeDisabled();
  await group.getByRole("textbox").fill(`${save}X`);
  await expect(apply).toBeDisabled();
  await expect(group.getByText(/^Too many attempts with promo codes\./).first()).toBeVisible();
});

test("checkout: Enter applies without sending the order; a code changed behind the shopper asks for the new total, then the discounted order is placed", async ({
  page,
  shopper,
  admin,
}, testInfo) => {
  const code = codeOf("CONSENT", testInfo.retry);
  const coupon = await admin.createCoupon(percentage(code, 1000));
  await addScrewdriver(shopper);
  const posts: Request[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/store/checkout"))
      posts.push(request);
  });

  await page.goto("/en/checkout");
  await waitForHydration(page);
  // The control sits in the summary, outside the checkout form (no nested form).
  await expect(page.locator("form [data-feature-control]")).toHaveCount(0);
  const group = control(page);
  await applyCode(group, code, "enter");
  await expect(group.getByText(`Code ${code}`, { exact: true })).toBeVisible();
  expect(posts).toHaveLength(0);
  const summary = page.getByRole("region", { name: "Your order" });
  await expect(rowValue(summary, "Total")).toHaveText(uah(SCREWDRIVER.price - 1890));

  // The shop raises the code to 15 % before the shopper submits: the order is not placed on the old total.
  await admin.updateCoupon(coupon.id, { revision: coupon.revision, basisPoints: 1500 });
  await fillCheckoutForm(page, { email: uniqueEmail(testInfo, "coupon-consent") });
  await page.getByRole("button", { name: "Place the order" }).click();
  await expect(page.getByText("Your cart has changed", { exact: true })).toBeVisible();
  await expect(page.getByText(`New total: ${uah(SCREWDRIVER.price - 2835)}`)).toBeVisible();
  await page.getByRole("button", { name: "Confirm the new total" }).click();
  await stubProviderPages(page);
  await page.getByRole("button", { name: "Place the order" }).click();

  await returnFromProvider(page);
  await expect(page).toHaveURL(/\/en\/order\/[^#?]+#t=/);
  await orderNumberOnPage(page);
  expect(posts).toHaveLength(2);
  const bodies = posts.map(
    (post) => JSON.parse(post.postData() ?? "{}") as Record<string, unknown>,
  );
  expect(bodies[0]).toMatchObject({
    discountCode: code,
    expectedDiscountTotal: { amount: -1890, currency: "UAH" },
  });
  expect(bodies[1]).toMatchObject({
    discountCode: code,
    expectedTotal: { amount: SCREWDRIVER.price - 2835, currency: "UAH" },
    expectedDiscountTotal: { amount: -2835, currency: "UAH" },
  });
  const totals = page.getByRole("region", { name: "Totals" });
  await expect(rowValue(totals, `Discount \\(${code}\\)`)).toContainText("28.35");
  await expect(rowValue(totals, "Total")).toHaveText(uah(SCREWDRIVER.price - 2835));
});

test("attached guest uses count toward the coupon total but not the account limit", async ({
  page,
  shopper,
  otherShopper,
  admin,
}, testInfo) => {
  const code = codeOf("ATTACH10", testInfo.retry);
  const coupon = await admin.createCoupon(percentage(code, 1_000));
  const email = uniqueEmail(testInfo, "attach-coupon");
  const password = "a long e2e test passphrase";
  for (const guest of [shopper, otherShopper]) {
    await addScrewdriver(guest);
    expect((await guest.applyCoupon(code)).status).toBe(200);
  }
  const first = await shopper.checkoutWithCode({ email, code, idempotencyKey: randomUUID() });
  await shopper.register(email, password);
  await page.goto(inLocale(await newestLink(email, "verify-email"), "en"));
  await waitForHydration(page);
  const [second] = await Promise.all([
    otherShopper.checkoutWithCode({ email, code, idempotencyKey: randomUUID() }),
    page.getByRole("button", { name: "Confirm my email address" }).click(),
  ]);
  await expect(page.getByRole("heading", { name: "Email address confirmed" })).toBeVisible();
  await page.goto("/en/account/orders");
  await expect(async () => {
    await page.reload();
    for (const order of [first, second]) {
      await expect(
        page.getByRole("link", { name: `Order ${order.number}`, exact: true }),
      ).toBeVisible({ timeout: 1_000 });
    }
  }).toPass({ timeout: 10_000 });
  await admin.updateCoupon(coupon.id, {
    revision: coupon.revision,
    perCustomerLimit: 1,
    totalLimit: 3,
  });
  await addScrewdriver(shopper);
  expect((await shopper.applyCoupon(code)).status).toBe(200);
  const own = await shopper.checkoutWithCode({ code, idempotencyKey: randomUUID() });
  expect(own.accessToken).toBeUndefined();

  await otherShopper.register(uniqueEmail(testInfo, "fourth-coupon-use"), password);
  await addScrewdriver(otherShopper);
  expect((await otherShopper.applyCoupon(code)).status).toBe(409);
});

test("feature switched off: the order still shows its discount; a control rendered before the switch gets a 404 and goes away", async ({
  page,
  shopper,
  admin,
}, testInfo) => {
  const code = codeOf("OFF10", testInfo.retry);
  await admin.createCoupon(percentage(code, 1000));
  await addScrewdriver(shopper);
  expect((await shopper.applyCoupon(code)).status).toBe(200);
  const order = await shopper.checkoutWithCode({
    email: uniqueEmail(testInfo, "coupon-off"),
    idempotencyKey: randomUUID(),
    code,
  });

  let off: ExtraStack | null = null;
  try {
    off = await startExtraStack({
      apiPort: EXTRA_PORTS.offApi,
      proxyPort: EXTRA_PORTS.offProxy,
      overrides: { FEATURES_ENABLED: "" },
    });
    const config = (await (await page.request.get(`${off.origin}/store/config`)).json()) as {
      features: string[];
    };
    expect(config.features).not.toContain("coupons");

    await page.goto(`${off.origin}/en/order/${order.number}#t=${String(order.accessToken)}`);
    const totals = page.getByRole("region", { name: "Totals" });
    await expect(rowValue(totals, `Discount \\(${code}\\)`)).toContainText("18.90");
    await expect(rowValue(totals, "Total")).toHaveText(uah(SCREWDRIVER.price - 1890));

    // The storefront's server still lists the feature (it reads the main API), so the control renders; the browser's API has
    // it off: the apply answers 404, the host reads the config again and takes the control away.
    await addScrewdriver(shopper);
    await page.goto(`${off.origin}/en/cart`);
    await waitForHydration(page);
    const group = control(page);
    await expect(group).toBeVisible();
    await applyCode(group, code);
    await expect(control(page)).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: "Order summary" })).toBeVisible();
  } finally {
    await off?.stop();
  }
});

test("a code is removed while the rate-limit Redis is down (the per-process windows take over)", async ({
  page,
  shopper,
  admin,
}, testInfo) => {
  const redisUrl = process.env["REDIS_URL"];
  if (redisUrl === undefined)
    throw new Error("REDIS_URL must be set (apiEnvironment checks it too)");
  const code = codeOf("OUTAGE", testInfo.retry);
  await admin.createCoupon(percentage(code, 1000));
  await addScrewdriver(shopper);

  let relay: RedisRelay | null = null;
  let outage: ExtraStack | null = null;
  try {
    relay = await startRedisRelay(redisUrl, EXTRA_PORTS.outageRedis);
    outage = await startExtraStack({
      apiPort: EXTRA_PORTS.outageApi,
      proxyPort: EXTRA_PORTS.outageProxy,
      overrides: { RATE_LIMIT_STORE: "redis", REDIS_URL: relay.url },
    });
    await page.goto(`${outage.origin}/en/cart`);
    await waitForHydration(page);
    const group = control(page);
    await applyCode(group, code);
    await expect(group.getByText(`Code ${code}`, { exact: true })).toBeVisible();

    await relay.cut();
    await group.getByRole("button", { name: `Remove code ${code}` }).click();
    await expect(group.getByRole("status")).toHaveText("Promo code removed.");
    await expect(group.getByText(`Code ${code}`, { exact: true })).toHaveCount(0);
  } finally {
    await outage?.stop();
    await relay?.cut();
  }
});
