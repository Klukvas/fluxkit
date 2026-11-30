import { describe, expect, it } from "vitest";
import type { Money } from "../pricing/money.js";
import type { ProviderAbortSignal } from "../shipping/provider-port.js";
import {
  checkPaymentProviderContract,
  type PaymentProviderContractScenario,
} from "./provider-contract.js";
import {
  paymentProviderFailure,
  paymentProviderOk,
  type CreatePaymentInput,
  type PaymentProviderPort,
  type PaymentProviderResult,
  type PaymentWebhookInput,
  type ProviderPaymentFact,
  type ProviderRefundStatus,
} from "./provider-port.js";
import { OTHER_PAYMENT_ID, PAYMENT_ID, uah } from "./test-support.js";

function signal(aborted: boolean): ProviderAbortSignal {
  const reason = new Error("aborted");
  return {
    aborted,
    reason: aborted ? reason : undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    throwIfAborted: () => {
      if (aborted) {
        throw reason;
      }
    },
  };
}

interface Invoice {
  id: string;
  reference: string;
  amount: Money;
  status: ProviderPaymentFact["status"];
  refunds: { refundId: string; amount: Money; status: ProviderRefundStatus }[];
}

/** ASCII only: core has no DOM or Node types (no TextEncoder). */
const encode = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const decode = (bytes: Uint8Array) => String.fromCharCode(...bytes);
const checksum = (bytes: Uint8Array) => String(bytes.reduce((sum, byte) => sum + byte, 0));

/** A stub provider that keeps every rule; `breaks` switches one rule off. */
function stubProvider(breaks: Partial<Record<string, boolean>> = {}): PaymentProviderPort {
  const invoices = new Map<string, Invoice>();
  invoices.set("paid_1", {
    id: "paid_1",
    reference: OTHER_PAYMENT_ID,
    amount: uah(10_000),
    status: "succeeded",
    refunds: [],
  });
  let next = 1;
  const toFact = (invoice: Invoice): ProviderPaymentFact => ({
    providerPaymentId: invoice.id,
    reference: invoice.reference,
    status: invoice.status,
    providerStatus: invoice.status === "succeeded" ? "success" : "created",
    amount: invoice.amount,
    finalAmount: invoice.status === "succeeded" ? invoice.amount : null,
    modifiedAt: new Date("2026-10-26T10:00:00.000Z"),
    failureCode: null,
    refunds: invoice.refunds.map((refund) => ({
      refundId: breaks.forgetsRefundId ? null : refund.refundId,
      status: refund.status,
      amount: refund.amount,
      modifiedAt: new Date("2026-10-26T10:00:00.000Z"),
    })),
    card: null,
  });
  return {
    code: breaks.badCode ? "Bad-Code" : "stub",
    capabilities: {
      currencies: breaks.noCurrencies ? [] : ["UAH"],
      partialRefunds: true,
      multipleRefunds: true,
      invalidateUnpaid: true,
      webhooks: true,
      formHandoff: false,
    },
    async createPayment(input, abort) {
      if (abort.aborted && !breaks.ignoresAbort) {
        return paymentProviderFailure("not_sent");
      }
      const id = `inv_${String(next++)}`;
      invoices.set(id, {
        id,
        reference: breaks.wrongReference ? OTHER_PAYMENT_ID : input.paymentId,
        amount: input.amount,
        status: "created",
        refunds: [],
      });
      return paymentProviderOk({
        providerPaymentId: id,
        redirectUrl: breaks.httpRedirect ? `http://pay.example/${id}` : `https://pay.example/${id}`,
      });
    },
    async getPayment(id, abort) {
      if (abort.aborted) {
        throw new Error("aborted");
      }
      const invoice = invoices.get(id);
      if (invoice === undefined) {
        return breaks.unknownIsOk
          ? paymentProviderOk(toFact({ ...(invoices.get("paid_1") as Invoice), id }))
          : paymentProviderFailure("not_found", { providerCodes: ["404"] });
      }
      return paymentProviderOk(toFact(invoice));
    },
    async invalidatePayment(id, abort) {
      if (abort.aborted) {
        return paymentProviderFailure("not_sent");
      }
      return invoices.has(id)
        ? paymentProviderOk({ invalidated: true })
        : paymentProviderFailure("not_found");
    },
    async refund(input, abort) {
      if (abort.aborted) {
        return paymentProviderFailure("not_sent");
      }
      const invoice = invoices.get(input.providerPaymentId);
      if (invoice === undefined || invoice.status !== "succeeded") {
        return paymentProviderFailure("not_cancellable", {
          providerCodes: ["CANCEL_NOT_AVAILABLE"],
        });
      }
      invoice.refunds.push({ refundId: input.refundId, amount: input.amount, status: "succeeded" });
      if (breaks.textCodes) {
        return {
          ok: false,
          reason: "rejected",
          providerCodes: ["The refund was declined"],
        } as never;
      }
      return paymentProviderOk({ status: "succeeded" as const });
    },
    async verifyWebhook(input, abort) {
      if (abort.aborted) {
        return paymentProviderFailure("not_sent");
      }
      if (!breaks.acceptsAnySignature && input.headers["x-sign"] !== checksum(input.rawBody)) {
        return paymentProviderFailure("invalid_signature");
      }
      const id = decode(input.rawBody);
      const invoice = invoices.get(id);
      return invoice === undefined
        ? paymentProviderFailure("not_found")
        : paymentProviderOk(toFact(invoice));
    },
    async buildCheckoutHandoff(_input, abort) {
      if (abort.aborted) {
        return paymentProviderFailure("not_sent");
      }
      return paymentProviderFailure("not_sent", { providerCodes: ["handoff_unsupported"] });
    },
  };
}

