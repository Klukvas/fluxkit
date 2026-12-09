import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, expect, it, vi } from "vitest";
import type { AdminOwnedOrder } from "./support/admin-policy.ts";
import { Ledger } from "./support/ledger.ts";
import { ledgerRoot } from "./support/runtime.ts";
import { refundInput, refundPlan, refundSelection } from "./support/refund-journey.ts";

vi.mock("./support/runtime.ts", async (original) => ({
  ...(await original<typeof import("./support/runtime.ts")>()),
  ledgerRoot: mkdtempSync(join(tmpdir(), "fluxkit-refund-offline-")),
}));
afterAll(() => rmSync(ledgerRoot, { recursive: true }));

const id = randomUUID();
const paymentId = randomUUID();
const path = "/owned/ledger-payment-operator-current-a1b2c3d4.json";
const total = { amount: 12345, currency: "UAH" };
const source = {
  path,
  orders: [
    { id, number: "FK-OWN", access: "guest", accessToken: "owned-token", status: "paid-retained" },
  ],
  payments: [{ orderId: id, paymentId, mode: "human", state: "paid" }],
  accounts: [
    {
      email: "qa+smoke-payment-operator-current-a1b2c3d4-payment@example.com",
      guestOnly: true,
      password: "",
      state: "reserved",
      tag: "smoke-payment-operator-current-a1b2c3d4-payment",
    },
  ],
  checkouts: [
    {
      id,
      state: "captured",
      data: {
        email: "qa+smoke-payment-operator-current-a1b2c3d4-payment@example.com",
        expectedTotal: total,
      },
    },
  ],
} as unknown as Pick<Ledger, "path" | "orders" | "payments" | "accounts" | "checkouts">;
const order: AdminOwnedOrder = {
  id: randomUUID(),
  number: "FK-OWN",
  status: "paid",
  paymentMethod: "monobank",
  total,
  shipmentCount: 0,
};
const payment = {
  id: paymentId,
  providerCode: "monobank",
  status: "succeeded",
  amount: total,
  refundedAmount: { ...total, amount: 0 },
  refundableAmount: total,
  refunds: [],
};
const selected = { ledger: path, number: "FK-OWN", amount: 45 };

it("requires all explicit refund selectors and positive integer minor units", () => {
  expect(refundSelection({})).toBeUndefined();
  for (const amount of ["0", "-1", "1.50", "NaN", "9007199254740992"])
    expect(() => refundSelection({ ledger: path, number: "FK-OWN", amount })).toThrow();
  expect(refundSelection({ ledger: path, number: "FK-OWN", amount: "45" })).toEqual(selected);
});
it.each(["partial_refund_paid_order_retained", "fully_refunded_order_cancelled"] as const)(
  "round trips the actual %s disposition in the private ledger",
  (residual) => {
    const config = { baseURL: "https://smoke.invalid", emailTemplate: "qa+{tag}@example.com" };
    const ledger = new Ledger(config);
    const identity = ledger.guestIdentity("refund", config.emailTemplate);
    const intent = ledger.beginCheckout(
      { email: identity.email, expectedTotal: total, paymentMethod: "monobank" },
      randomUUID(),
    );
    const own = ledger.capture(intent, {
      order: { number: "FK-OWN" },
      accessToken: "a".repeat(43),
    });
    ledger.beginPayment(own.id, "human", randomUUID());
    ledger.updatePayment({ paymentId });
    ledger.paid(own.id);
    if (residual === "fully_refunded_order_cancelled") ledger.cancelled(own.id);
    ledger.updatePayment({ residual });
    const reopened = new Ledger(config, ledger.path);
    expect(reopened.payments[0]?.residual).toBe(residual);
    expect(reopened.orders[0]?.status).toBe(
      residual === "fully_refunded_order_cancelled" ? "cancelled" : "paid-retained",
    );
    reopened.assertComplete();
  },
);
it("plans exactly one owned partial or full refund without changing shopper status", () => {
  const plan = refundPlan(source, selected, order, { items: [payment] });
  expect(plan).toMatchObject({
    paymentId,
    amount: { amount: 45, currency: "UAH" },
    expectedRefunded: 45,
    full: false,
  });
  expect(
    refundPlan(source, { ...selected, amount: total.amount }, order, { items: [payment] }).full,
  ).toBe(true);
  expect(order.status).toBe("paid");
  expect(refundInput(plan.amount)).toBe("0.45");
  expect(refundInput(total)).toBe("123.45");
});
it.each([
  { ledger: "/owned/ledger-previous-run.json" },
  { number: "FK-OTHER" },
  { amount: total.amount + 1 },
])("refuses another ledger/order and over-refund before UI submission %j", (change) => {
  expect(() =>
    refundPlan(source, { ...selected, ...change }, order, { items: [payment] }),
  ).toThrow();
});
it.each([
  { status: "cancelled" },
  { paymentMethod: "cod" },
  { shipmentCount: 1 },
  { total: { amount: 1, currency: "UAH" } },
])("refuses changed order facts %j", (change) => {
  expect(() =>
    refundPlan(source, selected, { ...order, ...change }, { items: [payment] }),
  ).toThrow();
});
it.each([
  { providerCode: "other" },
  { status: "processing" },
  { id: randomUUID() },
  { refunds: [{ status: "unknown" }] },
  { refundedAmount: { ...total, amount: 1 } },
  { refundableAmount: { ...total, amount: 10 } },
])("refuses another/uncertain/already-refunded payment %j", (change) => {
  expect(() =>
    refundPlan(source, selected, order, { items: [{ ...payment, ...change }] }),
  ).toThrow();
});
it("refuses automatic payments, registered credentials and prior-run identity tags", () => {
  for (const changed of [
    { ...source, payments: [{ ...source.payments[0], mode: "automatic" }] },
    {
      ...source,
      accounts: [{ ...source.accounts[0], guestOnly: false, password: "private-credential" }],
    },
    { ...source, accounts: [{ ...source.accounts[0], tag: "smoke-previous-run-payment" }] },
  ])
    expect(() =>
      refundPlan(changed as unknown as typeof source, selected, order, { items: [payment] }),
    ).toThrow();
});
