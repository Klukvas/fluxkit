import type { Page, Request } from "@playwright/test";
import type { AdminApi, StoreApi } from "../support/api.ts";
import { EXTRA_PORTS, startExtraStack, type ExtraStack } from "../support/extra-stack.ts";
import { expect, test, uniqueEmail } from "../support/fixtures.ts";
import {
  fillCheckoutForm,
  openCheckoutSection,
  orderNumberOnPage,
  tabTo,
  tokenOf,
  uah,
  waitForHydration,
} from "../support/flows.ts";
import { stubProviderPages } from "../support/payment-pages.ts";

async function observeOnlinePayment(page: Page) {
  const providerVisits = await stubProviderPages(page);
  const creates: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/store/orders/payments"
    ) {
      creates.push(request.url());
    }
  });
  return { creates, providerVisits };
}

/*
 * Cash on delivery in the storefront (ADR 0063, PR3a step 7b) against the real stack. The suite's own API keeps the template's
 * default (`PAYMENT_COD_ENABLED` unset, so every other file sees no COD); each test here starts a SECOND API with COD on and
 * its own proxy on the same database (`support/extra-stack.ts`) and the browser uses that origin. The carrier is the test-only
 * `fake` shipping provider, which collects COD in UAH; nothing leaves the machine. Each test creates its own COD method (code
 * with the retry number) and the hook deactivates every method afterwards, as the shipping scenarios do.
 */

/** `PAYMENT_COD_MAX_AMOUNT` of the COD API: one hoodie with delivery is below it, two are above. */
const COD_MAX_AMOUNT = 200_000;
const DELIVERY_PRICE = 5000;
const HOODIE = { slug: "demo-hoodie", sku: "DEMO-HOODIE-BLACK-M" } as const;
/** Out of stock, sold on backorder (`seeds/src/test-fixture/products.ts`). */
const BACKORDER_SHIRT = { slug: "demo-linen-shirt", sku: "DEMO-LINEN-SHIRT-BLUE-M" } as const;

const FAKE_LABEL = "Test payment provider (test only)";
const COD_LABEL = "Pay on delivery";
const COD_FEE_NOTE = "The money-transfer fee is paid separately at the carrier's rates";

test.afterEach(async ({ admin }) => {
  await admin.deactivateShippingMethods();
});

async function withCodStack(work: (stack: ExtraStack) => Promise<void>): Promise<void> {
  const stack = await startExtraStack({
    apiPort: EXTRA_PORTS.codApi,
    proxyPort: EXTRA_PORTS.codProxy,
    overrides: { PAYMENT_COD_ENABLED: "true", PAYMENT_COD_MAX_AMOUNT: String(COD_MAX_AMOUNT) },
  });
  try {
    await work(stack);
  } finally {
    await stack.stop();
  }
}

/** An active courier of the fake carrier that offers cash on delivery. */
async function createCodCourier(
  admin: AdminApi,
  code: string,
  codMode: "carrier" | "manual" = "carrier",
): Promise<void> {
  await admin.createShippingMethod({
    code,
    title: "Courier, pay on delivery",
    kind: "address",
    providerCode: "fake",
    pricing: { type: "flat", amount: DELIVERY_PRICE },
    codEnabled: true,
    codMode,
  });
}

async function addVariant(
  shopper: StoreApi,
  item: { slug: string; sku: string },
  quantity: number,
): Promise<number> {
  const variant = await shopper.variantBySku(item.slug, item.sku);
  await shopper.addToCart(variant.id, quantity);
  return variant.price.amount * quantity;
}

const paymentRegion = (page: Page, name = "Payment") =>
  page.getByRole("region", { name: new RegExp(`^(?:\\d+\\. )?${name}$`) });

