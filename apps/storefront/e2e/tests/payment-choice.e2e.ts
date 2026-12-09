import { randomUUID } from "node:crypto";
import type { Page, Route } from "@playwright/test";
import type { StoreApi } from "../support/api.ts";
import { expect, test, uniqueEmail } from "../support/fixtures.ts";
import {
  fillCheckoutForm,
  orderNumberOnPage,
  rowValue,
  tabTo,
  waitForHydration,
} from "../support/flows.ts";
import { returnFromProvider, stubProviderPages } from "../support/payment-pages.ts";

const FAKE_LABEL = "Test payment provider (test only)";
const DISCOVERY = "**/store/checkout/payment-methods";
const payment = (page: Page) => page.getByRole("region", { name: /^(?:\d+\. )?Payment$/ });
const place = (page: Page) => page.getByRole("button", { name: "Place the order", exact: true });

async function addDigitalItem(shopper: StoreApi): Promise<void> {
  const variant = (await shopper.product("demo-e-book")).variants[0];
  if (variant === undefined) throw new Error("The seed has no demo-e-book variant.");
  await shopper.addToCart(variant.id, 1);
}

async function openCheckout(page: Page): Promise<void> {
  await page.goto("/en/checkout");
  await expect(page.getByRole("heading", { name: "Checkout", exact: true })).toBeVisible();
  await waitForHydration(page);
}

function refuse(route: Route, status: number, rule: string): Promise<void> {
  return route.fulfill({
    status,
    contentType: "application/problem+json",
    body: JSON.stringify({
      type: "about:blank",
      title: "Problem",
      status,
      code: "rule_violation",
      rule,
      detail: "Internal payment-choice refusal must not be displayed",
    }),
  });
}

