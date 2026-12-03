import { describe, expect, it, vi } from "vitest";
import {
  PAYMENT_AUTOSTART_TTL_MS,
  rememberOnlineOrder,
  shouldAutostartPayment,
  takePaymentAutostart,
} from "./payment-autostart";
import type { PaymentSectionModel } from "./payment-model";
import { orderPaymentSection } from "./order-model";

const ORDER_NUMBER = "7K3M-9QX2";
const NOW = 1_800_000_000_000;

describe("the checkout payment marker", () => {
  it("can be taken only once for a matching order within the TTL", () => {
    rememberOnlineOrder(ORDER_NUMBER, NOW);
    expect(takePaymentAutostart(ORDER_NUMBER, NOW + PAYMENT_AUTOSTART_TTL_MS - 1)).toBe(true);
    expect(takePaymentAutostart(ORDER_NUMBER, NOW)).toBe(false);
  });

  it.each([
    ["another order", "ANOTHER", NOW],
    ["the expiry boundary", ORDER_NUMBER, NOW + PAYMENT_AUTOSTART_TTL_MS],
    ["a future timestamp", ORDER_NUMBER, NOW - 1],
  ])("rejects and clears a marker for %s", (_case, number, now) => {
    rememberOnlineOrder(ORDER_NUMBER, NOW);
    expect(takePaymentAutostart(number, now)).toBe(false);
    expect(takePaymentAutostart(ORDER_NUMBER, NOW)).toBe(false);
  });

  it("starts empty when the module loads in a fresh document", async () => {
    rememberOnlineOrder(ORDER_NUMBER, NOW);
    vi.resetModules();
    const freshDocument = await import("./payment-autostart");
    expect(freshDocument.takePaymentAutostart(ORDER_NUMBER, NOW)).toBe(false);
    expect(takePaymentAutostart(ORDER_NUMBER, NOW)).toBe(true);
  });
});

const model: PaymentSectionModel = {
  action: "pay",
  paymentMethod: "monobank",
  paymentId: null,
  status: null,
  failureCategory: null,
  expiresAt: null,
  continueUrl: null,
  providers: ["monobank", "liqpay"],
};

describe("shouldAutostartPayment", () => {
  it.each<[string, Partial<PaymentSectionModel>, boolean]>([
    ["stored online provider", {}, true],
    ["null method, one provider", { paymentMethod: null, providers: ["monobank"] }, true],
    ["missing method, one provider", { paymentMethod: undefined, providers: ["monobank"] }, true],
    ["null method, several providers", { paymentMethod: null }, false],
    ["no online provider", { paymentMethod: null, providers: [] }, false],
    ["COD with online providers enabled in the shop", { paymentMethod: "cod" }, false],
    ["manual payment", { paymentMethod: "manual" }, false],
    ["stored provider is no longer available", { paymentMethod: "fake" }, false],
    ["existing attempt", { paymentId: "previous-attempt" }, false],
    ["action is not pay", { action: "continue" }, false],
  ])("handles %s", (_case, changes, expected) => {
    expect(shouldAutostartPayment({ ...model, ...changes })).toBe(expected);
  });

  it("never has an online payment island for COD, including manual collection", () => {
    expect(
      orderPaymentSection(
        {
          status: "awaiting_payment",
          paymentMethod: "cod",
          payment: { canPay: false, providers: [...model.providers], latest: null },
        },
        true,
      ),
    ).toBeNull();
  });
});
