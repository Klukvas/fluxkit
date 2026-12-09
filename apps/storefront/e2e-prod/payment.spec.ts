import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { APIRequestContext, Route } from "@playwright/test";
import { afterAll, expect, it, vi } from "vitest";
import { Ledger } from "./support/ledger.ts";
import { PaymentHarness, verifiedMonobankURL } from "./support/payment.ts";
import { cancelOrder } from "./support/cleanup.ts";
import { ledgerRoot } from "./support/runtime.ts";

vi.mock("./support/runtime.ts", async (original) => ({
  ...(await original<typeof import("./support/runtime.ts")>()),
  ledgerRoot: mkdtempSync(join(tmpdir(), "fluxkit-payment-offline-")),
}));
afterAll(() => rmSync(ledgerRoot, { recursive: true }));
const config = { baseURL: "https://smoke.invalid", emailTemplate: "qa+{tag}@example.com" };
const providerURL = "https://pay.monobank.ua/invoice-private-example";
const answer = {
  paymentId: randomUUID(),
  status: "waiting",
  redirectUrl: providerURL,
  expiresAt: "2027-01-01T00:00:00Z",
};
const response = (status: number, body: unknown = answer, location?: string) => ({
  status: () => status,
  json: async () => body,
  body: async () => Buffer.alloc(0),
  headers: () => ({ ...(location ? { location } : {}) }),
});
function setup(mode: "automatic" | "human" = "automatic") {
  const ledger = new Ledger(config);
  const identity = ledger.guestIdentity("payment", config.emailTemplate);
  const checkout = ledger.beginCheckout(
    { email: identity.email, paymentMethod: "monobank" },
    randomUUID(),
  );
  const order = ledger.capture(checkout, {
    order: { number: "FK-OWN" },
    accessToken: "a".repeat(43),
  });
  const fetch = vi.fn();
  const context = { fetch } as unknown as APIRequestContext;
  const stopped = vi.fn().mockResolvedValue(undefined);
  const payment = new PaymentHarness(ledger, config.baseURL, context, mode, undefined, stopped);
  const data = {
    number: order.number,
    accessToken: order.accessToken,
    provider: "monobank",
    locale: "en",
  };
  const route = {
    request: () => ({
      method: () => "POST",
      postDataJSON: (): unknown => data,
      headers: () => ({ "x-fluxkit-csrf": "1", "idempotency-key": randomUUID() }),
    }),
    fetch: vi.fn().mockResolvedValue(response(201)),
    fulfill: vi.fn(),
    abort: vi.fn(),
  };
  return { ledger, identity, order, fetch, payment, data, route, stopped };
}
async function created(mode: "automatic" | "human" = "automatic") {
  const harness = setup(mode);
  await harness.payment.browserStore(
    harness.route as unknown as Route,
    new URL(`${config.baseURL}/store/orders/payments`),
  );
  return harness;
}
function external(
  url = providerURL,
  options: { navigation?: boolean; method?: string; otherPage?: boolean; iframe?: boolean } = {},
) {
  const frame = { page: () => page };
  const child = { page: () => page };
  const page = { mainFrame: () => frame };
  const data = vi.fn(() => {
    throw new Error("Provider body must never be inspected");
  });
  const headers = vi.fn(() => {
    throw new Error("Provider headers must never be inspected");
  });
  return {
    request: () => ({
      url: () => url,
      method: () => options.method ?? "GET",
      isNavigationRequest: () => options.navigation ?? true,
      frame: () => (options.iframe ? child : frame),
      postData: data,
      postDataJSON: data,
      postDataBuffer: data,
      headers,
    }),
    fetch: vi.fn().mockResolvedValue(response(200)),
    fulfill: vi.fn(),
    abort: vi.fn(),
    data,
    headers,
  };
}

