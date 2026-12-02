import type { ProviderPaymentFact } from "@fluxkit/core";
import { terminalReadConfirmsReference } from "../payment-reference-recovery.service.js";
import { describe, expect, it } from "vitest";
import type { PaymentEventRow, PaymentRow } from "./payments.repository.js";
import {
  confirmedHistory,
  referenceCreateKey,
  referenceObservationKey,
  referenceUnsentKey,
} from "./payment-attempt-safety.js";
const observedAt = new Date("2026-11-30T12:00:00.000Z");
const payment: PaymentRow = {
  id: "00000000-0000-4000-8000-000000000001",
  orderId: "00000000-0000-4000-8000-000000000002",
  providerCode: "reference_fixture",
  integrationCredentialVersionId: null,
  providerPaymentId: "00000000-0000-4000-8000-000000000001",
  amount: 2000,
  currency: "UAH",
  status: "failed",
  providerStatus: "Declined",
  providerModifiedAt: new Date(0),
  finalAmount: null,
  refundedAmount: 0,
  redirectUrl: null,
  expiresAt: new Date("2026-11-30T12:30:00.000Z"),
  orderOutcome: null,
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
  providerStatus: "Declined",
  providerModifiedAt: new Date(0),
  amount: 2000,
  currency: "UAH",
  finalAmount: null,
  failureCode: null,
  applied: true,
  fromStatus: "awaiting_customer",
  toStatus: "failed",
  actorAdminId: null,
  createdAt: observedAt,
};

function note(key: string, overrides: Partial<PaymentEventRow> = {}): PaymentEventRow {
  return {
    ...observation,
    id: "note-id",
    source: "system",
    dedupeKey: key,
    providerStatus: null,
    providerModifiedAt: null,
    amount: null,
    currency: null,
    applied: false,
    fromStatus: null,
    toStatus: null,
    ...overrides,
  };
}
const admitted = note(referenceCreateKey(payment.id));

describe("reference closure evidence (no services)", () => {
  it("honors a non-WayForPay local-unsent proof with a prebound ID", () => {
    expect(confirmedHistory(payment, [admitted, note(referenceUnsentKey(payment.id))])).toBe(true);
  });
  it("honors a generic reference closure proof without relying on provider clocks", () => {
    const history = [admitted, observation];
    expect(
      confirmedHistory(payment, [...history, note(referenceObservationKey(payment.id, history))]),
    ).toBe(true);
  });
  it("retains admitted reference policy without a currently available port", () => {
    expect(confirmedHistory(payment, [admitted, observation])).toBe(false);
    expect(confirmedHistory(payment, [observation], true)).toBe(false);
  });
  it("does not opt LiqPay in merely because its ID equals the attempt UUID", () => {
    expect(confirmedHistory({ ...payment, providerCode: "liqpay" }, [observation])).toBe(true);
  });
  it.each(["create", "poll", "webhook"])(
    "a new %s observation invalidates the exact closed generation",
    (source) => {
      const history = [admitted, observation];
      const proof = note(referenceObservationKey(payment.id, history));
      expect(confirmedHistory(payment, [...history, proof])).toBe(true);
      expect(
        confirmedHistory(payment, [
          ...history,
          proof,
          { ...observation, id: "new-observation", source },
        ]),
      ).toBe(false);
    },
  );
  it("hashes journal IDs as a set, independent of tied timestamps and input order", () => {
    const second = { ...observation, id: "second", providerStatus: "InProcessing" };
    expect(referenceObservationKey(payment.id, [observation, second])).toBe(
      referenceObservationKey(payment.id, [second, observation]),
    );
  });
});

const terminal: ProviderPaymentFact = {
  providerPaymentId: payment.id,
  reference: payment.id,
  status: "failed",
  providerStatus: "failed",
  amount: { amount: 2000, currency: "UAH" },
  finalAmount: null,
  modifiedAt: new Date(30),
  failureCode: null,
  refunds: [],
  card: null,
};
const genericHistory = [
  {
    ...observation,
    providerStatus: "processing",
    providerModifiedAt: new Date(10),
    toStatus: "processing",
  },
  {
    ...observation,
    id: "failed-observation",
    providerStatus: "failed",
    providerModifiedAt: new Date(20),
  },
];
const genericRow = { ...payment, providerModifiedAt: new Date(20) };
describe("trusted terminal proof clocks", () => {
  it("accepts a strictly newer generic terminal read with provider-specific lower-case statuses", () => {
    expect(terminalReadConfirmsReference(genericRow, terminal, genericHistory)).toBe(true);
  });
  it("refuses a stale generic terminal read even when raw statuses happen to use WayForPay spellings", () => {
    expect(
      terminalReadConfirmsReference(
        genericRow,
        { ...terminal, providerStatus: "Declined", modifiedAt: new Date(5) },
        genericHistory.map((event) => ({
          ...event,
          providerStatus: event.providerStatus === "processing" ? "InProcessing" : "Declined",
        })),
      ),
    ).toBe(false);
  });
  it("refuses tied contradictory generic observations independent of insertion order", () => {
    const tied = genericHistory.map((event) => ({ ...event, providerModifiedAt: new Date(20) }));
    expect(
      terminalReadConfirmsReference(genericRow, { ...terminal, modifiedAt: new Date(20) }, tied),
    ).toBe(false);
    expect(
      terminalReadConfirmsReference(
        genericRow,
        { ...terminal, modifiedAt: new Date(20) },
        [...tied].reverse(),
      ),
    ).toBe(false);
  });
  it("requires the unknown-clock sentinel exclusively for the WayForPay policy", () => {
    expect(
      terminalReadConfirmsReference(
        { ...payment, providerCode: "wayforpay" },
        { ...terminal, providerStatus: "Declined" },
        [],
      ),
    ).toBe(false);
    expect(
      terminalReadConfirmsReference(
        { ...payment, providerCode: "wayforpay" },
        { ...terminal, providerStatus: "Declined", modifiedAt: new Date(0) },
        [],
      ),
    ).toBe(true);
  });
});
