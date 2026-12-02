import { afterEach, describe, expect, it, vi } from "vitest";
import { WayForPayHttp } from "./http.js";
import { WayForPayPaymentProvider } from "./wayforpay-provider.js";
import { gate, live, NOW, PAYMENT_ID, REFUND_ID } from "./test-support/fixtures.js";
import { STUB_MERCHANT, STUB_SECRET, syntheticRefund } from "./test-support/stub-wayforpay.js";

/** External-boundary mock tests, distinct from the real loopback integration suite. All responses synthetic. */
describe("refund response certainty at fetch boundary", () => {
  afterEach(() => vi.unstubAllGlobals());
  const input = {
    providerPaymentId: PAYMENT_ID,
    refundId: REFUND_ID,
    amount: { amount: 125000, currency: "UAH" as const },
    full: true,
  };
  function provider() {
    return new WayForPayPaymentProvider(
      new WayForPayHttp({
        merchantAccount: STUB_MERCHANT,
        secretKey: STUB_SECRET,
        origin: "http://127.0.0.1:12345",
      }),
      () => NOW,
    );
  }
  it.each([429, 500, 401, 404])("keeps HTTP %s uncertain", async (status) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status })));
    expect(await provider().refund(input, live(), gate)).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
  });
  it.each(["malformed", "identity", "signature", "declined", "reason_code"])(
    "keeps %s response uncertain",
    async (mode) => {
      const body = syntheticRefund(
        mode === "identity" ? REFUND_ID : PAYMENT_ID,
        mode === "declined" ? "Declined" : "Refunded",
        mode === "reason_code" ? 1113 : 1100,
      );
      if (mode === "signature") body.merchantSignature = "0".repeat(32);
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValue(new Response(mode === "malformed" ? "broken" : JSON.stringify(body))),
      );
      expect(await provider().refund(input, live(), gate)).toMatchObject({
        ok: false,
        reason: "unavailable",
      });
    },
  );
  it("keeps a lost response uncertain", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("synthetic disconnect")));
    expect(await provider().refund(input, live(), gate)).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
  });
  it("requires a complete claim gate and refuses partial refunds", async () => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    expect(await provider().refund(input, live())).toMatchObject({
      ok: false,
      reason: "not_sent",
      providerCodes: ["refund_dispatch_required"],
    });
    expect(await provider().refund({ ...input, full: false }, live(), gate)).toMatchObject({
      ok: false,
      reason: "not_sent",
    });
    expect(send).not.toHaveBeenCalled();
  });
  it.each([
    ["Refunded", "succeeded"],
    ["RefundInProcessing", "processing"],
  ])("maps signed %s direct response to %s", async (raw, status) => {
    const send = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(syntheticRefund(PAYMENT_ID, raw))));
    vi.stubGlobal("fetch", send);
    expect(await provider().refund(input, live(), gate)).toEqual({ ok: true, value: { status } });
    expect(String(send.mock.calls[0]?.[1]?.body)).not.toContain(REFUND_ID);
  });
});
