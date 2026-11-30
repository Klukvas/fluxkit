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
