import type { Order } from "@fluxkit/api-client";
import type { Page } from "@playwright/test";
import { addProductToCart, openAvailableProduct } from "./catalog.ts";
import { checkoutExpectation, assertPlacedChoice } from "./checkout-assertions.ts";
import { test, expect, type SmokeFixture } from "./fixtures.ts";
import { completeCheckout } from "./journeys.ts";
import { message } from "./messages.ts";
import { activate } from "./mobile.ts";
import type { RecordedOrder } from "./ledger.ts";
import type { PaymentHarness } from "./payment.ts";

export async function lookupPaymentOrder(
  smoke: SmokeFixture,
  order: RecordedOrder,
): Promise<Order> {
  if (order.access !== "guest") throw new Error("Payment scenario requires guest access.");
  return smoke.api.json<Order>("/store/orders/lookup", {
    method: "POST",
    data: { number: order.number, accessToken: order.accessToken },
  });
}

export async function placePaymentOrder(page: Page, smoke: SmokeFixture): Promise<RecordedOrder> {
  const identity = smoke.guestIdentity("payment");
  const selected = await openAvailableProduct(page, smoke.api, { locale: "en" });
  await addProductToCart(page, selected, "en");
  await completeCheckout(page, smoke, identity, "en", undefined, "monobank");
  const expected = await checkoutExpectation(page, smoke, "en");
  const order = await smoke.captureCheckout(
    () =>
      activate(
        page.getByRole("button", {
          name: message("en", "checkout.submit"),
          exact: true,
        }),
      ),
    { requiredPaymentMethod: "monobank" },
  );
  await assertPlacedChoice(smoke, order, expected);
  const intent = smoke.ledger.checkouts.find((entry) => entry.id === order.id);
  expect(intent?.data["paymentMethod"]).toBe("monobank");
  return order;
}

export async function awaitCreated(payment: PaymentHarness): Promise<void> {
  await expect
    .poll(
      () => {
        try {
          return payment.record.state;
        } catch {
          return "not_created";
        }
      },
      { message: "One Monobank attempt is captured", timeout: 30_000 },
    )
    .toBe("waiting");
}

export async function verifyUnsignedWebhook(
  smoke: SmokeFixture,
  payment: PaymentHarness,
  order: RecordedOrder,
): Promise<void> {
  await test.step("One unsigned own-reference notification returns empty 401 and leaves state unchanged", async () => {
    const before = await payment.status(order);
    const orderBefore = await lookupPaymentOrder(smoke, order);
    await payment.unsignedWebhook();
    const after = await payment.status(order);
    const orderAfter = await lookupPaymentOrder(smoke, order);
    expect(after).toEqual(before);
    expect(orderAfter.status).toBe(orderBefore.status);
    expect(orderAfter.total).toEqual(orderBefore.total);
    expect(orderAfter.payment.latest?.paymentId).toBe(orderBefore.payment.latest?.paymentId);
    expect(orderAfter.payment.latest?.status).toBe(orderBefore.payment.latest?.status);
  });
}
