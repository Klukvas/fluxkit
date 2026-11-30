import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PAYMENT_PROVIDER_TIMEOUT_MS,
  type IntegrationTransportGate,
  type ProviderPaymentFact,
} from "@fluxkit/core";
import { WayForPayHttp } from "./http.js";
import { WAYFORPAY_CREATE_READ_CAP_MS, WayForPayPaymentProvider } from "./wayforpay-provider.js";
import {
  createInput,
  createFence,
  live,
  aborted,
  NOW,
  PAYMENT_ID,
  gate,
  REFUND_ID,
} from "./test-support/fixtures.js";
import {
  STUB_MERCHANT,
  STUB_SECRET,
  syntheticFact,
  syntheticSignature,
  syntheticRefund,
  refundRequestSignatureValid,
} from "./test-support/stub-wayforpay.js";
import { parseRawObject } from "./signature.js";
import { factOf } from "./payload.js";

function pausedGate(): { transport: IntegrationTransportGate; resume: () => void } {
  let resume: () => void = () => {
    throw new Error("Gate not initialized");
  };
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  return {
    transport: {
      start: async (_signal, begin) => {
        await paused;
        return begin().completion;
      },
    },
    resume: () => resume(),
  };
}

/** Mocked external fetch boundary; these tests do not claim real socket/redirect behavior. */
describe("operations through the fetch boundary (synthetic)", () => {
  afterEach(() => vi.unstubAllGlobals());
  function provider(
    options: {
      transport?: IntegrationTransportGate;
      providerTimeoutMs?: number;
      clock?: () => Date;
      production?: boolean;
    } = {},
  ) {
    return new WayForPayPaymentProvider(
      new WayForPayHttp({
        merchantAccount: STUB_MERCHANT,
        secretKey: STUB_SECRET,
        ...(options.production ? {} : { origin: "http://127.0.0.1:12345" }),
        ...options,
      }),
      options.clock ?? (() => NOW),
    );
  }
  const answer = (body: unknown) => {
    const send = vi.fn().mockResolvedValue(new Response(JSON.stringify(body)));
    vi.stubGlobal("fetch", send);
    return send;
  };
  it("requires a create dispatch fence before any transport", async () => {
    const send = answer({ invoiceUrl: "https://secure.wayforpay.com/synthetic" });
    expect(await provider().createPayment(createInput(), live())).toEqual({
      ok: false,
      reason: "not_sent",
      providerCodes: ["create_dispatch_required"],
    });
    expect(send).not.toHaveBeenCalled();
  });
  it.each([9999, -1, 10000.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "refuses invalid create margin %s without transport",
    async (marginMs) => {
      const send = answer({ invoiceUrl: "https://secure.wayforpay.com/synthetic" });
      expect(
        await provider().createPayment(createInput(), live(), { dispatch: gate, marginMs }),
      ).toMatchObject({ ok: false, reason: "not_sent", providerCodes: ["invalid_create_margin"] });
      expect(send).not.toHaveBeenCalled();
    },
  );
  it.each([
    ["the provider budget when it is larger", 40000, 25000, 560],
    ["the fence margin when it is larger", 10000, 25000, 575],
  ])(
    "reserves %s and replaces the default credential gate",
    async (_name, providerTimeoutMs, marginMs, orderTimeout) => {
      const send = answer({ invoiceUrl: "https://secure.wayforpay.com/synthetic" });
      const defaultStart = vi.fn();
      expect(
        await provider({
          transport: { start: defaultStart },
          providerTimeoutMs,
        }).createPayment(createInput(), live(), { dispatch: gate, marginMs }),
      ).toMatchObject({ ok: true });
      // ADR 0062 §3: margin = max(PAYMENT_PROVIDER_TIMEOUT_MS, providerTimeoutMs); the expiry is 600 s after NOW.
      expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body)).orderTimeout).toBe(orderTimeout);
      expect(defaultStart).not.toHaveBeenCalled();
    },
  );

  describe("a started CREATE is read after the API timeout (owner decision 2026-11-30)", () => {
    const invoiceUrl = "https://secure.wayforpay.com/synthetic";
    afterEach(() => vi.useRealTimers());
    /** Synthetic delayed vendor answer; it honours the request's abort signal like a real fetch. */
    function delayedFetch(delayMs: number) {
      const send = vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(
              () => resolve(new Response(JSON.stringify({ invoiceUrl }))),
              delayMs,
            );
            init.signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                reject(new DOMException("aborted", "AbortError"));
              },
              { once: true },
            );
          }),
      );
      vi.stubGlobal("fetch", send);
      return send;
    }
    /** The API's call timeout: the caller's signal aborts after the provider budget, as `callPaymentProvider` does. */
    function apiSignal(): AbortSignal {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), PAYMENT_PROVIDER_TIMEOUT_MS);
      return controller.signal;
    }

    it("returns a late URL that arrives after the API timeout but within the read cap", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const send = delayedFetch(WAYFORPAY_CREATE_READ_CAP_MS - 1000);
      const signal = apiSignal();
      const pending = provider().createPayment(createInput(), signal, createFence);
      await vi.advanceTimersByTimeAsync(WAYFORPAY_CREATE_READ_CAP_MS - 1000);
      expect(signal.aborted).toBe(true);
      // The API's late-result observer records this URL through its fenced create_unknown -> awaiting_customer path.
      expect(await pending).toEqual({
        ok: true,
        value: { providerPaymentId: PAYMENT_ID, redirectUrl: invoiceUrl },
      });
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("abandons the read at the cap without a URL; the API keeps the attempt create_unknown", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const send = delayedFetch(WAYFORPAY_CREATE_READ_CAP_MS + 1000);
      const pending = provider().createPayment(createInput(), apiSignal(), createFence);
      await vi.advanceTimersByTimeAsync(WAYFORPAY_CREATE_READ_CAP_MS + 1000);
      // `unavailable` is an uncertain create answer: create_unknown, never a closure or a resend.
      expect(await pending).toEqual({
        ok: false,
        reason: "unavailable",
        providerCodes: ["create_read_cap"],
      });
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("still refuses locally when the API timeout fires before the transport starts", async () => {
      const send = delayedFetch(0);
      const paused = pausedGate();
      const controller = new AbortController();
      const pending = provider().createPayment(createInput(), controller.signal, {
        dispatch: paused.transport,
        marginMs: 10000,
      });
      controller.abort();
      paused.resume();
      expect(await pending).toEqual({ ok: false, reason: "not_sent", providerCodes: ["aborted"] });
      expect(send).not.toHaveBeenCalled();
    });

    it("keeps today's caller abort for a status read after its transport started", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      delayedFetch(WAYFORPAY_CREATE_READ_CAP_MS);
      const pending = provider().getPayment(PAYMENT_ID, apiSignal());
      await vi.advanceTimersByTimeAsync(PAYMENT_PROVIDER_TIMEOUT_MS);
      expect(await pending).toMatchObject({
        ok: false,
        reason: "unavailable",
        providerCodes: ["aborted_after_send"],
      });
    });
  });
  it("constructs without network and refuses production transport with complete credentials", async () => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    const port = provider({ production: true });
    expect(send).not.toHaveBeenCalled();
    expect(await port.createPayment(createInput(), live(), createFence)).toMatchObject({
      ok: false,
      reason: "not_sent",
      providerCodes: ["wayforpay_stub_only"],
    });
    expect(await port.getPayment(PAYMENT_ID, live())).toMatchObject({
      ok: false,
      reason: "not_sent",
    });
    expect(
      await port.refund(
        {
          providerPaymentId: PAYMENT_ID,
          refundId: REFUND_ID,
          amount: { amount: 125000, currency: "UAH" },
          full: true,
        },
        live(),
        gate,
      ),
    ).toMatchObject({ ok: false, reason: "not_sent" });
    expect(send).not.toHaveBeenCalled();
  });
  it("creates apiVersion1 with exact array signature, no contact/return URL", async () => {
    const send = answer({ invoiceUrl: "https://secure.wayforpay.com/invoice/synthetic" });
    expect(
      await provider().createPayment(
        createInput({
          lines: [
            {
              name: "Чашка",
              quantity: 2,
              unitAmount: { amount: 25000, currency: "UAH" },
              total: { amount: 50000, currency: "UAH" },
              code: "cup",
            },
            {
              name: "Notebook",
              quantity: 3,
              unitAmount: { amount: 20000, currency: "UAH" },
              total: { amount: 60000, currency: "UAH" },
              code: "notebook",
            },
            {
              name: "Cable",
              quantity: 1,
              unitAmount: { amount: 15000, currency: "UAH" },
              total: { amount: 15000, currency: "UAH" },
              code: "cable",
            },
          ],
        }),
        live(),
        createFence,
      ),
    ).toEqual({
      ok: true,
      value: {
        providerPaymentId: PAYMENT_ID,
        redirectUrl: "https://secure.wayforpay.com/invoice/synthetic",
      },
    });
    const init = send.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      transactionType: "CREATE_INVOICE",
      apiVersion: 1,
      merchantDomainName: "shop.example",
      orderReference: PAYMENT_ID,
      orderDate: Math.floor(NOW.getTime() / 1000),
      orderTimeout: 590,
      amount: "1250.00",
      currency: "UAH",
      productName: ["Чашка", "Notebook", "Cable"],
      productCount: [2, 3, 1],
      productPrice: ["250.00", "200.00", "150.00"],
      paymentSystems: "card;applePay;googlePay",
      serviceUrl: createInput().webhookUrl,
    });
    expect(body.merchantSignature).toBe(
      // Approved plan: scalar fields, then ALL names, ALL counts, ALL prices (UTF-8).
      createHmac("md5", STUB_SECRET)
        .update(
          [
            STUB_MERCHANT,
            "shop.example",
            PAYMENT_ID,
            "1796032800",
            "1250.00",
            "UAH",
            "Чашка",
            "Notebook",
            "Cable",
            "2",
            "3",
            "1",
            "250.00",
            "200.00",
            "150.00",
          ].join(";"),
          "utf8",
        )
        .digest("hex"),
    );
    for (const key of [
      "returnUrl",
      "clientEmail",
      "clientPhone",
      "clientFirstName",
      "clientLastName",
    ])
      expect(body).not.toHaveProperty(key);
    expect(init.redirect).toBe("error");
    expect(send.mock.calls[0]?.[0]).toBe("http://127.0.0.1:12345/api");
  });
  it("signs the outgoing full REFUND and the stub refuses a broken signature", async () => {
    const send = vi.fn(async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      return refundRequestSignatureValid(body)
        ? new Response(JSON.stringify(syntheticRefund(PAYMENT_ID)))
        : new Response("{}", { status: 400 });
    });
    vi.stubGlobal("fetch", send);
    expect(
      await provider().refund(
        {
          providerPaymentId: PAYMENT_ID,
          refundId: REFUND_ID,
          amount: { amount: 125000, currency: "UAH" },
          full: true,
        },
        live(),
        gate,
      ),
    ).toEqual({
      ok: true,
      value: { status: "succeeded" },
    });
    const body = JSON.parse(String(send.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    // Approved plan's REFUND order: merchantAccount; orderReference; amount; currency.
    const signature = createHmac("md5", STUB_SECRET)
      .update(`${STUB_MERCHANT};${PAYMENT_ID};1250.00;UAH`, "utf8")
      .digest("hex");
    expect(body).toEqual({
      transactionType: "REFUND",
      apiVersion: 1,
      merchantAccount: STUB_MERCHANT,
      orderReference: PAYMENT_ID,
      amount: "1250.00",
      currency: "UAH",
      comment: "order_refund",
      merchantSignature: signature,
    });
    expect(send.mock.calls[0]?.[0]).toBe("http://127.0.0.1:12345/api");
    expect(refundRequestSignatureValid({ ...body, merchantSignature: "0".repeat(32) })).toBe(false);
    expect(refundRequestSignatureValid({ ...body, amount: "1249.99" })).toBe(false);
  });
  it("accepts trusted HTTP local storefront and callback without changing the invoice allowlist", async () => {
    const send = answer({ invoiceUrl: "https://secure.wayforpay.com/synthetic" });
    expect(
      (
        await provider().createPayment(
          createInput({
            returnUrl: "http://localhost:3000/return",
            webhookUrl: "http://127.0.0.1:3001/webhook",
          }),
          live(),
          createFence,
        )
      ).ok,
    ).toBe(true);
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toMatchObject({
      merchantDomainName: "localhost",
    });
  });
  it("recomputes the create window inside the supplied dispatch gate after suspension, flooring seconds", async () => {
    const send = answer({ invoiceUrl: "https://secure.wayforpay.com/synthetic" });
    let now = NOW.getTime();
    const admission = pausedGate();
    const pending = provider({
      clock: () => new Date(now),
    }).createPayment(createInput(), live(), { dispatch: admission.transport, marginMs: 20000 });
    expect(send).not.toHaveBeenCalled();
    now += 201999;
    admission.resume();
    expect((await pending).ok).toBe(true);
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toMatchObject({
      orderTimeout: 378,
      orderDate: Math.floor(now / 1000),
    });
  });
  it("refuses at the last transport gate below 300s and never rounds up", async () => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    let now = NOW.getTime();
    const admission = pausedGate();
    const pending = provider({
      clock: () => new Date(now),
    }).createPayment(createInput(), live(), { ...createFence, dispatch: admission.transport });
    expect(send).not.toHaveBeenCalled();
    now += 290001;
    admission.resume();
    expect(await pending).toMatchObject({
      ok: false,
      reason: "not_sent",
      providerCodes: ["payment_window_too_short"],
    });
    expect(send).not.toHaveBeenCalled();
  });
  it("allows exactly 300s after reserving budget", async () => {
    const send = answer({ invoiceUrl: "https://secure.wayforpay.com/synthetic" });
    expect(
      (
        await provider().createPayment(
          createInput({ expiresAt: new Date(NOW.getTime() + 310000) }),
          live(),
          createFence,
        )
      ).ok,
    ).toBe(true);
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body)).orderTimeout).toBe(300);
  });
  it("rechecks abort inside a suspended gate", async () => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    const controller = new AbortController();
    const admission = pausedGate();
    const pending = provider().createPayment(createInput(), controller.signal, {
      ...createFence,
      dispatch: admission.transport,
    });
    expect(send).not.toHaveBeenCalled();
    controller.abort();
    admission.resume();
    expect(await pending).toMatchObject({ ok: false, reason: "not_sent" });
    expect(send).not.toHaveBeenCalled();
  });
  it("overrides the default managed gate with the complete refund dispatch gate", async () => {
    answer(syntheticRefund(PAYMENT_ID));
    let defaultCalls = 0,
      dispatchCalls = 0;
    const transport: IntegrationTransportGate = {
      start: async (_signal, begin) => {
        defaultCalls++;
        return begin().completion;
      },
    };
    const dispatch: IntegrationTransportGate = {
      start: async (_signal, begin) => {
        dispatchCalls++;
        return begin().completion;
      },
    };
    expect(
      (
        await provider({ transport }).refund(
          {
            providerPaymentId: PAYMENT_ID,
            refundId: REFUND_ID,
            amount: { amount: 125000, currency: "UAH" },
            full: true,
          },
          live(),
          dispatch,
        )
      ).ok,
    ).toBe(true);
    expect([defaultCalls, dispatchCalls]).toEqual([0, 1]);
  });
  it("signs CHECK_STATUS and verifies returned identity/money/currency", async () => {
    const send = answer(syntheticFact(PAYMENT_ID));
    const result = await provider().getPayment(PAYMENT_ID, live());
    expect(result).toMatchObject({
      ok: true,
      value: { amount: { amount: 125000, currency: "UAH" } },
    });
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toEqual({
      transactionType: "CHECK_STATUS",
      apiVersion: 1,
      merchantAccount: STUB_MERCHANT,
      orderReference: PAYMENT_ID,
      merchantSignature: syntheticSignature([STUB_MERCHANT, PAYMENT_ID]),
    });
  });
  it.each([
    { orderReference: REFUND_ID },
    { merchantAccount: "other_merchant" },
    { currency: "EUR" },
    { amount: "1.001" },
    { reasonCode: 1127, transactionStatus: "" },
  ])("refuses bad signed status binding", async (overrides) => {
    answer(syntheticFact(PAYMENT_ID, overrides));
    expect(await provider().getPayment(PAYMENT_ID, live())).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
  });
  it("does not treat unsigned 1127 as conclusive absence", async () => {
    answer({ reasonCode: 1127 });
    expect(await provider().getPayment(PAYMENT_ID, live())).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
  });
  it.each(["https://evil.example/x", "https://secure.wayforpay.com:444/x"])(
    "refuses untrusted invoice URL",
    async (invoiceUrl) => {
      answer({ invoiceUrl });
      expect(await provider().createPayment(createInput(), live(), createFence)).toMatchObject({
        ok: false,
        reason: "unavailable",
      });
    },
  );
  it("enforces streamed and declared 64-KiB response caps", async () => {
    for (const response of [
      new Response("x".repeat(65537)),
      new Response("{}", { headers: { "content-length": "65537" } }),
    ]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
      expect(await provider().getPayment(PAYMENT_ID, live())).toMatchObject({
        ok: false,
        reason: "unavailable",
        providerCodes: ["response_too_large"],
      });
    }
  });
  it("forwards abort to fetch and retains post-send uncertainty", async () => {
    const controller = new AbortController();
    let forwarded: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            forwarded = init.signal as AbortSignal;
            forwarded.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
            controller.abort();
          }),
      ),
    );
    expect(await provider().getPayment(PAYMENT_ID, controller.signal)).toMatchObject({
      ok: false,
      reason: "unavailable",
      providerCodes: ["aborted_after_send"],
    });
    expect(forwarded?.aborted).toBe(true);
  });
  it("keeps unsupported operations local and all aborted paths unsent", async () => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    const port = provider();
    expect(await port.invalidatePayment(PAYMENT_ID, live())).toEqual({
      ok: true,
      value: { invalidated: false },
    });
    expect(await port.buildCheckoutHandoff(createInput(), live())).toMatchObject({
      ok: false,
      reason: "not_sent",
      providerCodes: ["handoff_unsupported"],
    });
    expect(await port.createPayment(createInput(), aborted(), createFence)).toMatchObject({
      ok: false,
      reason: "not_sent",
    });
    expect(await port.getPayment(PAYMENT_ID, aborted())).toMatchObject({
      ok: false,
      reason: "not_sent",
    });
    expect(await port.invalidatePayment(PAYMENT_ID, aborted())).toMatchObject({
      ok: false,
      reason: "not_sent",
    });
    expect(send).not.toHaveBeenCalled();
  });
  it("acknowledges verified facts with exact bounded JSON and injected seconds", async () => {
    const port = provider();
    const fact = factOf(
      parseRawObject(Buffer.from(JSON.stringify(syntheticFact(PAYMENT_ID)))),
      STUB_MERCHANT,
      STUB_SECRET,
    ) as ProviderPaymentFact;
    const result = await port.webhookAcknowledgement(fact, 1234567890);
    expect(result).toEqual({
      ok: true,
      value: {
        orderReference: PAYMENT_ID,
        status: "accept",
        time: 1234567890,
        signature: syntheticSignature([PAYMENT_ID, "accept", "1234567890"]),
      },
    });
    if (result.ok) {
      expect(Object.keys(result.value)).toHaveLength(4);
      expect(Buffer.byteLength(JSON.stringify(result.value))).toBeLessThanOrEqual(2048);
      expect(
        Object.values(result.value).every((v) => typeof v !== "string" || v.length <= 256),
      ).toBe(true);
    }
    for (const now of [-1, 1.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
      expect(await port.webhookAcknowledgement(fact, now)).toMatchObject({
        ok: false,
        reason: "not_sent",
      });
    expect(await port.webhookAcknowledgement({ ...fact, reference: REFUND_ID }, 0)).toMatchObject({
      ok: false,
      reason: "not_sent",
    });
  });
});