const create: CreatePaymentInput = {
  paymentId: PAYMENT_ID,
  orderNumber: "7K3M-9QX2",
  amount: uah(125_000),
  description: "Order 7K3M-9QX2",
  lines: [
    { name: "Чашка", quantity: 1, unitAmount: uah(125_000), total: uah(125_000), code: "CUP-1" },
  ],
  returnUrl: "https://shop.example/uk/payment/return?payment=x",
  webhookUrl: "https://shop.example/webhooks/payments/stub",
  expiresAt: new Date("2026-10-26T10:27:00.000Z"),
};

const scenario: PaymentProviderContractScenario = {
  create,
  succeededPayment: {
    providerPaymentId: "paid_1",
    reference: OTHER_PAYMENT_ID,
    amount: uah(10_000),
  },
  unknownProviderPaymentId: "inv_999",
  webhookFor: (providerPaymentId): PaymentWebhookInput => {
    const rawBody = encode(providerPaymentId);
    return { headers: { "x-sign": checksum(rawBody) }, rawBody };
  },
  liveSignal: () => signal(false),
  abortedSignal: () => signal(true),
};

describe("checkPaymentProviderContract", () => {
  it("finds nothing wrong with a provider that keeps every rule", async () => {
    expect(await checkPaymentProviderContract(stubProvider(), scenario)).toEqual([]);
  });

  it("reports each broken rule", async () => {
    const cases: [string, string][] = [
      ["badCode", "code breaks PAYMENT_PROVIDER_CODE_PATTERN"],
      [
        "noCurrencies",
        "capabilities.currencies is not a non-empty list of distinct supported currencies",
      ],
      ["httpRedirect", "createPayment answered a redirectUrl that is not an https URL"],
      [
        "wrongReference",
        "getPayment answered a fact that does not bind to the created payment (reference_mismatch)",
      ],
      ["unknownIsOk", "getPayment did not answer not_found for an unknown payment"],
      ["acceptsAnySignature", "verifyWebhook accepted a body that was changed after signing"],
      [
        "forgetsRefundId",
        "getPayment does not list the refund under its refundId (lost refund answers cannot be settled)",
      ],
      ["textCodes", "refund did not answer a PaymentProviderResult with codes, not text"],
      ["ignoresAbort", "createPayment succeeded with an aborted signal"],
    ];
    for (const [rule, violation] of cases) {
      const found = await checkPaymentProviderContract(stubProvider({ [rule]: true }), scenario);
      expect(found, rule).toContain(violation);
    }
  });

  it("reports a provider that throws instead of answering", async () => {
    const provider = stubProvider();
    provider.createPayment = () => Promise.reject(new TypeError("boom"));
    expect(await checkPaymentProviderContract(provider, scenario)).toContain(
      "createPayment threw (TypeError)",
    );
  });

  it("reports a scenario whose amount is in a currency the provider does not take", async () => {
    const found = await checkPaymentProviderContract(stubProvider(), {
      ...scenario,
      create: { ...create, amount: { amount: 1, currency: "USD" } },
    });
    expect(found).toContain(
      "the scenario's create amount is not in a currency the provider takes (fix the scenario)",
    );
  });
});

