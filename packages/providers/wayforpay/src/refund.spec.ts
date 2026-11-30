import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WayForPayHttp } from "./http.js";
import { WayForPayPaymentProvider } from "./wayforpay-provider.js";
import { gate, live, PAYMENT_ID, REFUND_ID, NOW } from "./test-support/fixtures.js";
import {
  startStubWayForPay,
  STUB_MERCHANT,
  STUB_SECRET,
  syntheticRefund,
} from "./test-support/stub-wayforpay.js";

describe("full refund claim and uncertainty (synthetic)", () => {
  let stub: Awaited<ReturnType<typeof startStubWayForPay>>;
  let provider: WayForPayPaymentProvider;
  const input = {
    providerPaymentId: PAYMENT_ID,
    refundId: REFUND_ID,
    amount: { amount: 125000, currency: "UAH" as const },
    full: true,
  };
  beforeEach(async () => {
    stub = await startStubWayForPay();
    provider = new WayForPayPaymentProvider(
      new WayForPayHttp({
        merchantAccount: STUB_MERCHANT,
        secretKey: STUB_SECRET,
        origin: stub.origin,
      }),
      () => NOW,
    );
  });
  afterEach(async () => {
    if (stub !== undefined) await stub.close();
  });
  it("requires a dispatch gate before any remote send", async () => {
    expect(await provider.refund(input, live())).toMatchObject({
      ok: false,
      reason: "not_sent",
      providerCodes: ["refund_dispatch_required"],
    });
    expect(stub.requests).toHaveLength(0);
  });
  it("refuses partials locally", async () => {
    expect(await provider.refund({ ...input, full: false }, live(), gate)).toMatchObject({
      ok: false,
      reason: "not_sent",
    });
    expect(stub.requests).toHaveLength(0);
  });
  it("accepts only validated direct success without transmitting a fabricated refund UUID", async () => {
    expect(await provider.refund(input, live(), gate)).toEqual({
      ok: true,
      value: { status: "succeeded" },
    });
    expect(JSON.stringify(stub.requests)).not.toContain(REFUND_ID);
    expect(stub.requests[0]).toMatchObject({
      transactionType: "REFUND",
      apiVersion: 1,
      amount: "1250.00",
      currency: "UAH",
      comment: "order_refund",
    });
  });
  it.each(["rate_limit", "malformed", "declined", "identity", "signature"])(
    "keeps %s uncertain",
    async (mode) => {
      stub.respond((_body, response) => {
        if (mode === "rate_limit") {
          response.statusCode = 429;
          response.end("{}");
          return;
        }
        const body = syntheticRefund(
          mode === "identity" ? REFUND_ID : PAYMENT_ID,
          mode === "declined" ? "Declined" : "Refunded",
        );
        if (mode === "signature") body.merchantSignature = "0".repeat(32);
        response.end(mode === "malformed" ? "broken" : JSON.stringify(body));
      });
      expect(await provider.refund(input, live(), gate)).toMatchObject({
        ok: false,
        reason: "unavailable",
      });
    },
  );
});