it.each(["https://pay.mbnk.biz/x", "https://pay.monobank.ua/x"])(
  "accepts exact verified host %s",
  (url) => {
    expect(verifiedMonobankURL(url)).toBe(url);
  },
);
it.each([
  "https://evil.invalid/x",
  "https://pay.monobank.ua.evil.invalid/x",
  "https://evil@pay.monobank.ua/x",
  "http://pay.monobank.ua/x",
  "https://pay.monobank.ua:443/x",
  "https://pay.monobank.ua/x#secret",
  "https://PAY.monobank.ua/x",
  "https://pay.monobank.ua/%0a",
  "https://pay.monobank.ua\\@evil.invalid/x",
])("refuses unsafe provider URL %s", (url) => {
  expect(() => verifiedMonobankURL(url)).toThrow();
});
it("stores a host only, a single intent and a guest alias without generated credentials", async () => {
  const { ledger, identity, payment, route } = await created();
  expect(identity.password).toBe("");
  expect(payment.record).toMatchObject({ state: "waiting", redirectHost: "pay.monobank.ua" });
  expect(readFileSync(ledger.path, "utf8")).not.toContain("invoice-private-example");
  const reopened = new Ledger(config, ledger.path);
  expect(reopened.payments).toHaveLength(1);
  await expect(
    payment.browserStore(
      route as unknown as Route,
      new URL(`${config.baseURL}/store/orders/payments`),
    ),
  ).rejects.toThrow("never replay");
  expect(route.fetch).toHaveBeenCalledTimes(1);
});
it.each([
  { number: "OTHER" },
  { accessToken: "b".repeat(43) },
  { provider: "liqpay" },
  { amount: 1 },
  { currency: "UAH" },
  { locale: "bad" },
])("denies out-of-scope create before transport %j", async (change) => {
  const { payment, route, data } = setup();
  route.request = () => ({
    method: () => "POST",
    postDataJSON: () => ({ ...data, ...change }),
    headers: () => ({ "x-fluxkit-csrf": "1", "idempotency-key": randomUUID() }),
  });
  await expect(
    payment.browserStore(
      route as unknown as Route,
      new URL(`${config.baseURL}/store/orders/payments`),
    ),
  ).rejects.toThrow();
  expect(route.fetch).not.toHaveBeenCalled();
});
it("persists ambiguous create and blocks replay after a transport loss", async () => {
  const { payment, ledger, route } = setup();
  route.fetch.mockRejectedValue(new Error("socket lost"));
  await expect(
    payment.browserStore(
      route as unknown as Route,
      new URL(`${config.baseURL}/store/orders/payments`),
    ),
  ).rejects.toThrow();
  expect(new Ledger(config, ledger.path).payments[0]).toMatchObject({
    state: "uncertain",
    residual: "operator_review_required",
  });
  await expect(
    payment.browserStore(
      route as unknown as Route,
      new URL(`${config.baseURL}/store/orders/payments`),
    ),
  ).rejects.toThrow();
  expect(route.fetch).toHaveBeenCalledTimes(1);
});
it("automatically aborts only exact own invoice main-frame GET and never fetches provider", async () => {
  const { payment } = await created();
  const navigation = external();
  expect(await payment.external(navigation as unknown as Route)).toBe(true);
  expect(navigation.abort).toHaveBeenCalledOnce();
  expect(navigation.fetch).not.toHaveBeenCalled();
  expect(navigation.data).not.toHaveBeenCalled();
  expect(navigation.headers).not.toHaveBeenCalled();
  expect(payment.record.navigationAborts).toBe(1);
});
it.each([
  ["https://pay.monobank.ua/other", {}],
  [providerURL, { method: "POST" }],
  [providerURL, { navigation: false }],
  [providerURL, { iframe: true }],
  ["https://evil.invalid/x", {}],
] as const)("refuses provider entry boundary before transport %s", async (url, options) => {
  const { payment } = await created("human");
  const route = external(url, options);
  await expect(payment.external(route as unknown as Route)).rejects.toThrow();
  expect(route.fetch).not.toHaveBeenCalled();
  expect(route.data).not.toHaveBeenCalled();
});
it("human provider transport neither inspects bodies nor follows redirects and only accepts a fresh guarded return", async () => {
  const { payment } = await created("human");
  const entry = external();
  await payment.external(entry as unknown as Route);
  expect(entry.fetch).toHaveBeenCalledWith({ maxRedirects: 0, maxRetries: 0, timeout: 30_000 });
  expect(entry.data).not.toHaveBeenCalled();
  const frame = entry.request().frame();
  const card = external(`${new URL(providerURL).origin}/submit`, { method: "POST" });
  card.request = () => ({
    ...entry.request(),
    url: () => `${new URL(providerURL).origin}/submit`,
    method: () => "POST",
    frame: () => frame,
  });
  card.fetch.mockResolvedValue(
    response(303, undefined, `${config.baseURL}/en/payment/return?payment=${answer.paymentId}`),
  );
  await payment.external(card as unknown as Route);
  expect(card.fetch).toHaveBeenCalledTimes(1);
  expect(card.fulfill.mock.calls[0]?.[0]).toMatchObject({ status: 200 });
  expect(card.data).not.toHaveBeenCalled();
});
it("blocks a provider page from invoking storefront API authority", async () => {
  const { payment } = await created("human");
  const entry = external();
  await payment.external(entry as unknown as Route);
  const route = {
    ...entry,
    request: () => ({
      ...entry.request(),
      url: () => `${config.baseURL}/store/cart/items`,
      method: () => "POST",
    }),
  };
  await expect(payment.external(route as unknown as Route)).rejects.toThrow("authority");
});
it.each([301, 302, 307, 308])(
  "blocks foreign redirect %s without forwarding 3xx or replay",
  async (code) => {
    const { payment } = await created("human");
    const route = external();
    route.fetch.mockResolvedValue(response(code, undefined, "https://evil.invalid/"));
    await expect(payment.external(route as unknown as Route)).rejects.toThrow();
    expect(route.fetch).toHaveBeenCalledTimes(1);
    expect(route.fulfill).not.toHaveBeenCalled();
  },
);
it("unsigned webhook is one bounded request without signature and verifies empty 401", async () => {
  const { payment, fetch } = await created();
  fetch.mockResolvedValue(response(401));
  await payment.unsignedWebhook();
  expect(fetch.mock.calls[0]?.[1]).toEqual({
    method: "POST",
    data: { reference: answer.paymentId, status: "created" },
    maxRedirects: 0,
    maxRetries: 0,
    timeout: 20_000,
  });
  await expect(payment.unsignedWebhook()).rejects.toThrow("budget");
  expect(fetch).toHaveBeenCalledTimes(1);
});
it("human waiting/ambiguous state refuses teardown cancellation", async () => {
  const { ledger, payment, order, fetch } = await created("human");
  await expect(
    cancelOrder(ledger, config.baseURL, order, { fetch } as unknown as APIRequestContext),
  ).rejects.toThrow("no cancellation");
  expect(fetch).not.toHaveBeenCalled();
  expect(payment.record.residual).toBe("operator_review_required");
  expect(() => ledger.assertComplete()).toThrow();
});
it("paid own attempt is retained and never cancelled", async () => {
  const { ledger, payment, order, fetch } = await created("human");
  fetch.mockResolvedValue(response(200, { ...answer, status: "paid", orderStatus: "paid" }));
  await payment.status(order);
  await cancelOrder(ledger, config.baseURL, order, { fetch } as unknown as APIRequestContext);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(ledger.orders[0]?.status).toBe("paid-retained");
  expect(payment.record.residual).toBe("paid_order_retained");
  ledger.assertComplete();
});

