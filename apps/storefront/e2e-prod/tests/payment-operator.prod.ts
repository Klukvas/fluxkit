import { errors, type Page, type TestInfo } from "@playwright/test";
import { test, expect } from "../support/fixtures.ts";
import { readOwnPaidOrder } from "../support/admin.ts";
import { object } from "../support/ledger.ts";
import { activate } from "../support/mobile.ts";
import { message } from "../support/messages.ts";
import { PAYMENT_OPERATOR_INSTRUCTION } from "../support/payment.ts";
import { awaitCreated, lookupPaymentOrder, placePaymentOrder } from "../support/payment-journey.ts";

const PROVIDER_NO_RETURN =
  "Provider page offered no return to the shop; the suite opened the return page itself.";

/**
 * The provider should send the shopper back to the return URL the shop gave it. Seen live: the Monobank
 * TEST page shows its result with no button and no redirect, so after a bounded wait the suite opens that
 * same URL itself (the payment guard accepts exactly this navigation) and annotates the gap.
 */
async function returnToShop(page: Page, paymentId: string, testInfo: TestInfo): Promise<void> {
  const returnPath = `/en/payment/return?payment=${paymentId}`;
  const returned = new RegExp(`${returnPath.replace("?", "\\?")}$`);
  try {
    await page.waitForURL(returned, { timeout: 60_000 });
    return;
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
  }
  testInfo.annotations.push({ type: "coverage-precondition", description: PROVIDER_NO_RETURN });
  await page.goto(returnPath);
  await expect(page).toHaveURL(returned);
}

// Human-only provider interaction. The suite never locates, reads or fills provider fields.
test(
  "human completes one TEST Monobank payment and sees the paid return and order",
  { tag: "@operator" },
  async ({ page, smoke, browser }, testInfo) => {
    test.setTimeout(14 * 60_000);
    const payment = smoke.enablePayment("human");
    const order = await placePaymentOrder(page, smoke);
    await awaitCreated(payment);
    process.stdout.write(`${PAYMENT_OPERATOR_INSTRUCTION}\n`);
    const deadline = Date.now() + 10 * 60_000;
    let paid = false;
    while (Date.now() < deadline) {
      const state = await payment.status(order);
      if (state["status"] === "paid") {
        paid = true;
        break;
      }
      if (["failed", "expired"].includes(String(state["status"])))
        throw new Error(
          "TEST payment ended without payment; retain the private ledger for review.",
        );
      // Bounded polling observes the same attempt, never starts another one.
      await new Promise<void>((resolve) => setTimeout(resolve, 15_000));
    }
    if (!paid) {
      smoke.ledger.updatePayment({ residual: "operator_review_required" });
      throw new Error(
        "TEST payment outcome remains unresolved; no cancellation or retry attempted.",
      );
    }
    const paymentId = payment.record.paymentId;
    if (!paymentId) throw new Error("Paid attempt id is missing.");
    await returnToShop(page, paymentId, testInfo);
    await expect(page.locator("#payment-return-result")).toContainText(
      message("en", "payment.return.paid.title"),
    );
    if (order.access !== "guest") throw new Error("Expected guest payment access.");
    await activate(
      page.getByRole("link", { name: message("en", "payment.return.backToOrder"), exact: true }),
    );
    // A client-side navigation: wait for it. The guest link keeps its access token in the `#t=` fragment.
    await expect(page).toHaveURL(new RegExp(`/en/order/${order.number}(?:#t=[^#]*)?$`));
    const paidOrder = await lookupPaymentOrder(smoke, order);
    expect(paidOrder.status).toBe("paid");
    const intent = smoke.ledger.checkouts.find((entry) => entry.id === order.id);
    if (!intent) throw new Error("Missing original checkout intent.");
    const expectedTotal = object(intent.data["expectedTotal"]);
    expect(paidOrder.total).toEqual(expectedTotal);
    await expect(
      page.getByText(message("en", "order.status.paid"), { exact: true }).first(),
    ).toBeVisible();
    const admin = await readOwnPaidOrder(
      browser,
      smoke.baseURL,
      smoke.ledger,
      order.number,
      paymentId,
      paidOrder.total,
      smoke.diagnostics,
    );
    smoke.diagnostics?.recordPreconditionObservations({
      paymentPaid: true,
      selectionPresent: admin.available,
    });
    if (admin.available) expect(admin.refundableAmount).toEqual(paidOrder.total);
    if (!admin.available)
      testInfo.annotations.push({
        type: "coverage-precondition",
        description:
          admin.reason ??
          "Admin paid-order observation unavailable; paid order retained in the private ledger.",
      });
  },
);