describe("additive payment provider contracts", () => {
  it("rejects present non-boolean reference lookup and a non-function acknowledgement", async () => {
    const port = stubProvider();
    const malformed = {
      ...port,
      capabilities: { ...port.capabilities, referenceLookup: "yes" },
      webhookAcknowledgement: "not a function",
    } as unknown as PaymentProviderPort;
    expect(await checkPaymentProviderContract(malformed, scenario)).toEqual(
      expect.arrayContaining([
        "capabilities.referenceLookup is not a boolean",
        "webhookAcknowledgement is not a function",
      ]),
    );
  });
  it.each([42, "not-capabilities", true])(
    "reports malformed primitive capabilities %s without throwing",
    async (capabilities) => {
      const provider = { ...stubProvider(), capabilities } as unknown as PaymentProviderPort;
      await expect(checkPaymentProviderContract(provider, scenario)).resolves.toContain(
        "capabilities.currencies is not a non-empty list of distinct supported currencies",
      );
    },
  );
  it("rejects an optional acknowledgement that returns no result", async () => {
    const provider = {
      ...stubProvider(),
      webhookAcknowledgement: () => Promise.resolve(undefined),
    } as unknown as PaymentProviderPort;
    expect(await checkPaymentProviderContract(provider, scenario)).toContain(
      "webhookAcknowledgement answered an invalid acknowledgement",
    );
  });
  it("checks optional acknowledgement results against the bounded scalar contract", async () => {
    const provider = {
      ...stubProvider(),
      webhookAcknowledgement: () => Promise.resolve(paymentProviderOk({ nested: {} })),
    } as unknown as PaymentProviderPort;
    expect(await checkPaymentProviderContract(provider, scenario)).toContain(
      "webhookAcknowledgement answered an invalid acknowledgement",
    );
  });
  it("passes the same create fence to successful and aborted creates", async () => {
    const base = stubProvider();
    const createFence = {
      dispatch: { start: (_abort, begin) => begin().completion },
      marginMs: 20000,
    } satisfies NonNullable<PaymentProviderContractScenario["createFence"]>;
    const calls: unknown[] = [];
    const provider: PaymentProviderPort = {
      ...base,
      createPayment: (input, abort, fence) => {
        calls.push(fence);
        return base.createPayment(input, abort);
      },
    };
    expect(await checkPaymentProviderContract(provider, { ...scenario, createFence })).toEqual([]);
    expect(calls).toEqual([createFence, createFence]);
  });
  it("exercises abort refusal with the same complete dispatch gate used by the successful refund", async () => {
    const base = stubProvider();
    const calls: { aborted: boolean; dispatchPresent: boolean }[] = [];
    const provider: PaymentProviderPort = {
      ...base,
      capabilities: { ...base.capabilities, partialRefunds: false, multipleRefunds: false },
      refund: async (input, abort, dispatch) => {
        expect(input.full).toBe(true);
        calls.push({ aborted: abort.aborted, dispatchPresent: dispatch !== undefined });
        // Deliberate mutant: ignores the abort whenever the required dispatch exists.
        return dispatch === undefined
          ? paymentProviderFailure("not_sent")
          : paymentProviderOk({ status: "succeeded" as const });
      },
    };
    const variant: PaymentProviderContractScenario = {
      ...scenario,
      refundRecovery: {
        kind: "non_attributable_full",
        expectedDirectStatus: "succeeded",
        dispatch: { start: (_abort, begin) => begin().completion },
      },
    };
    expect(await checkPaymentProviderContract(provider, variant)).toContain(
      "refund succeeded with an aborted signal",
    );
    expect(calls).toEqual([
      { aborted: false, dispatchPresent: false },
      { aborted: false, dispatchPresent: true },
      { aborted: true, dispatchPresent: true },
    ]);
  });
  it("checks an ambiguous lookup and a direct full refund without inventing polling attribution", async () => {
    const base = stubProvider();
    let sent = 0;
    const provider: PaymentProviderPort = {
      ...base,
      capabilities: {
        ...base.capabilities,
        partialRefunds: false,
        multipleRefunds: false,
        referenceLookup: true,
      },
      getPayment: (id, abort) =>
        id === scenario.unknownProviderPaymentId
          ? Promise.resolve(paymentProviderFailure("unavailable"))
          : base.getPayment(id, abort),
      refund: async (input, abort, dispatch) => {
        if (abort.aborted) return paymentProviderFailure("not_sent");
        if (!input.full || dispatch === undefined) return paymentProviderFailure("not_sent");
        return dispatch.start(abort, () => {
          sent++;
          return {
            completion: Promise.resolve(paymentProviderOk({ status: "succeeded" as const })),
          };
        });
      },
    };
    const variant: PaymentProviderContractScenario = {
      ...scenario,
      unknownLookup: "ambiguous",
      refundRecovery: {
        kind: "non_attributable_full",
        expectedDirectStatus: "succeeded",
        dispatch: { start: (_abort, begin) => begin().completion },
      },
    };
    expect(await checkPaymentProviderContract(provider, variant)).toEqual([]);
    expect(sent).toBe(1);
    const falselyAbsent = { ...provider, getPayment: base.getPayment.bind(base) };
    expect(await checkPaymentProviderContract(falselyAbsent, variant)).toContain(
      "getPayment did not preserve uncertainty for an ambiguous unknown payment",
    );
  });
});