test("a COD order: Pay on delivery with its fee note chosen by keyboard, placed, then the order page has no Pay button and follows the dispatch", async ({
  page,
  shopper,
  admin,
}, testInfo) => {
  test.setTimeout(120_000);
  const methodCode = `cod_courier_${String(testInfo.retry)}`;
  await createCodCourier(admin, methodCode);
  const expectedTotal = (await addVariant(shopper, HOODIE, 1)) + DELIVERY_PRICE;
  expect(expectedTotal).toBeLessThanOrEqual(COD_MAX_AMOUNT);

  // The suite's own API keeps COD off: the same cart and COD method are offered the online method only, with no COD reason.
  const discovery = await page.request.post("/store/checkout/payment-methods", {
    headers: { "X-Fluxkit-CSRF": "1" },
    data: {
      shipping: { methodCode },
      shippingAddress: { countryCode: "UA", city: "Kyiv", line1: "1 Example Street" },
    },
  });
  expect(discovery.status()).toBe(200);
  const offered = (await discovery.json()) as {
    methods: { code: string }[];
    reasons: { code: string | null }[];
  };
  expect(offered.methods.map((method) => method.code)).toEqual(["fake"]);
  expect(offered.reasons.filter((reason) => reason.code === "cod")).toEqual([]);

  await withCodStack(async (stack) => {
    await page.goto(`${stack.origin}/en/checkout`);
    await waitForHydration(page);

    const email = uniqueEmail(testInfo, "cod");
    await fillCheckoutForm(page, { email });
    await openCheckoutSection(page, "Delivery");
    await expect(page.getByRole("radio", { name: /Courier, pay on delivery/ })).toBeChecked();
    await openCheckoutSection(page, "Payment");

    // Both methods as native radios; COD carries the carrier's fee note as its description; nothing chosen yet.
    const choices = paymentRegion(page).getByRole("group", { name: "Choose a payment method" });
    const online = choices.getByRole("radio", { name: FAKE_LABEL, exact: true });
    const cod = choices.getByRole("radio", { name: COD_LABEL, exact: true });
    await expect(cod).toHaveAccessibleDescription(COD_FEE_NOTE);
    await expect(online).not.toBeChecked();
    await expect(cod).not.toBeChecked();
    const place = page.getByRole("button", { name: "Place the order", exact: true });
    await expect(place).toBeDisabled();

    // Keyboard only: Tab to the first radio, Space chooses it, the arrow key moves the choice to COD.
    await tabTo(page, online);
    await page.keyboard.press("Space");
    await expect(online).toBeChecked();
    await page.keyboard.press("ArrowDown");
    await expect(cod).toBeFocused();
    await expect(cod).toBeChecked();
    await expect(
      paymentRegion(page).getByText(
        "After you order, the shop prepares it for dispatch. You pay the order total when you receive the parcel.",
      ),
    ).toBeVisible();
    await expect(place).toBeEnabled();

    const posts: Request[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/store/checkout")) {
        posts.push(request);
      }
    });
    const onlineTraffic = await observeOnlinePayment(page);
    await place.click();
    await expect(page).toHaveURL(/\/en\/order\/[^#?]+#t=/);
    const number = await orderNumberOnPage(page);
    expect(posts).toHaveLength(1);
    const sent = (posts[0] as Request).postDataJSON() as Record<string, unknown>;
    expect(sent["paymentMethod"]).toBe("cod");
    expect(sent["expectedTotal"]).toEqual({ amount: expectedTotal, currency: "UAH" });

    // The order page: the COD block with the total and the fee note, the COD status, no online payment at all.
    const main = page.getByRole("main");
    await expect(
      main.getByText("Being prepared for dispatch, pay on delivery").first(),
    ).toBeVisible();
    await expect(
      main.getByText(
        `We are preparing your order for dispatch. You pay ${uah(expectedTotal)} on delivery, when you receive the parcel.`,
      ),
    ).toBeVisible();
    await expect(main.getByText(COD_FEE_NOTE)).toBeVisible();
    await expect(
      main.getByRole("button", { name: /^(Pay now|Pay again|Continue payment)$/ }),
    ).toHaveCount(0);
    await expect(main.getByText(/If the order is not paid by/)).toHaveCount(0);
    expect(onlineTraffic).toEqual({ creates: [], providerVisits: [] });

    const stored = await admin.orderByNumber(number);
    expect(stored.paymentMethod).toBe("cod");
    expect(stored.status).toBe("awaiting_payment");
    expect(stored.total.amount).toBe(expectedTotal);

    // The shop prepares the COD label (the fake carrier echoes the amount) and dispatches: the page says pay the carrier.
    await admin.createShipment(stored.id);
    await admin.markFulfilled(stored.id);
    await page.reload();
    await expect(main.getByText("On its way, pay on delivery").first()).toBeVisible();
    await expect(
      main.getByText(
        `Your order is on its way. Pay ${uah(expectedTotal)} to the carrier when you receive the parcel.`,
      ),
    ).toBeVisible();
    await expect(
      main.getByRole("button", { name: /^(Pay now|Pay again|Continue payment)$/ }),
    ).toHaveCount(0);

    // The same order in Ukrainian.
    await page.goto(`${stack.origin}/uk/order/${number}#t=${tokenOf(page.url())}`);
    await expect(main.getByText("У дорозі, оплата при отриманні").first()).toBeVisible();
    await expect(
      main.getByText(/Сплатіть .+ перевізнику, коли отримуватимете посилку\./),
    ).toBeVisible();
  });
});

/** The uk checkout form (labels of `src/messages/uk/checkout.json`). */
async function fillUkCheckoutForm(page: Page, email: string): Promise<void> {
  await openCheckoutSection(page, "Контактні дані");
  await page.getByLabel("Електронна пошта", { exact: true }).fill(email);
  await page.getByLabel("Телефон", { exact: true }).fill("+380501234567");
  await page.getByLabel("Ім’я", { exact: true }).fill("Олена");
  await page.getByLabel("Прізвище", { exact: true }).fill("Шевченко");
  await page
    .getByRole("region", { name: /^(?:\d+\. )?Контактні дані$/ })
    .getByRole("button", { name: /^Перейти до / })
    .click();
  await openCheckoutSection(page, "Доставка");
  await page.getByLabel("Місто", { exact: true }).fill("Київ");
  await page.getByLabel("Вулиця і номер будинку", { exact: true }).fill("вул. Прикладна, 1");
  await page
    .getByRole("region", { name: /^(?:\d+\. )?Доставка$/ })
    .getByRole("button", { name: /^Перейти до / })
    .click();
}

