import { describe, expect, it } from "vitest";
import type { PaymentEventRow, PaymentRow } from "../attempts/payments.repository.js";
import { toAdminPayment } from "./admin-payment-view.js";

const observedAt = new Date("2026-11-30T12:00:00.000Z");
const payment: PaymentRow = {
  id: "00000000-0000-4000-8000-000000000001",
  orderId: "00000000-0000-4000-8000-000000000002",
  providerCode: "wayforpay",
  integrationCredentialVersionId: null,
  providerPaymentId: "00000000-0000-4000-8000-000000000001",
  amount: 2000,
  currency: "UAH",
  status: "succeeded",
  providerStatus: "Approved",
  providerModifiedAt: new Date(0),
  finalAmount: null,
  refundedAmount: 0,
  redirectUrl: null,
  expiresAt: new Date("2026-11-30T12:30:00.000Z"),
  orderOutcome: "applied",
  needsAttention: false,
  attentionCode: null,
  failureCode: null,
  cardSystem: "visa",
  cardLast4: "4242",
  nextCheckAt: null,
  checkAttempts: 0,
  idempotencyKey: null,
  createdBy: "guest",
  createdAt: observedAt,
  updatedAt: observedAt,
};
const observation: PaymentEventRow = {
  id: "00000000-0000-4000-8000-000000000003",
  paymentId: payment.id,
  source: "webhook",
  dedupeKey: `webhook:${"a".repeat(64)}`,
  providerStatus: "Approved",
  providerModifiedAt: new Date(0),
  amount: 2000,
  currency: "UAH",
  finalAmount: null,
  failureCode: null,
  applied: true,
  fromStatus: "awaiting_customer",
  toStatus: "succeeded",
  actorAdminId: null,
  createdAt: observedAt,
};

describe("payment chronology projections", () => {
  it("hides the WayForPay unknown clock in the payment and journal while retaining local observation time", () => {
    const view = toAdminPayment(payment, [], [observation]);
    expect(view.providerModifiedAt).toBeNull();
    expect(view.history[0]?.providerModifiedAt).toBeNull();
    expect(view.createdAt).toBe("2026-11-30T12:00:00.000Z");
    expect(view.history[0]?.at).toBe("2026-11-30T12:00:00.000Z");
    expect(JSON.stringify(view)).not.toContain("1970-01-01");
  });

  it.each(["fake", "monobank", "liqpay"])(
    "preserves %s serialized timestamps exactly, including epoch",
    (providerCode) => {
      for (const at of [new Date(0), observedAt]) {
        const view = toAdminPayment(
          { ...payment, providerCode, providerModifiedAt: at },
          [],
          [{ ...observation, providerModifiedAt: at }],
        );
        expect(view.providerModifiedAt).toBe(at.toISOString());
        expect(view.history[0]?.providerModifiedAt).toBe(at.toISOString());
      }
    },
  );
});