describe("explicit variant operations require actual results", () => {
  type Missing =
    | "create"
    | "read"
    | "verified"
    | "raw_tamper"
    | "unsigned"
    | "signed_tamper"
    | "unknown"
    | "refund"
    | "refunded";
  function variant(missing?: Missing): {
    provider: PaymentProviderPort;
    scenario: PaymentProviderContractScenario;
  } {
    const base = stubProvider();
    let verifications = 0;
    let refunded = false;
    const noResult = <T>(): PaymentProviderResult<T> =>
      undefined as unknown as PaymentProviderResult<T>;
    const provider: PaymentProviderPort = {
      ...base,
      capabilities: { ...base.capabilities, partialRefunds: false, multipleRefunds: false },
      createPayment: (input, abort) =>
        missing === "create" && !abort.aborted
          ? Promise.resolve(noResult())
          : base.createPayment(input, abort),
      getPayment: (id, abort) => {
        if (abort.aborted) return base.getPayment(id, abort);
        if (id === scenario.unknownProviderPaymentId)
          return Promise.resolve(
            missing === "unknown" ? noResult() : paymentProviderFailure("unavailable"),
          );
        if (
          (id === "paid_1" && refunded && missing === "refunded") ||
          (id !== "paid_1" && missing === "read")
        )
          return Promise.resolve(noResult());
        return base.getPayment(id, abort);
      },
      verifyWebhook: async (input, abort) => {
        if (abort.aborted) return paymentProviderFailure("not_sent");
        verifications++;
        const stages = ["verified", "raw_tamper", "unsigned", "signed_tamper"];
        if (stages[verifications - 1] === missing) return noResult();
        let body: unknown;
        try {
          body = JSON.parse(decode(input.rawBody));
        } catch {
          return paymentProviderFailure("invalid_signature");
        }
        if (
          typeof body !== "object" ||
          body === null ||
          !("invoiceId" in body) ||
          typeof body.invoiceId !== "string" ||
          !("signature" in body) ||
          body.signature !== checksum(encode(body.invoiceId))
        )
          return paymentProviderFailure("invalid_signature");
        return base.getPayment(body.invoiceId, abort);
      },
      refund: async (input, abort, dispatch) => {
        if (abort.aborted || dispatch === undefined || !input.full)
          return paymentProviderFailure("not_sent");
        if (missing === "refund") return noResult();
        return dispatch.start(abort, () => {
          refunded = true;
          return {
            completion: Promise.resolve(paymentProviderOk({ status: "succeeded" as const })),
          };
        });
      },
    };
    return {
      provider,
      scenario: {
        ...scenario,
        webhookFor: (invoiceId) => ({
          headers: {},
          rawBody: encode(JSON.stringify({ invoiceId, signature: checksum(encode(invoiceId)) })),
        }),
        webhookSignature: {
          kind: "body",
          withoutSignature: (input) => ({
            headers: input.headers,
            rawBody: encode(
              JSON.stringify({ ...JSON.parse(decode(input.rawBody)), signature: undefined }),
            ),
          }),
          tamperSignedField: (input) => ({
            headers: input.headers,
            rawBody: encode(
              JSON.stringify({
                ...JSON.parse(decode(input.rawBody)),
                invoiceId: "changed_invoice",
              }),
            ),
          }),
        },
        unknownLookup: "ambiguous",
        refundRecovery: {
          kind: "non_attributable_full",
          expectedDirectStatus: "succeeded",
          dispatch: { start: (_abort, begin) => begin().completion },
        },
      },
    };
  }
  it.each(["failed", "processing", "unknown"] as const)(
    "rejects a direct full-refund %s mapping when the scenario expects succeeded",
    async (status) => {
      const fixture = variant();
      const provider: PaymentProviderPort = {
        ...fixture.provider,
        refund: async (_input, abort) =>
          abort.aborted
            ? paymentProviderFailure("not_sent")
            : status === "unknown"
              ? paymentProviderFailure("unavailable")
              : paymentProviderOk({ status }),
      };
      const explicit = {
        ...fixture.scenario,
        refundRecovery: {
          kind: "non_attributable_full" as const,
          dispatch: {
            start: <T>(_abort: ProviderAbortSignal, begin: () => { completion: Promise<T> }) =>
              begin().completion,
          },
          expectedDirectStatus: "succeeded" as const,
        },
      };
      expect(await checkPaymentProviderContract(provider, explicit)).toContain(
        "refund did not answer the scenario's expected direct full-refund outcome (succeeded)",
      );
    },
  );
  it("accepts the complete body-signature/uncertainty/full-refund variant", async () => {
    const fixture = variant();
    expect(await checkPaymentProviderContract(fixture.provider, fixture.scenario)).toEqual([]);
  });
  it("rejects a gated provider that transmits without its dispatch gate or outside it (ADR 0062 §5)", async () => {
    const fixture = variant();
    let transmitted = 0;
    // Deliberate mutant: never starts the supplied gate and transmits whether or not it was given one.
    const gateIgnoring: PaymentProviderPort = {
      ...fixture.provider,
      refund: async (_input, abort) => {
        if (abort.aborted) return paymentProviderFailure("not_sent");
        transmitted++;
        return paymentProviderOk({ status: "succeeded" as const });
      },
    };
    const violations = await checkPaymentProviderContract(gateIgnoring, fixture.scenario);
    expect(violations).toContain(
      "refund without its dispatch gate did not refuse locally with not_sent",
    );
    expect(violations).toContain(
      "refund answered without starting exactly one transport inside dispatch.start",
    );
    expect(transmitted).toBe(2);
  });
  it("rejects a gated provider that starts a transport with an aborted signal", async () => {
    const fixture = variant();
    const abortIgnoring: PaymentProviderPort = {
      ...fixture.provider,
      refund: async (input, abort, dispatch) => {
        if (dispatch === undefined || !input.full) return paymentProviderFailure("not_sent");
        const answer = await dispatch.start(abort, () => ({
          completion: Promise.resolve(paymentProviderOk({ status: "succeeded" as const })),
        }));
        return abort.aborted ? paymentProviderFailure("unavailable") : answer;
      },
    };
    expect(await checkPaymentProviderContract(abortIgnoring, fixture.scenario)).toContain(
      "refund started a transport inside dispatch.start with an aborted signal",
    );
  });
  it("requires a referenceLookup provider's scenario to supply the refund dispatch gate", async () => {
    const base = stubProvider();
    const reference: PaymentProviderPort = {
      ...base,
      capabilities: { ...base.capabilities, referenceLookup: true },
    };
    expect(await checkPaymentProviderContract(reference, scenario)).toContain(
      "a referenceLookup provider's refund scenario must supply refundRecovery.dispatch (fix the scenario)",
    );
  });
  it.each([
    ["create", "createPayment"],
    ["read", "getPayment"],
    ["verified", "verifyWebhook"],
    ["raw_tamper", "verifyWebhook (changed body)"],
    ["unsigned", "verifyWebhook (no headers)"],
    ["signed_tamper", "verifyWebhook (signed field changed)"],
    ["unknown", "getPayment (unknown)"],
    ["refund", "refund"],
    ["refunded", "getPayment (refunded)"],
  ] as const)(
    "rejects missing %s result rather than bypassing the assertion",
    async (missing, operation) => {
      const fixture = variant(missing);
      expect(await checkPaymentProviderContract(fixture.provider, fixture.scenario)).toContain(
        `${operation} did not answer a PaymentProviderResult with codes, not text`,
      );
    },
  );
});