it("status reads reject other attempts, extra fields and non-POST before transport", async () => {
  const { payment, route, data } = await created();
  for (const change of [{ paymentId: randomUUID() }, { paymentId: answer.paymentId, amount: 1 }]) {
    route.request = () => ({
      method: () => "POST",
      postDataJSON: () => ({ number: data.number, accessToken: data.accessToken, ...change }),
      headers: () => ({ "x-fluxkit-csrf": "1", "idempotency-key": randomUUID() }),
    });
    await expect(
      payment.browserStore(
        route as unknown as Route,
        new URL(`${config.baseURL}/store/orders/payments/status`),
      ),
    ).rejects.toThrow();
  }
  expect(route.fetch).toHaveBeenCalledTimes(1);
});
it("a malformed own status answer never marks the order paid", async () => {
  const { payment, ledger, fetch, order } = await created("human");
  fetch.mockResolvedValue(
    response(200, { ...answer, paymentId: randomUUID(), status: "paid", orderStatus: "paid" }),
  );
  await expect(payment.status(order)).rejects.toThrow("Malformed");
  expect(ledger.orders[0]?.status).toBe("pending");
});
it("a paid attempt with unpaid order remains unresolved", async () => {
  const { payment, ledger, fetch, order } = await created("human");
  fetch.mockResolvedValue(
    response(200, { ...answer, status: "paid", orderStatus: "awaiting_payment" }),
  );
  await expect(payment.status(order)).rejects.toThrow("Paid attempt");
  expect(ledger.orders[0]?.status).toBe("pending");
});
it("bounded status reads stop before transport when exhausted", async () => {
  const { payment, ledger, fetch, order } = await created();
  ledger.updatePayment({ statusReads: 50 });
  await expect(payment.status(order)).rejects.toThrow("bounded");
  expect(fetch).not.toHaveBeenCalled();
});
it.each(["browser", "direct"] as const)(
  "latches a %s payment 429 and blocks all later status transports",
  async (first) => {
    const { payment, fetch, order, route, stopped } = await created();
    const statusRoute = {
      ...route,
      request: () => ({
        method: () => "POST",
        postDataJSON: () => ({
          number: order.number,
          accessToken: order.access === "guest" ? order.accessToken : undefined,
          paymentId: payment.record.paymentId,
        }),
        headers: () => ({ "x-fluxkit-csrf": "1" }),
      }),
      fetch: vi.fn().mockResolvedValue(response(429)),
    };
    const statusURL = new URL(`${config.baseURL}/store/orders/payments/status`);
    fetch.mockResolvedValue(response(429));
    await expect(
      first === "browser"
        ? payment.browserStore(statusRoute as unknown as Route, statusURL)
        : payment.status(order),
    ).rejects.toThrow("rate limited");
    const browserCalls = statusRoute.fetch.mock.calls.length;
    const directCalls = fetch.mock.calls.length;
    await expect(payment.browserStore(statusRoute as unknown as Route, statusURL)).rejects.toThrow(
      "rate limited",
    );
    await expect(payment.status(order)).rejects.toThrow("rate limited");
    await expect(payment.unsignedWebhook()).rejects.toThrow("rate limited");
    expect(statusRoute.fetch).toHaveBeenCalledTimes(browserCalls);
    expect(fetch).toHaveBeenCalledTimes(directCalls);
    expect(stopped).toHaveBeenCalledOnce();
  },
);
it("a failed unsigned request is not resent and never forwards redirects", async () => {
  const { payment, fetch } = await created();
  fetch.mockResolvedValue(response(302, undefined, "https://evil.invalid/"));
  await expect(payment.unsignedWebhook()).rejects.toThrow("401");
  await expect(payment.unsignedWebhook()).rejects.toThrow("budget");
  expect(fetch).toHaveBeenCalledTimes(1);
});
it("automatic guest cancellation records residual remote-invalidation uncertainty", async () => {
  const { payment, ledger, fetch, order } = await created();
  fetch
    .mockResolvedValueOnce(response(200, { status: "awaiting_payment" }))
    .mockResolvedValueOnce(response(200))
    .mockResolvedValueOnce(response(200, { status: "cancelled" }));
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    await cancelOrder(ledger, config.baseURL, order, { fetch } as unknown as APIRequestContext);
  } finally {
    stdout.mockRestore();
  }
  expect(payment.record.residual).toBe("local_invalidation_job_pending_remote_confirmation");
  expect(payment.record.state).toBe("waiting");
  expect(ledger.orders[0]?.status).toBe("cancelled");
});
