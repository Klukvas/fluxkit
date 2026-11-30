import { describe, expect, it } from "vitest";
import { bindFact, type BindFactContext, type BindableAttempt } from "./binding.js";
import { fact, INVOICE_ID, OTHER_PAYMENT_ID, PAYMENT_ID, uah } from "./test-support.js";

const attempt: BindableAttempt = {
  id: PAYMENT_ID,
  providerPaymentId: INVOICE_ID,
  amount: uah(125_000),
};

const refund = (amount: number, status: "processing" | "succeeded" | "failed") => ({
  refundId: null,
  status,
  amount: uah(amount),
  modifiedAt: new Date("2026-10-26T11:00:00.000Z"),
});

describe("bindFact", () => {
  it("binds a fact whose provider id, reference, amount and currency equal the attempt's", () => {
    expect(bindFact(fact(), attempt)).toEqual({ ok: true, bindsProviderPaymentId: false });
    for (const status of ["created", "processing", "failed", "expired", null] as const) {
      expect(bindFact(fact({ status, finalAmount: null }), attempt).ok, String(status)).toBe(true);
    }
  });

  it("binds an attempt without a provider id by our reference (a create_unknown attempt)", () => {
    expect(bindFact(fact(), { ...attempt, providerPaymentId: null })).toEqual({
      ok: true,
      bindsProviderPaymentId: true,
    });
  });

  it("refuses another reference, even with the right provider id", () => {
    expect(bindFact(fact({ reference: OTHER_PAYMENT_ID }), attempt)).toEqual({
      ok: false,
      reason: "reference_mismatch",
      attentionCode: "fact_not_bound",
    });
    expect(bindFact(fact({ reference: PAYMENT_ID.toUpperCase() }), attempt).ok).toBe(false);
  });

  it("refuses another provider id", () => {
    expect(bindFact(fact({ providerPaymentId: "p2_other" }), attempt)).toEqual({
      ok: false,
      reason: "provider_payment_id_mismatch",
      attentionCode: "fact_not_bound",
    });
  });

  it("refuses an amount that differs by one minor unit either way", () => {
    for (const amount of [124_999, 125_001]) {
      expect(
        bindFact(fact({ amount: uah(amount), finalAmount: uah(amount) }), attempt),
        String(amount),
      ).toEqual({ ok: false, reason: "amount_mismatch", attentionCode: "amount_mismatch" });
    }
  });

  it("refuses another currency with the same number", () => {
    expect(
      bindFact(
        fact({
          amount: { amount: 125_000, currency: "USD" },
          finalAmount: { amount: 125_000, currency: "USD" },
        }),
        attempt,
      ),
    ).toEqual({ ok: false, reason: "currency_mismatch", attentionCode: "amount_mismatch" });
  });

  it("refuses a succeeded fact whose final amount is neither the amount nor the amount less its refunds", () => {
    expect(bindFact(fact({ finalAmount: uah(124_999) }), attempt)).toEqual({
      ok: false,
      reason: "final_amount_mismatch",
      attentionCode: "amount_mismatch",
    });
    expect(bindFact(fact({ finalAmount: uah(125_001) }), attempt).ok).toBe(false);
    expect(bindFact(fact({ finalAmount: null }), attempt).ok).toBe(true);
    // A failed or expired fact may carry any final amount up to the amount (nothing was taken).
    expect(bindFact(fact({ status: "failed", finalAmount: uah(0) }), attempt).ok).toBe(true);
  });

  it("refuses a final amount above the amount whatever the status (the payment row can never store it)", () => {
    for (const status of [
      "created",
      "processing",
      "failed",
      "expired",
      "reversed",
      null,
    ] as const) {
      expect(
        bindFact(fact({ status, finalAmount: uah(125_001) }), attempt),
        String(status),
      ).toEqual({ ok: false, reason: "final_amount_mismatch", attentionCode: "amount_mismatch" });
    }
    expect(bindFact(fact({ status: "processing", finalAmount: uah(125_000) }), attempt).ok).toBe(
      true,
    );
  });

  it("accepts a succeeded fact whose final amount is lowered by its succeeded refunds (ADR 0032 open question 6)", () => {
    const refunded = fact({
      finalAmount: uah(115_000),
      refunds: [refund(10_000, "succeeded"), refund(5_000, "failed")],
    });
    expect(bindFact(refunded, attempt).ok).toBe(true);
    expect(
      bindFact({ ...refunded, finalAmount: uah(110_000) }, attempt),
      "the failed refund does not lower it",
    ).toEqual({ ok: false, reason: "final_amount_mismatch", attentionCode: "amount_mismatch" });
    // The provider may also keep the original amount as the final amount.
    expect(bindFact({ ...refunded, finalAmount: uah(125_000) }, attempt).ok).toBe(true);
  });

  it("refuses refunds that add up to more than the amount", () => {
    expect(
      bindFact(
        fact({ refunds: [refund(100_000, "succeeded"), refund(25_000, "processing")] }),
        attempt,
      ).ok,
    ).toBe(true);
    expect(
      bindFact(
        fact({ refunds: [refund(100_000, "succeeded"), refund(25_001, "processing")] }),
        attempt,
      ),
    ).toEqual({ ok: false, reason: "refunds_exceed_amount", attentionCode: "amount_mismatch" });
    expect(
      bindFact(fact({ refunds: [refund(125_000, "succeeded"), refund(125_000, "failed")] }), {
        ...attempt,
      }).ok,
    ).toBe(true);
  });

  it("checks the reference first, then the provider id, then currency and amount", () => {
    expect(
      bindFact(
        fact({ reference: OTHER_PAYMENT_ID, providerPaymentId: "p2_other", amount: uah(1) }),
        attempt,
      ),
    ).toMatchObject({ reason: "reference_mismatch" });
    expect(
      bindFact(fact({ providerPaymentId: "p2_other", amount: uah(1) }), attempt),
    ).toMatchObject({ reason: "provider_payment_id_mismatch" });
  });

  it("throws on a malformed fact or attempt (the API validates the fact first)", () => {
    expect(() => bindFact({ ...fact(), amount: uah(-1) }, attempt)).toThrow(RangeError);
    expect(() => bindFact(fact(), { ...attempt, id: "not-a-uuid" })).toThrow(RangeError);
    expect(() => bindFact(fact(), { ...attempt, amount: uah(0) })).toThrow(RangeError);
  });
});

