import type { Order } from "@fluxkit/api-client";
import { basename } from "node:path";
import { test, expect } from "../support/admin-fixtures.ts";
import { SmokeFixture } from "../support/fixtures.ts";
import { money } from "../support/admin.ts";
import { object } from "../support/ledger.ts";
import { message } from "../support/messages.ts";
import {
  refundInput,
  refundPlan,
  refundPrecondition,
  refundSelection,
} from "../support/refund-journey.ts";
import { runtime } from "../support/runtime.ts";

test("manager refunds only the exact human TEST order and verifies its shopper disposition", async ({
  admin,
  browser,
}) => {
  test.setTimeout(150_000);
  const selected = refundSelection({
    ledger: process.env["PROD_SMOKE_REFUND_LEDGER"],
    number: process.env["PROD_SMOKE_REFUND_ORDER"],
    amount: process.env["PROD_SMOKE_REFUND_AMOUNT"],
  });
  admin.diagnostics?.recordPreconditionObservations({
    role: admin.who.role,
    selectionPresent: selected !== undefined,
    permissionPresent: admin.who.permissions.includes("payments.refund"),
  });
  test.skip(!selected, refundPrecondition);
  if (!selected) return;
  test.skip(
    admin.who.role !== "manager" || !admin.who.permissions.includes("payments.refund"),
    "Refund requires the manager role.",
  );
  const current = await admin.ownOrder(selected.number);
  const before = await admin.get(`/admin/orders/${current.id}/payments`);
  const plan = refundPlan(admin.ledger, selected, current, before);
  const page = await admin.context.newPage();
  await page.goto(`/admin-ui/orders/${current.id}`);
  await page
    .getByRole("group", { name: /Interface language|Мова інтерфейсу/ })
    .getByRole("button", { name: "English", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { level: 1, name: `Order ${selected.number}`, exact: true }),
  ).toBeVisible();
  const panel = page.getByRole("region", { name: "Online payment", exact: true });
  const card = panel.getByRole("article");
  await expect(card).toHaveCount(1);
  await card.getByRole("button", { name: "Refund", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: `Refund order ${selected.number}`, exact: true });
  await dialog
    .getByRole("textbox", { name: new RegExp(`Amount to refund \\(${plan.amount.currency}\\)`) })
    .fill(refundInput(plan.amount));
  const note = "QA Smoke: refund the explicitly selected TEST payment";
  await dialog.getByRole("textbox", { name: /Reason/ }).fill(note);
  await dialog.getByRole("button", { name: "Review refund", exact: true }).click();
  const confirm = page.getByRole("alertdialog", {
    name: `Refund order ${selected.number}`,
    exact: true,
  });
  await expect(confirm).toContainText(note);
  await admin.arm({
    kind: "refund",
    order: current,
    paymentId: plan.paymentId,
    amount: plan.amount,
    note,
  });
  await confirm.getByRole("button", { name: /^Refund / }).click();
  // Only passive rereads of the exact refund; no status resync, refund replay or second request.
  await expect
    .poll(() => admin.confirmRefund(), { timeout: 60_000, intervals: [5_000, 10_000, 15_000] })
    .toBe(true);
  const refundId = admin.refundId;
  if (!refundId) throw new Error("Refund receipt was not captured; never replay.");
  await page.reload();
  const row = card
    .getByRole("table", { name: "Refunds of this payment", exact: true })
    .getByRole("row")
    .filter({ hasText: note });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Refunded");
  const after = await admin.get(`/admin/orders/${current.id}/payments`);
  const payments = after["items"];
  if (!Array.isArray(payments) || payments.length !== 1)
    throw new Error("Owned payment count changed.");
  const payment = object(payments[0]);
  expect(payment["id"]).toBe(plan.paymentId);
  expect(money(payment["refundedAmount"])).toEqual({
    amount: plan.expectedRefunded,
    currency: plan.amount.currency,
  });
  expect(money(payment["refundableAmount"])).toEqual({
    amount: current.total.amount - plan.expectedRefunded,
    currency: plan.amount.currency,
  });
  const refunds = payment["refunds"];
  if (!Array.isArray(refunds) || refunds.length !== 1)
    throw new Error("Refund count differs from the one authorized mutation.");
  expect(object(refunds[0])).toMatchObject({
    id: refundId,
    status: "succeeded",
    amount: plan.amount,
    note,
  });
  // A refund leaves order.status and the shopper payment status paid; there is no shopper refunded state.
  expect((await admin.ownOrder(selected.number)).status).toBe("paid");
  const shopperContext = await browser.newContext({
    baseURL: admin.baseURL,
    serviceWorkers: "block",
    acceptDownloads: false,
  });
  const shopper = new SmokeFixture(
    shopperContext,
    runtime(),
    basename(admin.ledger.path, ".json").replace(/^ledger-/, ""),
    admin.diagnostics,
  );
  try {
    await shopper.install();
    if (plan.order.access !== "guest") throw new Error("Owned guest access required.");
    const lookup = () =>
      shopper.api.json<Order>("/store/orders/lookup", {
        method: "POST",
        data: { number: plan.order.number, accessToken: plan.order.accessToken },
      });
    const paid = await lookup();
    expect(paid.status).toBe("paid");
    expect(paid.total).toEqual(current.total);
    expect(paid.payment.latest).toMatchObject({ paymentId: plan.paymentId, status: "paid" });
    const shopperPage = await shopperContext.newPage();
    await shopperPage.goto(`/en/order/${plan.order.number}#t=${plan.order.accessToken}`);
    await expect(
      shopperPage.getByText(message("en", "order.status.paid"), { exact: true }).first(),
    ).toBeVisible();
    if (plan.full) {
      const reason = "QA Smoke: close this run's fully refunded TEST order";
      await admin.arm({
        kind: "cancel-refunded",
        order: await admin.ownOrder(selected.number),
        reason,
      });
      await page.getByRole("button", { name: "Cancel the order", exact: true }).click();
      const cancel = page.getByRole("alertdialog", {
        name: `Cancel order ${selected.number}`,
        exact: true,
      });
      await cancel.getByRole("textbox", { name: "Reason", exact: true }).fill(reason);
      await cancel.getByRole("button", { name: "Cancel the order", exact: true }).click();
      await expect(
        page.getByText("The order is cancelled. The history below shows the change.", {
          exact: true,
        }),
      ).toBeVisible();
      expect((await lookup()).status).toBe("cancelled");
      await shopperPage.reload();
      await expect(
        shopperPage.getByText(message("en", "order.status.cancelled"), { exact: true }).first(),
      ).toBeVisible();
      admin.ledger.cancelled(plan.order.id);
      admin.ledger.updatePayment({ residual: "fully_refunded_order_cancelled" });
    } else admin.ledger.updatePayment({ residual: "partial_refund_paid_order_retained" });
    await shopper.settle();
    shopper.assertNoEgress();
  } finally {
    await shopperContext.close();
  }
});
