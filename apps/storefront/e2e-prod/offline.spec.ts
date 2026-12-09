import { runInNewContext } from "node:vm";
import { type BrowserContext, type Page, type Response, type Route } from "@playwright/test";
import { describe, expect, it, vi } from "vitest";
import type { RequestOptions } from "./support/api.ts";
import { SmokeFixture } from "./support/fixtures.ts";
import { captureScriptBodies, settleScriptBodies } from "./support/public-html.ts";
import { requestSummary, runtime } from "./support/runtime.ts";

// Browser/HTTP boundaries and the durable ledger are mocked; no disk or HTTP writes occur.
vi.mock("./support/ledger.ts", async (original) => ({
  ...(await original<typeof import("./support/ledger.ts")>()),
  Ledger: vi.fn(function () {
    return { accounts: [], checkoutRequest: vi.fn() };
  }),
}));

const config = { baseURL: "https://smoke.invalid", emailTemplate: "qa+{tag}@example.com" };

function harness() {
  const context = {
    request: { fetch: vi.fn().mockResolvedValue({ status: () => 200 }) },
    addInitScript: vi.fn(),
    route: vi.fn(),
    routeWebSocket: vi.fn(),
  };
  const smoke = new SmokeFixture(context as unknown as BrowserContext, config, "offline-run");
  return { context, smoke };
}

function browserRoute(path: string, method = "GET", status = 200) {
  return {
    request: () => ({
      method: () => method,
      url: () => new URL(path, config.baseURL).href,
      headers: () => ({}),
      failure: () => null,
      postData: () => null,
    }),
    abort: vi.fn(),
    fetch: vi.fn().mockResolvedValue({ status: () => status }),
    fulfill: vi.fn(),
  };
}

async function dispatch(
  smoke: SmokeFixture,
  context: ReturnType<typeof harness>["context"],
  route: ReturnType<typeof browserRoute>,
) {
  await smoke.install();
  const handle = context.route.mock.calls[0]?.[1] as (route: Route) => Promise<void>;
  await handle(route as unknown as Route);
}