test("uk: Оплата при отриманні is offered with its fee note; a backordered line takes it away with the reason", async ({
  page,
  shopper,
  admin,
}, testInfo) => {
  test.setTimeout(120_000);
  await createCodCourier(admin, `cod_uk_${String(testInfo.retry)}`);
  await addVariant(shopper, HOODIE, 1);

  await withCodStack(async (stack) => {
    await page.goto(`${stack.origin}/uk/checkout`);
    await waitForHydration(page);
    await fillUkCheckoutForm(page, uniqueEmail(testInfo, "cod-uk"));
    const payment = paymentRegion(page, "Оплата");
    const cod = payment.getByRole("radio", { name: "Оплата при отриманні", exact: true });
    await expect(cod).toBeVisible();
    await expect(cod).toHaveAccessibleDescription(
      "Комісія за переказ сплачується окремо за тарифами перевізника",
    );

    // A line on backorder: COD is not offered, and the shopper is told why.
    await addVariant(shopper, BACKORDER_SHIRT, 1);
    await page.reload();
    await waitForHydration(page);
    await fillUkCheckoutForm(page, uniqueEmail(testInfo, "cod-uk-backorder"));
    await expect(
      payment.getByText("Оплата при отриманні недоступна: деяких товарів зараз немає в наявності."),
    ).toBeVisible();
    await expect(payment.getByRole("radio", { name: "Оплата при отриманні" })).toHaveCount(0);
    await expect(payment.getByText("Оплата при отриманні", { exact: true })).toHaveCount(0);
  });
});

test("an order above the COD cap: no Pay on delivery choice, the amount hint, the online method still offered", async ({
  page,
  shopper,
  admin,
}, testInfo) => {
  test.setTimeout(120_000);
  await createCodCourier(admin, `cod_cap_${String(testInfo.retry)}`);
  const expectedTotal = (await addVariant(shopper, HOODIE, 2)) + DELIVERY_PRICE;
  expect(expectedTotal).toBeGreaterThan(COD_MAX_AMOUNT);

  await withCodStack(async (stack) => {
    await page.goto(`${stack.origin}/en/checkout`);
    await waitForHydration(page);
    await fillCheckoutForm(page, { email: uniqueEmail(testInfo, "cod-cap") });
    const payment = paymentRegion(page);
    await expect(
      payment.getByText("Pay on delivery is not available for an order of this amount."),
    ).toBeVisible();
    await expect(payment.getByText(FAKE_LABEL, { exact: true })).toBeVisible();
    await expect(payment.getByRole("radio", { name: COD_LABEL })).toHaveCount(0);
    await expect(payment.getByText(COD_LABEL, { exact: true })).toHaveCount(0);
  });
});

test("manual COD: place the order and see the usual pay-on-delivery wording", async ({
  page,
  shopper,
  admin,
}, testInfo) => {
  test.setTimeout(120_000);
  await createCodCourier(admin, `cod_manual_${String(testInfo.retry)}`, "manual");
  const expectedTotal = (await addVariant(shopper, HOODIE, 1)) + DELIVERY_PRICE;

  await withCodStack(async (stack) => {
    await page.goto(`${stack.origin}/en/checkout`);
    await waitForHydration(page);
    await fillCheckoutForm(page, { email: uniqueEmail(testInfo, "cod-manual") });
    await openCheckoutSection(page, "Delivery");
    await expect(page.getByRole("radio", { name: /Courier, pay on delivery/ })).toBeChecked();
    await openCheckoutSection(page, "Payment");

    const cod = paymentRegion(page).getByRole("radio", { name: COD_LABEL, exact: true });
    await expect(cod).toHaveAccessibleDescription(COD_FEE_NOTE);
    await cod.check();
    const onlineTraffic = await observeOnlinePayment(page);
    await page.getByRole("button", { name: "Place the order", exact: true }).click();
    await expect(page).toHaveURL(/\/en\/order\/[^#?]+#t=/);

    const main = page.getByRole("main");
    await expect(
      main.getByText("Being prepared for dispatch, pay on delivery").first(),
    ).toBeVisible();
    await expect(
      main.getByText(
        `We are preparing your order for dispatch. You pay ${uah(expectedTotal)} on delivery, when you receive the parcel.`,
      ),
    ).toBeVisible();
    await expect(main.getByText(COD_FEE_NOTE)).toBeVisible();
    expect(onlineTraffic).toEqual({ creates: [], providerVisits: [] });
    await expect(await admin.orderByNumber(await orderNumberOnPage(page))).toMatchObject({
      paymentMethod: "cod",
      codCollection: "manual",
      status: "awaiting_payment",
      total: { amount: expectedTotal, currency: "UAH" },
    });
  });
});
