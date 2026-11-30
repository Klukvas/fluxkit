import { describe, expect, it } from "vitest";
import { normalizeProviderFact, type ProviderPaymentFact } from "@fluxkit/core";
import {
  decidePaymentObservation,
  STATUS_PRECEDENCE_PROVIDER,
  terminalReadClosure,
} from "./payment-observation-policy.js";

describe("terminal-read closure switch (ADR 0062 §3)", () => {
  it("is blocked for WayForPay until S1 and open for providers with an actual clock", () => {
    expect(terminalReadClosure.allows(STATUS_PRECEDENCE_PROVIDER)).toBe(false);
    expect(terminalReadClosure.allows("fake")).toBe(true);
  });
});

const approved: ProviderPaymentFact = {
  providerPaymentId: "00000000-0000-4000-8000-000000000001",
  reference: "00000000-0000-4000-8000-000000000001",
  status: "succeeded",
  providerStatus: "Approved",
  amount: { amount: 2000, currency: "UAH" },
  finalAmount: null,
  modifiedAt: new Date(0),
  failureCode: null,
  refunds: [],
  card: { system: "visa", last4: "4242" },
};
const target = {
  status: "succeeded" as const,
  providerModifiedAt: new Date(0),
  amount: approved.amount,
  refunds: [],
};

describe("registered provider observation policy", () => {
  it.each([
    [null, "unknown_provider_status"],
    ["authorized", "unexpected_provider_status"],
    ["reversed", "external_reversal"],
  ] as const)(
    "journals %s as observation only, preserving settlement metadata and accounting",
    (status, attentionCode) => {
      expect(decidePaymentObservation("wayforpay", { ...approved, status }, target)).toEqual({
        kind: "refused",
        attentionCode,
      });
    },
  );

  it.each(["fake", "monobank", "liqpay", undefined])(
    "keeps %s decisions unchanged even for epoch facts",
    (code) => {
      for (const status of [
        null,
        "authorized",
        "reversed",
        "succeeded",
        "failed",
        "processing",
      ] as const) {
        const fact = { ...approved, status };
        expect(decidePaymentObservation(code, fact, target)).toEqual(
          normalizeProviderFact(fact, target),
        );
      }
    },
  );

  it("journals processing after a closed payment with attention and never reopens it", () => {
    expect(
      decidePaymentObservation(
        "wayforpay",
        { ...approved, status: "processing", providerStatus: "InProcessing" },
        {
          ...target,
          status: "expired",
        },
      ),
    ).toEqual({ kind: "refused", attentionCode: "unexpected_provider_status" });
  });

  it.each(["expired", "failed", "invalidated"] as const)(
    "allows Approved after %s exactly once",
    (status) => {
      expect(decidePaymentObservation("wayforpay", approved, { ...target, status })).toMatchObject({
        kind: "apply",
        toStatus: "succeeded",
        markPaid: true,
      });
      expect(decidePaymentObservation("wayforpay", approved, target)).toMatchObject({
        kind: "apply",
        toStatus: null,
        markPaid: false,
      });
    },
  );

  it.each([new Date("2099-01-01"), new Date("2026-11-30")])(
    "rejects non-sentinel adapter clocks before they can suppress success",
    (modifiedAt) => {
      expect(() =>
        decidePaymentObservation("wayforpay", { ...approved, modifiedAt }, target),
      ).toThrow("unknown-clock sentinel");
    },
  );

  it("accepts success after an unknown observation and never regresses to processing", () => {
    expect(
      decidePaymentObservation(
        "wayforpay",
        { ...approved, status: null },
        { ...target, status: "awaiting_customer", providerModifiedAt: null },
      ),
    ).toMatchObject({ kind: "refused" });
    expect(
      decidePaymentObservation("wayforpay", approved, {
        ...target,
        status: "awaiting_customer",
        providerModifiedAt: null,
      }),
    ).toMatchObject({ kind: "apply", toStatus: "succeeded", markPaid: true });
    expect(
      decidePaymentObservation("wayforpay", { ...approved, status: "processing" }, target),
    ).toEqual({ kind: "refused", attentionCode: "unexpected_provider_status" });
  });

  it("never restores an established reduced final amount from an older full Approved observation", () => {
    expect(
      decidePaymentObservation(
        "wayforpay",
        { ...approved, finalAmount: approved.amount },
        target,
        0,
      ),
    ).toEqual({
      kind: "refused",
      attentionCode: "amount_mismatch",
    });
  });
});