describe("offline smoke fixture regressions", () => {
  it("sets the demo seen flag before registering page requests", async () => {
    const { context, smoke } = harness();
    await smoke.install();
    expect(context.addInitScript).toHaveBeenCalledOnce();
    expect(context.addInitScript.mock.invocationCallOrder[0]).toBeLessThan(
      context.route.mock.invocationCallOrder[0] ?? 0,
    );
    const [script, origin] = context.addInitScript.mock.calls[0] as [
      (origin: string) => void,
      string,
    ];
    const setItem = vi.fn();
    runInNewContext(`(${script.toString()})(origin)`, {
      origin,
      window: { location: { origin }, localStorage: { setItem } },
    });
    expect(setItem).toHaveBeenCalledExactlyOnceWith("fluxkit_demo_notice_seen", "true");
    setItem.mockClear();
    runInNewContext(`(${script.toString()})(origin)`, {
      origin,
      window: { location: { origin: "https://foreign.invalid" }, localStorage: { setItem } },
    });
    expect(setItem).not.toHaveBeenCalled();
  });

  it("leaves storage untouched for the fresh-visitor scenario", async () => {
    const { context, smoke } = harness();
    await smoke.install({ demoNoticeSeen: false });
    expect(context.addInitScript).not.toHaveBeenCalled();
    expect(context.route).toHaveBeenCalledOnce();
  });

  it("identifies a blocked agency request without leaking query, credentials or path secrets", async () => {
    const { context, smoke } = harness();
    await smoke.install();
    const route = {
      request: () => ({
        method: () => "GET",
        url: () => "https://user:password@agency.invalid/private-token?email=private@example.com",
      }),
      abort: vi.fn(),
      fetch: vi.fn(),
    };
    const handle = context.route.mock.calls[0]?.[1] as (route: Route) => Promise<void>;
    await handle(route as unknown as Route);
    expect(route.abort).toHaveBeenCalledExactlyOnceWith("blockedbyclient");
    expect(route.fetch).not.toHaveBeenCalled();
    expect(() => smoke.assertNoEgress()).toThrow("GET https://agency.invalid /[redacted]");
    try {
      smoke.assertNoEgress();
    } catch (error) {
      expect(String(error)).not.toMatch(/private-token|private@example|password|email=/);
    }
  });

  it.each([
    "/admin/integrations/private-token?secret=hidden",
    "/admin-ui/private-token",
    "/en/account/reset-password?token=hidden",
    "/en/reset-password-link?token=hidden",
    "/en/verify-email-link?token=hidden",
    "/store/account/password-reset/confirm?token=hidden",
    "/store/account/verify-email?token=hidden",
    "https://agency.invalid/uk?email=private@example.com",
    "https://assets.invalid/picture-private-token.png",
  ])("blocks a forbidden browser request before transport (%s)", async (path) => {
    const { context, smoke } = harness();
    const route = browserRoute(path);
    await dispatch(smoke, context, route);
    expect(route.fetch).not.toHaveBeenCalled();
    expect(route.abort).toHaveBeenCalledOnce();
    expect(() => smoke.assertNoEgress()).toThrow(requestSummary("GET", config.baseURL, path));
  });

  it.each([
    "/store/orders/payments",
    "/store/orders/payments/status",
    "/store/orders/payments/handoff",
    "/store/account/orders/private-token/payments",
    "/store/account/orders/private-token/payments/private-token",
    "/en/payment/handoff",
    "/en/payment/return",
    "/webhooks/payments/provider",
  ])("intentionally aborts a payment attempt, including automatic invoices (%s)", async (path) => {
    const { context, smoke } = harness();
    const route = browserRoute(path, "POST");
    await dispatch(smoke, context, route);
    expect(route.abort).toHaveBeenCalledOnce();
    expect(route.fetch).not.toHaveBeenCalled();
    expect(() => smoke.assertNoEgress()).not.toThrow();
  });

  it("reports redirects without forwarding or logging the redirect destination", async () => {
    const { context, smoke } = harness();
    const route = browserRoute("/uk/search?q=private@example.com", "GET", 302);
    await dispatch(smoke, context, route);
    expect(route.fetch).toHaveBeenCalledWith({ maxRedirects: 0, maxRetries: 0, timeout: 30_000 });
    expect(route.fulfill).not.toHaveBeenCalled();
    expect(() => smoke.assertNoEgress()).toThrow("GET https://smoke.invalid /uk/search");
  });

  it.each([
    "https://assets.invalid/private-token.png?secret=hidden",
    "/store/orders/payments/status?token=hidden",
    "/admin/private-token",
  ])("rejects unsafe image optimizer sources (%s)", async (source) => {
    const { context, smoke } = harness();
    const route = browserRoute(`/_next/image?url=${encodeURIComponent(source)}&w=100&q=80`);
    await dispatch(smoke, context, route);
    expect(route.fetch).not.toHaveBeenCalled();
    expect(() => smoke.assertNoEgress()).toThrow("GET https://smoke.invalid /_next/image");
    expect(() => smoke.assertNoEgress()).toThrow(requestSummary("GET", config.baseURL, source));
  });

  it.each(["/uk/search?q=coffee", "/_next/static/chunks/app.js", "/media/demo.png"])(
    "keeps ordinary same-origin reads available (%s)",
    async (path) => {
      const { context, smoke } = harness();
      const route = browserRoute(path);
      await dispatch(smoke, context, route);
      expect(route.fetch).toHaveBeenCalledOnce();
      expect(route.fulfill).toHaveBeenCalledOnce();
      expect(() => smoke.assertNoEgress()).not.toThrow();
    },
  );

  it("reports CSRF rejection without a request body or transport", async () => {
    const { context, smoke } = harness();
    const route = browserRoute("/store/cart/items/private-token?secret=hidden", "PATCH");
    await dispatch(smoke, context, route);
    expect(route.fetch).not.toHaveBeenCalled();
    expect(() => smoke.assertNoEgress()).toThrow(
      "PATCH https://smoke.invalid /store/cart/items/[redacted]",
    );
  });

  it("reports transport and closed-route failures without raw exception details", async () => {
    const { context, smoke } = harness();
    const route = browserRoute("/store/products/private-token?email=private@example.com");
    route.fetch.mockRejectedValue(new Error("private-token private@example.com secret=hidden"));
    route.abort.mockRejectedValue(new Error("private-token"));
    await dispatch(smoke, context, route);
    expect(() => smoke.assertNoEgress()).toThrow(
      "GET https://smoke.invalid /store/products/[redacted]",
    );
    expect(() => smoke.assertNoEgress()).not.toThrow(/private-token|private@example|secret=hidden/);
  });

  it("identifies blocked WebSockets without retaining their token", async () => {
    const { context, smoke } = harness();
    await smoke.install();
    const handle = context.routeWebSocket.mock.calls[0]?.[1] as (socket: {
      url(): string;
      close(): void;
    }) => void;
    const close = vi.fn();
    handle({ url: () => "wss://smoke.invalid/private-token?token=hidden", close });
    expect(close).toHaveBeenCalledOnce();
    expect(() => smoke.assertNoEgress()).toThrow("GET wss://smoke.invalid /[redacted]");
  });
});

