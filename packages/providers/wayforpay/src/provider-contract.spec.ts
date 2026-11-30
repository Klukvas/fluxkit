import { afterEach, describe, expect, it, vi } from "vitest";
import { checkPaymentProviderContract, type PaymentWebhookInput } from "@fluxkit/core";
import { WayForPayHttp } from "./http.js";
import { WayForPayPaymentProvider } from "./wayforpay-provider.js";
import {
  aborted,
  createInput,
  createFence,
  gate,
  live,
  NOW,
  PAYMENT_ID,
} from "./test-support/fixtures.js";
import {
  STUB_MERCHANT,
  STUB_SECRET,
  syntheticFact,
  syntheticRefund,
} from "./test-support/stub-wayforpay.js";

/** TEST ONLY: synthetic wire responses at the external fetch boundary, never vendor/S1 evidence. */
describe("WayForPay shared provider contract", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("runs the full refund and all signature negatives with explicit uncertainty/non-attribution variants", async () => {
    const unknown = "00000000-0000-4000-8000-000000000099";
    const requests: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        requests.push(body);
        if (body.orderReference === unknown) return new Response("{}", { status: 404 });
        const answer =
          body.transactionType === "CREATE_INVOICE"
            ? { invoiceUrl: "https://secure.wayforpay.com/invoice/synthetic" }
            : body.transactionType === "REFUND"
              ? syntheticRefund(PAYMENT_ID)
              : syntheticFact(PAYMENT_ID);
        return new Response(JSON.stringify(answer), {
          headers: { "content-type": "application/json" },
        });
      }),
    );
    const provider = new WayForPayPaymentProvider(
      new WayForPayHttp({
        merchantAccount: STUB_MERCHANT,
        secretKey: STUB_SECRET,
        origin: "http://127.0.0.1:12345",
      }),
      () => NOW,
    );
    const webhook = (): PaymentWebhookInput => ({
      headers: { "content-type": "application/json" },
      rawBody: Buffer.from(JSON.stringify(syntheticFact(PAYMENT_ID))),
    });
    const verify = vi.spyOn(provider, "verifyWebhook");
    expect(
      await checkPaymentProviderContract(provider, {
        create: createInput(),
        createFence,
        succeededPayment: {
          providerPaymentId: PAYMENT_ID,
          reference: PAYMENT_ID,
          amount: { amount: 125000, currency: "UAH" },
        },
        unknownProviderPaymentId: unknown,
        webhookFor: webhook,
        liveSignal: live,
        abortedSignal: aborted,
        unknownLookup: "ambiguous",
        refundRecovery: {
          kind: "non_attributable_full",
          expectedDirectStatus: "succeeded",
          dispatch: gate,
        },
        webhookSignature: {
          kind: "body",
          withoutSignature: (input) => {
            const signed = JSON.parse(Buffer.from(input.rawBody).toString("utf8")) as Record<
              string,
              unknown
            >;
            const unsigned = { ...signed, merchantSignature: undefined };
            return { headers: input.headers, rawBody: Buffer.from(JSON.stringify(unsigned)) };
          },
          tamperSignedField: (input) => ({
            headers: input.headers,
            rawBody: Buffer.from(
              JSON.stringify({
                ...JSON.parse(Buffer.from(input.rawBody).toString("utf8")),
                amount: "1250.01",
              }),
            ),
          }),
        },
      }),
    ).toEqual([]);
    // Valid, raw-byte tamper, removed body signature, signed amount tamper, then aborted.
    expect(verify).toHaveBeenCalledTimes(5);
    const refunds = requests.filter((request) => request.transactionType === "REFUND");
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ amount: "1250.00", comment: "order_refund" });
    expect(refunds[0]).not.toHaveProperty("refundId");
  });
});