describe("accounted full local refund (hypothetical authenticated status semantics, not S1)", () => {
  const localRefund = {
    id: OTHER_PAYMENT_ID,
    paymentId: PAYMENT_ID,
    providerPaymentId: INVOICE_ID,
    amount: uah(125_000),
    status: "succeeded" as const,
    evidence: "validated_direct_response" as const,
  };
  const context: BindFactContext = {
    accountedFullRefund: { credentialAuthenticatedStatus: true, refunds: [localRefund] },
  };
  const zero = fact({ finalAmount: uah(0), refunds: [] });
  it("keeps the default refusal but accepts one durably succeeded full refund under trusted corroboration", () => {
    expect(bindFact(zero, attempt).ok).toBe(false);
    expect(bindFact(zero, attempt, context).ok).toBe(true);
    expect(
      bindFact(zero, attempt, {
        accountedFullRefund: {
          credentialAuthenticatedStatus: true,
          refunds: [{ ...localRefund, evidence: "operator_evidence" }],
        },
      }).ok,
    ).toBe(true);
  });
  it("explicit context refuses contradictory statuses while absent context preserves the legacy zero decisions", () => {
    for (const status of [
      "processing",
      "authorized",
      "created",
      "failed",
      "expired",
      null,
    ] as const) {
      const observation = { ...zero, status };
      expect(bindFact(observation, attempt).ok).toBe(true);
      expect(bindFact(observation, attempt, context)).toMatchObject({
        ok: false,
        reason: "final_amount_mismatch",
      });
    }
    expect(bindFact({ ...zero, status: "reversed" }, attempt, context).ok).toBe(true);
    expect(
      bindFact({ ...zero, status: "reversed" }, attempt, {
        accountedFullRefund: { credentialAuthenticatedStatus: false, refunds: [localRefund] },
      }).ok,
    ).toBe(false);
  });
  it("refuses every unlisted partial reduction under explicit context and preserves absent-context decisions", () => {
    const localRefundSets = [
      [localRefund],
      [{ ...localRefund, status: "unknown" as const }],
      [localRefund, { ...localRefund, id: PAYMENT_ID, status: "processing" as const }],
    ];
    for (const status of [
      "created",
      "processing",
      "authorized",
      "failed",
      "expired",
      "reversed",
      null,
    ] as const) {
      const observation = fact({ status, finalAmount: uah(1), refunds: [] });
      expect(bindFact(observation, attempt), `legacy ${String(status)}`).toEqual({
        ok: true,
        bindsProviderPaymentId: false,
      });
      for (const refunds of localRefundSets) {
        expect(
          bindFact(observation, attempt, {
            accountedFullRefund: { credentialAuthenticatedStatus: true, refunds },
          }),
          String(status),
        ).toEqual({
          ok: false,
          reason: "final_amount_mismatch",
          attentionCode: "amount_mismatch",
        });
      }
    }
  });
  it("does not treat unrelated provider refund entries as accounting for a reduction", () => {
    for (const status of [
      "created",
      "processing",
      "authorized",
      "failed",
      "expired",
      "reversed",
      null,
    ] as const) {
      for (const refunds of [
        [refund(124999, "failed")],
        [refund(124999, "processing")],
        [refund(10000, "succeeded")],
      ]) {
        const observation = fact({ status, finalAmount: uah(1), refunds });
        expect(bindFact(observation, attempt).ok).toBe(true);
        expect(bindFact(observation, attempt, context)).toMatchObject({
          ok: false,
          reason: "final_amount_mismatch",
        });
      }
      expect(
        bindFact(
          fact({ status, finalAmount: uah(115000), refunds: [refund(10000, "succeeded")] }),
          attempt,
          context,
        ).ok,
      ).toBe(true);
    }
  });
  it("does not relax identity, original money, partial reductions, or refund uncertainty", () => {
    const badRefunds = [
      [{ ...localRefund, status: "unknown" as const }],
      [{ ...localRefund, status: "processing" as const }],
      [{ ...localRefund, evidence: null }],
      [{ ...localRefund, amount: uah(124999) }],
      [{ ...localRefund, amount: { amount: 125000, currency: "EUR" as const } }],
      [{ ...localRefund, paymentId: OTHER_PAYMENT_ID }],
      [{ ...localRefund, providerPaymentId: "wrong" }],
      [localRefund, { ...localRefund, id: PAYMENT_ID, status: "requested" as const }],
    ];
    for (const refunds of badRefunds)
      expect(
        bindFact(zero, attempt, {
          accountedFullRefund: { credentialAuthenticatedStatus: true, refunds },
        }).ok,
      ).toBe(false);
    expect(
      bindFact(zero, attempt, {
        accountedFullRefund: { credentialAuthenticatedStatus: false, refunds: [localRefund] },
      }).ok,
    ).toBe(false);
    expect(bindFact(fact({ finalAmount: uah(1) }), attempt, context).ok).toBe(false);
    expect(bindFact({ ...zero, reference: OTHER_PAYMENT_ID }, attempt, context)).toMatchObject({
      reason: "reference_mismatch",
    });
    expect(bindFact({ ...zero, amount: uah(125001) }, attempt, context)).toMatchObject({
      reason: "amount_mismatch",
    });
    expect(
      bindFact(zero, attempt, {
        accountedFullRefund: {
          credentialAuthenticatedStatus: true,
          refunds: [localRefund, { ...localRefund, id: PAYMENT_ID, status: "failed" }],
        },
      }).ok,
    ).toBe(true);
  });
});