describe("offline API guard regressions", () => {
  it.each([
    ["https://other.invalid/private-token?email=private@example.com", {}],
    ["/store/orders/payments/status?token=hidden", {}],
    ["/store/account/orders/private-token/payments/private-token", {}],
    ["/store/account/verify-email", {}],
    ["/store/account/password-reset/confirm", {}],
    ["/admin/private-token", {}],
    ["/store/config", { method: "TRACE" }],
    ["/store/config", { headers: { authorization: "private-token" } }],
    ["/store/account/register", { method: "POST", data: { email: "private@example.com" } }],
  ])("rejects unsafe API calls before transport (%s)", async (path, options: RequestOptions) => {
    const { context, smoke } = harness();
    const attempt = smoke.api.fetch(path, options);
    await expect(attempt).rejects.toThrow(
      requestSummary(options.method ?? "GET", config.baseURL, path),
    );
    await expect(attempt).rejects.not.toThrow(/private-token|private@example|secret=hidden/);
    expect(context.request.fetch).not.toHaveBeenCalled();
  });

  it("retains CSRF, cookie jar transport, redirect refusal and zero retry on approved writes", async () => {
    const { context, smoke } = harness();
    await smoke.api.fetch("/store/cart/items", { method: "POST", data: { quantity: 1 } });
    expect(context.request.fetch).toHaveBeenCalledExactlyOnceWith(
      "https://smoke.invalid/store/cart/items",
      expect.objectContaining({
        method: "POST",
        headers: { "X-Fluxkit-CSRF": "1" },
        maxRedirects: 0,
        maxRetries: 0,
      }),
    );
  });

  it("refuses exhausted discovery budgets before transport", async () => {
    const { context, smoke } = harness();
    vi.spyOn(smoke.ledger, "checkoutRequest").mockImplementation(() => {
      throw new Error("Budget exhausted");
    });
    await expect(
      smoke.api.fetch("/store/checkout/payment-methods", { method: "POST", data: {} }),
    ).rejects.toThrow("POST https://smoke.invalid /store/checkout/payment-methods");
    expect(context.request.fetch).not.toHaveBeenCalled();
  });

  it.each(["transport", "redirect", "json"])("sanitizes API %s failures", async (mode) => {
    const { context, smoke } = harness();
    if (mode === "transport")
      context.request.fetch.mockRejectedValue(new Error("private-token private@example.com"));
    else
      context.request.fetch.mockResolvedValue({
        status: () => (mode === "redirect" ? 302 : 200),
        ok: () => true,
        json: () => {
          throw new Error("private-token private@example.com");
        },
      });
    const attempt = smoke.api.json("/store/products/private-token?token=hidden");
    await expect(attempt).rejects.toThrow("GET https://smoke.invalid /store/products/[redacted]");
    await expect(attempt).rejects.not.toThrow(/private-token|private@example|token=hidden/);
  });
});

