import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WayForPayHttp } from "./http.js";
import { WayForPayPaymentProvider } from "./wayforpay-provider.js";
import {
  startStubWayForPay,
  STUB_MERCHANT,
  STUB_SECRET,
  syntheticFact,
} from "./test-support/stub-wayforpay.js";
import { createInput, createFence, live, NOW, PAYMENT_ID } from "./test-support/fixtures.js";

describe("real loopback transport (synthetic; requires local bind permission)", () => {
  let stub: Awaited<ReturnType<typeof startStubWayForPay>>;
  let port: WayForPayPaymentProvider;
  beforeEach(async () => {
    stub = await startStubWayForPay();
    port = new WayForPayPaymentProvider(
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
  it("creates and reads a signed fact using only loopback", async () => {
    expect((await port.createPayment(createInput(), live(), createFence)).ok).toBe(true);
    expect(await port.getPayment(PAYMENT_ID, live())).toMatchObject({
      ok: true,
      value: { reference: PAYMENT_ID, status: "succeeded" },
    });
    expect(stub.requests).toHaveLength(2);
  });
  it.each(["Approved", "Refunded"])(
    "a credential-authenticated %s read carries no final amount or refunds until S1, whatever amounts it reports",
    async (transactionStatus) => {
      // ADR 0062 Open question 9: the reduced-final-amount and accounting-generation paths stay inert until S1/W7.
      stub.respond((_body, response) => {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify(
            syntheticFact(PAYMENT_ID, { transactionStatus, finalAmount: 0, refundAmount: 1250 }),
          ),
        );
      });
      expect(await port.getPayment(PAYMENT_ID, live())).toMatchObject({
        ok: true,
        value: { reference: PAYMENT_ID, finalAmount: null, refunds: [] },
      });
    },
  );
  it("refuses a redirect without following it", async () => {
    stub.respond((_body, response) => {
      response.statusCode = 302;
      response.setHeader("location", `${stub.origin}/redirected`);
      response.end();
    });
    expect(await port.getPayment(PAYMENT_ID, live())).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(stub.requests).toHaveLength(1);
  });
  it("bounds streamed responses without a content-length header", async () => {
    stub.respond((_body, response) => {
      response.write(" ".repeat(32768));
      response.end(" ".repeat(32769));
    });
    expect(await port.getPayment(PAYMENT_ID, live())).toMatchObject({
      ok: false,
      reason: "unavailable",
      providerCodes: ["response_too_large"],
    });
  });
  it("aborts a remote request within caller budget", async () => {
    const controller = new AbortController();
    stub.respond(() => {
      controller.abort();
    });
    expect(await port.getPayment(PAYMENT_ID, controller.signal)).toMatchObject({
      ok: false,
      reason: "unavailable",
      providerCodes: ["aborted_after_send"],
    });
  });
});
