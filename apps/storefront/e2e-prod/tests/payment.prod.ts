import { test, expect } from "../support/fixtures.ts";
import { message } from "../support/messages.ts";
import { activate } from "../support/mobile.ts";
import { gotoAfterAbortedNavigation } from "../support/aborted-navigation.ts";
import {
  awaitCreated,
  lookupPaymentOrder,
  placePaymentOrder,
  verifyUnsignedWebhook,
} from "../support/payment-journey.ts";

// No provider document is fetched in this automatic batch.
test(
  "one Monobank guest attempt survives aborted navigation and resumes without another invoice",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    const payment = smoke.enablePayment("automatic");
    const order = await placePaymentOrder(page, smoke);
    await awaitCreated(payment);
    await expect.poll(() => payment.record.navigationAborts).toBe(1);
    const paymentId = payment.record.paymentId;
    const guestURL = `/${"en"}/order/${order.number}${order.access === "guest" ? `#t=${order.accessToken}` : ""}`;
    await gotoAfterAbortedNavigation(page, guestURL);
    await expect(
      page.getByText(message("en", "payment.status.waiting"), { exact: true }),
    ).toBeVisible();
    const latest = (await lookupPaymentOrder(smoke, order)).payment.latest;
    expect(latest?.paymentId).toBe(paymentId);
    expect(latest?.status).toBe("waiting");
    await activate(
      page.getByRole("button", { name: message("en", "payment.continue"), exact: true }),
    );
    await expect.poll(() => payment.record.navigationAborts).toBe(2);
    expect(smoke.ledger.payments).toHaveLength(1);
    expect(payment.record.paymentId).toBe(paymentId);
    await gotoAfterAbortedNavigation(page, guestURL);
    await verifyUnsignedWebhook(smoke, payment, order);
    await activate(page.getByRole("button", { name: message("en", "order.cancel"), exact: true }));
    await activate(
      page.getByRole("button", { name: message("en", "order.cancel.yes"), exact: true }),
    );
    await expect(page.getByText(message("en", "order.cancel.done"), { exact: true })).toBeVisible();
    const cancelled = await lookupPaymentOrder(smoke, order);
    expect(cancelled.status).toBe("cancelled");
    const residual = await payment.status(order);
    smoke.ledger.cancelled(order.id);
    expect(residual["status"]).toBe("expired");
    smoke.ledger.updatePayment({ residual: "local_invalidation_job_pending_remote_confirmation" });
    expect(smoke.ledger.checkouts).toHaveLength(1);
  },
);
