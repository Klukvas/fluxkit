import { describe, expect, it } from "vitest";
import type { PaymentWebhookInput } from "@fluxkit/core";
import { ReferenceTestPaymentProvider } from "./reference-provider.js";

async function signedFixture() {
  const provider = new ReferenceTestPaymentProvider();
  const id = "00000000-0000-4000-8000-000000000001";
  await provider.createPayment(
    {
      paymentId: id,
      orderNumber: "SYNTHETIC",
      amount: { amount: 2000, currency: "UAH" },
      description: "TEST ONLY",
      lines: [],
      returnUrl: "https://shop.example.test/return",
      webhookUrl: "https://shop.example.test/webhook",
      expiresAt: new Date("2099-01-01"),
    },
    new AbortController().signal,
  );
  provider.source.setStatus(id, "succeeded");
  return { provider, input: provider.webhookFor(id) };
}

function tamper(input: PaymentWebhookInput, fields: Record<string, unknown>): PaymentWebhookInput {
  return {
    ...input,
    rawBody: Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(input.rawBody).toString("utf8")),
        ...fields,
      }),
    ),
  };
}

describe("TEST ONLY reference-provider fixture authentication", () => {
  it.each(["", "2099-01-01T00:00:00.000Z"])(
    "does not authenticate clocks or aggregate accounting (%j), but emits the sentinel and no refund accounting",
    async (modifiedDate) => {
      const { provider, input } = await signedFixture();
      expect(
        await provider.verifyWebhook(
          tamper(input, {
            modifiedDate,
            processingDate: modifiedDate,
            settlementDate: modifiedDate,
            finalAmount: 0,
            refundAmount: 2000,
            cancelList: [{ extRef: "forged" }],
          }),
          new AbortController().signal,
        ),
      ).toMatchObject({
        ok: true,
        value: { status: "succeeded", modifiedAt: new Date(0), finalAmount: null, refunds: [] },
      });
    },
  );
  it("still authenticates payment identity, amount and status", async () => {
    const { provider, input } = await signedFixture();
    for (const fields of [{ amount: 1 }, { reference: "another" }, { status: "Expired" }]) {
      expect(
        await provider.verifyWebhook(tamper(input, fields), new AbortController().signal),
      ).toMatchObject({
        ok: false,
        reason: "invalid_signature",
      });
    }
  });
});

/** The real adapter's `transactionStatus` table (packages/providers/wayforpay/src/payload.ts); anything else is null. */
const ADAPTER_STATUSES: Readonly<Record<string, string>> = {
  InProcessing: "processing",
  Pending: "processing",
  WaitingAuthComplete: "authorized",
  Approved: "succeeded",
  Expired: "expired",
  Declined: "failed",
};

describe("TEST ONLY reference-provider raw-status mapping", () => {
  it("never reports an unpaid fixture invoice as Pending", async () => {
    const { provider } = await signedFixture();
    const id = "00000000-0000-4000-8000-000000000001";
    provider.source.setStatus(id, "created");
    expect(provider.factOf(id)).toMatchObject({
      providerStatus: "InProcessing",
      status: "processing",
    });
  });
  it.each([
    "created",
    "processing",
    "authorized",
    "succeeded",
    "failed",
    "expired",
    "reversed",
  ] as const)(
    "maps the fixture state %s to the adapter's status of its raw word, in reads and in signed webhooks",
    async (state) => {
      const { provider } = await signedFixture();
      const id = "00000000-0000-4000-8000-000000000001";
      provider.source.setStatus(id, state);
      const fact = provider.factOf(id);
      expect(fact.status).toBe(ADAPTER_STATUSES[fact.providerStatus] ?? null);
      expect(
        await provider.verifyWebhook(provider.webhookFor(id), new AbortController().signal),
      ).toMatchObject({
        ok: true,
        value: { providerStatus: fact.providerStatus, status: fact.status },
      });
    },
  );
  it.each(["Pending", "RefundInProcessing", "Refunded", "FutureDiagnostic"])(
    "maps the raw word %s as the adapter does",
    async (raw) => {
      const { provider } = await signedFixture();
      const id = "00000000-0000-4000-8000-000000000001";
      provider.source.setUnknownStatus(id, raw);
      const expected = ADAPTER_STATUSES[raw] ?? null;
      expect(provider.factOf(id)).toMatchObject({ providerStatus: raw, status: expected });
      expect(
        await provider.verifyWebhook(provider.webhookFor(id), new AbortController().signal),
      ).toMatchObject({ ok: true, value: { providerStatus: raw, status: expected } });
    },
  );
});