describe("safe diagnostics and runtime", () => {
  it.each([
    ["GET", "/", "GET https://smoke.invalid /"],
    ["TRACE", "/store/config?token=hidden", "TRACE https://smoke.invalid /store/config"],
    [
      "POST",
      "/store/cart/items/private@example.com?token=hidden",
      "POST https://smoke.invalid /store/cart/items/[redacted]",
    ],
    ["GET", "/uk/order/private-token#t=hidden", "GET https://smoke.invalid /uk/order/[redacted]"],
    [
      "GET",
      "/store/products/private%40example.com",
      "GET https://smoke.invalid /store/products/[redacted]",
    ],
    [
      "GET",
      "https://user:password@agency.invalid/uk?email=private@example.com#hidden",
      "GET https://agency.invalid /uk",
    ],
    ["GET", "/unknown/private-token", "GET https://smoke.invalid /[redacted]"],
    ["GET", "https://[invalid", "GET [invalid-origin] /[redacted]"],
  ])("prints only method, origin and sanitized pathname", (method, path, expected) => {
    expect(requestSummary(method, config.baseURL, path)).toBe(expected);
  });

  it("accepts the documented example.com tagged alias", () => {
    vi.stubEnv("PROD_SMOKE_BASE_URL", config.baseURL);
    vi.stubEnv("PROD_SMOKE_EMAIL_TEMPLATE", config.emailTemplate);
    try {
      expect(runtime()).toEqual(config);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("guarded script response capture", () => {
  it("starts reading each real script body before a later document can invalidate its handle", async () => {
    let responseListener: ((response: Response) => void) | undefined;
    const page = {
      on: vi.fn((event: string, listener: (response: Response) => void) => {
        expect(event).toBe("response");
        responseListener = listener;
      }),
    };
    const scripts = captureScriptBodies(page as unknown as Page);
    const text = vi.fn().mockResolvedValue("real loaded bundle /store/cart/coupon");
    const response = {
      request: () => ({ resourceType: () => "script" }),
      url: () => "https://smoke.invalid/_next/static/chunks/cart.js",
      text,
    };
    if (responseListener === undefined) throw new Error("Missing response listener");
    responseListener(response as unknown as Response);
    expect(text).toHaveBeenCalledOnce();
    text.mockRejectedValue(new Error("A later navigation invalidates this response handle"));
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.url).toBe(response.url());
    await expect(scripts[0]?.body).resolves.toEqual({
      ok: true,
      text: "real loaded bundle /store/cart/coupon",
    });
  });

  it("retains an explicit failed result when an actual bundle body cannot be read", async () => {
    let responseListener: ((response: Response) => void) | undefined;
    const scripts = captureScriptBodies({
      on: (_event: string, listener: (response: Response) => void) => {
        responseListener = listener;
      },
    } as unknown as Page);
    if (responseListener === undefined) throw new Error("Missing response listener");
    responseListener({
      request: () => ({ resourceType: () => "script" }),
      url: () => "https://smoke.invalid/_next/static/chunks/cart.js",
      text: () => Promise.reject(new Error("Body unavailable")),
    } as unknown as Response);
    await expect(scripts[0]?.body).resolves.toEqual({ ok: false });
  });
});

describe("script capture settling", () => {
  it("waits for a response appended while the previous body is being read", async () => {
    let resolveFirst: (body: { ok: true; text: string }) => void = () => undefined;
    let resolveSecond: (body: { ok: true; text: string }) => void = () => undefined;
    const first = new Promise<{ ok: true; text: string }>((resolve) => {
      resolveFirst = resolve;
    });
    const second = new Promise<{ ok: true; text: string }>((resolve) => {
      resolveSecond = resolve;
    });
    const scripts = [{ url: "first.js", body: first }];
    let settled = false;
    const completion = settleScriptBodies(scripts).then(() => {
      settled = true;
    });
    scripts.push({ url: "second.js", body: second });
    resolveFirst({ ok: true, text: "first" });
    await first;
    await Promise.resolve();
    expect(settled).toBe(false);
    resolveSecond({ ok: true, text: "second" });
    await completion;
    expect(settled).toBe(true);
  });
});