test.describe("payment choice browser states (BROWSER-LEVEL STUBS of local API routes)", () => {
  test("multiple methods use native keyboard radios and require an explicit choice", async ({
    page,
    shopper,
  }, testInfo) => {
    await addDigitalItem(shopper);
    // The extra method exists only in this browser answer. The API still loads only fake, and no invoice is created.
    await page.route(DISCOVERY, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          methods: [
            { code: "fake", kind: "online", labelKey: "payment.method.fake" },
            { code: "monobank", kind: "online", labelKey: "payment.method.monobank" },
          ],
          manualFallback: false,
          reasons: [],
        }),
      }),
    );
    await openCheckout(page);
    await fillCheckoutForm(page, { email: uniqueEmail(testInfo, "keyboard-choice") });
    const choices = payment(page).getByRole("group", {
      name: "Choose a payment method",
      exact: true,
    });
    const fake = choices.getByRole("radio", { name: FAKE_LABEL, exact: true });
    const other = choices.getByRole("radio", { name: "Card via monobank", exact: true });
    await expect(fake).not.toBeChecked();
    await expect(other).not.toBeChecked();
    await expect(place(page)).toBeDisabled();
    await tabTo(page, fake);
    await page.keyboard.press("Space");
    await expect(fake).toBeChecked();
    await page.keyboard.press("ArrowDown");
    await expect(other).toBeFocused();
    await expect(other).toBeChecked();
    await expect(fake).not.toBeChecked();
    await page.keyboard.press("ArrowUp");
    await expect(fake).toBeFocused();
    await expect(fake).toBeChecked();
    await expect(place(page)).toBeEnabled();
  });

  test("discovery shows loading, then a retryable error without claiming manual fallback", async ({
    page,
    shopper,
  }, testInfo) => {
    await addDigitalItem(shopper);
    let finishLoading: () => void = () => undefined;
    const loading = new Promise<void>((resolve) => {
      finishLoading = resolve;
    });
    let requests = 0;
    await page.route(DISCOVERY, async (route) => {
      requests += 1;
      if (requests > 1) {
        await route.fallback();
        return;
      }
      await loading;
      await refuse(route, 503, "provider_unavailable");
    });
    await openCheckout(page);
    await fillCheckoutForm(page, { email: uniqueEmail(testInfo, "discovery") });
    await expect(payment(page).getByRole("status")).toContainText("Loading payment methods");
    await expect(payment(page)).toHaveAttribute("aria-busy", "true");
    await expect(place(page)).toBeDisabled();
    await tabTo(page, place(page));
    await expect(place(page)).toBeFocused();
    await page.keyboard.press("Space");
    await expect(place(page)).toBeFocused();
    await expect(place(page)).toHaveAccessibleDescription("Choose a payment method");
    await expect(page).toHaveURL(/\/en\/checkout$/);
    finishLoading();
    await expect(payment(page).getByRole("alert")).toContainText(
      "Payment methods could not be loaded. Try again.",
    );
    await expect(
      payment(page).getByText(/the shop will contact you to arrange payment/),
    ).toHaveCount(0);
    await expect(place(page)).toBeDisabled();
    await payment(page).getByRole("button", { name: "Retry payment methods", exact: true }).click();
    await expect(payment(page).getByText(FAKE_LABEL, { exact: true })).toBeVisible();
    await expect(payment(page)).toHaveAttribute("aria-busy", "false");
    expect(requests).toBe(2);
  });

  test("a rejected checkout choice retains contact, focuses the error and requires fresh selection", async ({
    page,
    shopper,
  }, testInfo) => {
    await addDigitalItem(shopper);
    let placements = 0;
    await page.route("**/store/checkout", async (route) => {
      placements += 1;
      expect(route.request().postDataJSON()).toMatchObject({ paymentMethod: "fake" });
      if (placements === 1) await refuse(route, 409, "payment_method_unavailable");
      else await route.fallback();
    });
    await openCheckout(page);
    const email = uniqueEmail(testInfo, "payment-reselection");
    await fillCheckoutForm(page, { email, firstName: "Iryna", lastName: "Koval" });
    const phone = await page.getByLabel("Phone", { exact: true }).inputValue();
    await expect(payment(page).getByText(FAKE_LABEL, { exact: true })).toBeVisible();
    await place(page).click();
    const message = page.locator("#checkout-payment-error");
    await expect(message).toContainText(
      "This payment method is no longer available. Choose a payment method again.",
    );
    await expect(message).toBeFocused();
    await expect(page.getByLabel("Email", { exact: true })).toHaveValue(email);
    await expect(page.getByLabel("Phone", { exact: true })).toHaveValue(phone);
    await expect(page.getByLabel("First name", { exact: true })).toHaveValue("Iryna");
    await expect(page.getByLabel("Last name", { exact: true })).toHaveValue("Koval");
    const reselect = payment(page).getByRole("button", {
      name: "Use this payment method",
      exact: true,
    });
    await expect(reselect).toBeEnabled();
    await expect(place(page)).toBeDisabled();
    expect(placements).toBe(1);
    await reselect.click();
    await expect(place(page)).toBeEnabled();
    await stubProviderPages(page);
    await place(page).click();
    await returnFromProvider(page);
    await expect(page).toHaveURL(/\/en\/order\/[^#?]+#t=/);
    await orderNumberOnPage(page);
    expect(placements).toBe(2);
  });

  for (const [rule, text, attemptStatus] of [
    [
      "payment_in_progress",
      "A payment is already in progress. Continue or check that payment before changing method.",
      "waiting",
    ],
    [
      "payment_in_progress",
      "A payment is already in progress. Continue or check that payment before changing method.",
      "processing",
    ],
    [
      "payment_method_stale",
      "The payment method changed in another session. Check the order and choose again.",
      null,
    ],
  ] as const) {
    test(`a refused method change (${rule}, ${attemptStatus ?? "stale intent"}) explains the conflict and rereads the order`, async ({
      page,
      shopper,
    }, testInfo) => {
      await addDigitalItem(shopper);
      const order = await shopper.checkout({
        email: uniqueEmail(testInfo, rule),
        idempotencyKey: randomUUID(),
        shipping: false,
        paymentMethod: "fake",
      });
      if (order.accessToken === undefined) throw new Error("A guest order has an access token.");
      await page.route(/\/store\/orders\/payment-method(?:\?|$)/, (route) => {
        expect(route.request().postDataJSON()).toEqual({
          number: order.number,
          accessToken: order.accessToken,
          paymentMethod: "fake",
          expectedPaymentMethod: "fake",
        });
        return refuse(route, 409, rule);
      });
      await page.goto(`/en/order/${order.number}#t=${order.accessToken}`);
      await orderNumberOnPage(page);
      await waitForHydration(page);
      await expect(rowValue(page.getByRole("main"), "Payment method")).toHaveText(FAKE_LABEL);
      await page.getByRole("button", { name: "Change payment method", exact: true }).click();
      const paymentId = randomUUID();
      // Browser-only evidence: no invoice is created and the safe provider URL is never followed.
      await page.route(/\/store\/orders\/lookup(?:\?|$)/, async (route) => {
        const response = await route.fetch();
        const fresh = (await response.json()) as Record<string, unknown>;
        await route.fulfill({
          response,
          json:
            attemptStatus === null
              ? { ...fresh, paymentMethod: "monobank" }
              : {
                  ...fresh,
                  payment: {
                    canPay: false,
                    providers: ["fake"],
                    latest: {
                      paymentId,
                      status: attemptStatus,
                      failureCategory: null,
                      expiresAt: fresh.expiresAt,
                      redirectUrl:
                        attemptStatus === "waiting"
                          ? `https://pay.fake.invalid/pay/${paymentId}`
                          : null,
                    },
                  },
                },
        });
      });
      const reread = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === "/store/orders/lookup",
      );
      await page.getByRole("button", { name: "Use this payment method", exact: true }).click();
      expect((await reread).status()).toBe(200);
      await expect(page.getByRole("status").filter({ hasText: text })).toBeVisible();
      const message = page
        .locator('div[tabindex="-1"]')
        .filter({ has: page.getByText(text, { exact: true }) });
      await expect(message).toBeFocused();
      const freshLabel = rule === "payment_method_stale" ? "Card via monobank" : FAKE_LABEL;
      await expect(rowValue(page.getByRole("main"), "Payment method")).toHaveText(freshLabel);
      if (attemptStatus !== null) {
        await expect(
          page.getByRole("button", { name: "Change payment method", exact: true }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Use this payment method", exact: true }),
        ).toHaveCount(0);
        const action = attemptStatus === "waiting" ? "Continue payment" : "Check payment status";
        await expect(
          payment(page).getByRole("button", { name: action, exact: true }),
        ).toBeEnabled();
        await expect(payment(page).getByRole("button", { name: /Pay (now|again)/ })).toHaveCount(0);
      }

      await expect(
        page.getByText("Internal payment-choice refusal must not be displayed", { exact: true }),
      ).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/en/order/${order.number}#t=`));
    });
  }
});
