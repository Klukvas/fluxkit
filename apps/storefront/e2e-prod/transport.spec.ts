import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { APIRequestContext, BrowserContext, FullConfig, Route } from "@playwright/test";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { Ledger } from "./support/ledger.ts";
import { SafeStoreApi } from "./support/api.ts";
import { SmokeFixture } from "./support/fixtures.ts";
import { cleanupLedger } from "./support/cleanup.ts";
import { ledgerRoot } from "./support/runtime.ts";
import ProductionReporter, { safeFailureSummary } from "./reporter.ts";
import type { TestCase, TestResult } from "@playwright/test/reporter";
import printBudget from "./budget.ts";

vi.mock("./support/runtime.ts", async (original) => ({
  ...(await original<typeof import("./support/runtime.ts")>()),
  ledgerRoot: mkdtempSync(join(tmpdir(), "fluxkit-transport-ledger-")),
}));
afterAll(() => rmSync(ledgerRoot, { recursive: true }));
afterEach(() => vi.restoreAllMocks());
const config = { baseURL: "https://smoke.invalid", emailTemplate: "qa+{tag}@example.com" };
const response = (status: number, body?: unknown) => ({
  status: () => status,
  headers: () => ({}),
  json: () => body,
});

async function imageTransport() {
  const context = { route: vi.fn(), routeWebSocket: vi.fn(), request: {}, pages: () => [] };
  const fixture = new SmokeFixture(
    context as unknown as BrowserContext,
    config,
    `offline-${randomUUID()}`,
  );
  await fixture.install({ demoNoticeSeen: false });
  const handle = context.route.mock.calls[0]?.[1] as (route: Route) => Promise<void>;
  const route = {
    request: () => ({
      method: () => "GET",
      url: () => `${config.baseURL}/_next/image?url=/media/example.webp&w=256&q=75`,
      resourceType: () => "image",
      failure: vi.fn((): { errorText: string } | null => null),
    }),
    fetch: vi.fn().mockResolvedValue(response(200)),
    fulfill: vi.fn(),
    abort: vi.fn(),
  };
  // A request is stable across fetch, delivery and abort; cancellation is read before our own abort.
  const request = route.request();
  route.request = () => request;
  return { fixture, handle, route, request };
}

async function staticTransport(method = "GET", path = "/_next/static/chunks/app-abc123.js") {
  const harness = await imageTransport();
  harness.request.method = () => method;
  harness.request.url = () => `${config.baseURL}${path}`;
  harness.request.resourceType = () => "script";
  return harness;
}

async function documentTransport(path = "/uk") {
  const harness = await staticTransport("GET", path);
  const frame = { page: () => ({ mainFrame: () => frame }) };
  const request = {
    ...harness.request,
    resourceType: () => "document",
    isNavigationRequest: () => true,
    postDataBuffer: (): Buffer | null => null,
    headers: vi.fn(() => ({ "x-fluxkit-csrf": "1" })),
    postData: vi.fn(() => null),
    frame: () => frame,
  };
  harness.route.request = () => request;
  return { ...harness, request };
}

it.each(["cod", "monobank"] as const)(
  "refuses a specialized %s checkout with a different actual method before placement",
  async (requiredPaymentMethod) => {
    const { fixture, handle, route, request } = await imageTransport();
    request.method = () => "POST";
    request.url = () => `${config.baseURL}/store/checkout`;
    route.request = () => ({
      ...request,
      headers: () => ({ "x-fluxkit-csrf": "1" }),
      postData: () => "{}",
      postDataJSON: () => ({ paymentMethod: requiredPaymentMethod === "cod" ? "monobank" : "cod" }),
    });
    await expect(
      fixture.captureCheckout(
        async () => {
          await handle(route as unknown as Route);
          throw new Error("Stopped after guarded refusal");
        },
        { requiredPaymentMethod },
      ),
    ).rejects.toThrow("Stopped after guarded refusal");
    expect(route.fetch).not.toHaveBeenCalled();
    expect(fixture.ledger.checkouts).toHaveLength(0);
    expect(route.abort).toHaveBeenCalledOnce();
  },
);

it.each(["read ECONNRESET", "write EPIPE", "socket hang up"])(
  "retries a public main-frame document once after %s",
  async (diagnostic) => {
    const { fixture, handle, route } = await documentTransport();
    route.fetch.mockRejectedValueOnce(new Error(`route.fetch: ${diagnostic}`));
    await handle(route as unknown as Route);
    expect(route.fetch).toHaveBeenCalledTimes(2);
    for (const [options] of route.fetch.mock.calls)
      expect(options).toEqual({ maxRedirects: 0, maxRetries: 0, timeout: 30_000 });
    expect(route.fulfill).toHaveBeenCalledOnce();
    expect(route.abort).not.toHaveBeenCalled();
    expect(() => fixture.assertNoEgress()).not.toThrow();
  },
);

it.each(["uk", "en"])("retries only the audited public document routes in %s", async (locale) => {
  for (const path of [
    "",
    "p/test-product",
    "cart",
    "checkout",
    "account/login",
    "account/register",
    "legal/privacy",
    "legal/terms",
    "legal/cookies",
    "delivery-and-payment",
    "returns",
    "faq",
    "about",
    "size-guide",
    "contacts",
  ]) {
    const { fixture, handle, route } = await documentTransport(
      `/${locale}${path ? `/${path}` : ""}`,
    );
    route.fetch.mockRejectedValueOnce(new Error("socket hang up"));
    await handle(route as unknown as Route);
    expect(route.fetch, path).toHaveBeenCalledTimes(2);
    expect(route.fulfill, path).toHaveBeenCalledOnce();
    expect(() => fixture.assertNoEgress()).not.toThrow();
  }
});

it.each([
  ["/uk/catalog", 1],
  ["/uk/c/coffee", 1],
  ["/uk/search", 1],
  ["/store", 1],
  ["/store/cart", 1],
  ["/store/account/me", 1],
  ["/store/checkout", 1],
  ["/api/catalog", 1],
  ["/uk/api/catalog", 1],
  ["/admin", 0],
  ["/en/admin", 1],
  ["/uk/account/forgot-password", 1],
  ["/uk/account/reset-password", 0],
  ["/uk/account/verify-email", 0],
  ["/store/account/password-reset/confirm", 0],
  ["/uk/account", 1],
  ["/uk/account/orders", 1],
  ["/uk/account/orders/test-order", 1],
  ["/uk/order/test-order", 1],
  ["/uk/invoice/test-invoice", 0],
  ["/uk/payment/return", 0],
  ["/uk/payment/handoff", 0],
  ["/store/orders/payments/status", 0],
  ["/_next/image?url=/media/test.webp", 1],
  ["/uk?token=private-token", 1],
  ["/uk/cart?key=private-key", 1],
  ["/uk/checkout?email=private-email", 1],
  ["/uk/account/login?next=/uk/account", 1],
  ["/uk/p/test-product?opt.size=small", 1],
  ["/uk/search?q=coffee", 1],
  ["/uk/unknown", 1],
  ["/fr", 1],
  ["/uk/p/test-product/extra", 1],
  ["/uk/p/Bad-Slug", 1],
  ["/uk/p/test%2Fproduct", 0],
])("never retries an excluded document URL %s", async (path, attempts) => {
  const { handle, route } = await documentTransport(path);
  route.fetch.mockRejectedValue(new Error("socket hang up"));
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledTimes(attempts);
  expect(route.fulfill).not.toHaveBeenCalled();
});

it.each([
  "fetch",
  "iframe",
  "script",
  "body",
  "empty body",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
  "unknown frame",
])("never retries document traffic with excluded metadata (%s)", async (kind) => {
  const { fixture, handle, route, request } = await documentTransport();
  if (kind === "fetch") request.isNavigationRequest = () => false;
  if (kind === "script") request.resourceType = () => "script";
  if (kind === "iframe") request.frame = () => ({ page: () => ({ mainFrame: request.frame }) });
  if (kind === "body" || kind === "empty body")
    request.postDataBuffer = () => Buffer.from(kind === "body" ? "private-body" : "");
  const write = ["POST", "PUT", "PATCH", "DELETE"].includes(kind);
  if (write || kind === "HEAD" || kind === "OPTIONS") request.method = () => kind;
  if (kind === "unknown frame")
    request.frame = () => {
      throw new Error("Frame unavailable");
    };
  route.fetch.mockRejectedValue(new Error("route.fetch: read ECONNRESET"));
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledTimes(write ? 0 : 1);
  expect(route.fulfill).not.toHaveBeenCalled();
  expect(() => fixture.assertNoEgress()).toThrow("1 guarded requests failed");
  if (write) {
    expect(request.headers).toHaveBeenCalledOnce();
    expect(request.postData).toHaveBeenCalledOnce();
  }
  if (kind === "unknown frame")
    expect(() => fixture.assertNoEgress()).toThrow("Transport failure class: ECONNRESET.");
});

it("stops after the second public document failure with sanitized diagnostics", async () => {
  const { fixture, handle, route } = await documentTransport("/uk/p/test-product");
  route.fetch.mockRejectedValue(new Error("route.fetch: write EPIPE private-body-secret"));
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledTimes(2);
  expect(route.abort).toHaveBeenCalledExactlyOnceWith("blockedbyclient");
  expect(route.fulfill).not.toHaveBeenCalled();
  expect(() => fixture.assertNoEgress()).toThrow("Transport failure class: EPIPE.");
  expect(() => fixture.assertNoEgress()).not.toThrow("private-body-secret");
  expect(() => fixture.assertNoEgress()).not.toThrow("test-product");
});

it.each([
  "connect ECONNREFUSED",
  "read ETIMEDOUT",
  "Timeout 30000ms exceeded.",
  "getaddrinfo ENOTFOUND smoke.invalid",
  "certificate has expired",
  "aborted",
  "arbitrary error\nCall log:\n  - url: ECONNRESET",
  "read ECONNRESET\nCall log:\n  - ← 200 OK",
  "write EPIPE\nCall log:\n← 200 OK",
  "socket hang up\nCall log:\n  - ← 503 Service Unavailable",
])("never retries an excluded document failure %s", async (diagnostic) => {
  const { fixture, handle, route } = await documentTransport();
  route.fetch.mockRejectedValue(new Error(`route.fetch: ${diagnostic}`));
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledOnce();
  expect(() => fixture.assertNoEgress()).toThrow("1 guarded requests failed");
});

it.each([302, 429, 500, 502, 503])("never retries document HTTP %s", async (status) => {
  const { handle, route } = await documentTransport();
  route.fetch.mockResolvedValue(response(status));
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledOnce();
});

it("does not retry a document delivery failure after fetch succeeded", async () => {
  const { fixture, handle, route } = await documentTransport();
  route.fulfill.mockRejectedValue(new Error("socket hang up"));
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledOnce();
  expect(() => fixture.assertNoEgress()).toThrow("1 guarded requests failed");
});

it("blocks a redirect returned by the additional document attempt", async () => {
  const { fixture, handle, route } = await documentTransport();
  route.fetch.mockRejectedValueOnce(new Error("socket hang up")).mockResolvedValue(response(302));
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledTimes(2);
  expect(route.fulfill).not.toHaveBeenCalled();
  expect(() => fixture.assertNoEgress()).toThrow("Redirect blocked before browser follow");
});

it.each([
  "https://foreign.invalid/uk",
  `${config.baseURL}/admin`,
  `${config.baseURL}/uk/payment/handoff`,
])("rechecks the guard before the additional document attempt (%s)", async (url) => {
  const { handle, route, request } = await documentTransport();
  route.fetch.mockImplementationOnce(() => {
    request.url = () => url;
    return Promise.reject(new Error("socket hang up"));
  });
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledOnce();
  expect(route.fulfill).not.toHaveBeenCalled();
  expect(route.abort).toHaveBeenCalledOnce();
});

it.each([
  ["GET", "route.fetch: read ECONNRESET"],
  ["HEAD", "route.fetch: write EPIPE"],
  ["GET", "route.fetch: socket hang up\nCall log:\n  - → GET https://smoke.invalid/secret"],
])("retries a pre-response immutable static %s once after %s", async (method, message) => {
  const { fixture, handle, route } = await staticTransport(method);
  route.fetch.mockRejectedValueOnce(new Error(message));
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledTimes(2);
  for (const [options] of route.fetch.mock.calls)
    expect(options).toEqual({ maxRedirects: 0, maxRetries: 0, timeout: 30_000 });
  expect(route.fulfill).toHaveBeenCalledOnce();
  expect(route.abort).not.toHaveBeenCalled();
  expect(() => fixture.assertNoEgress()).not.toThrow();
});

it("fails after the second static transport failure and records only its safe class", async () => {
  const { fixture, handle, route } = await staticTransport();
  route.fetch.mockRejectedValue(new Error("route.fetch: read ECONNRESET private-query-secret"));
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledTimes(2);
  expect(route.fulfill).not.toHaveBeenCalled();
  expect(route.abort).toHaveBeenCalledExactlyOnceWith("blockedbyclient");
  expect(() => fixture.assertNoEgress()).toThrow("Transport failure class: ECONNRESET.");
  expect(() => fixture.assertNoEgress()).not.toThrow("private-query-secret");
});

it.each([
  "/uk/catalog",
  "/store/cart",
  "/store/account/me",
  "/store/checkout",
  "/api/catalog",
  "/_next/image?url=/media/example.webp&w=256&q=75",
  "/_next/static",
  "/_next/static/",
  "/_next/staticity/chunk.js",
  "/_next/static/chunk.js?foo=bar",
])("does not retry a non-static GET (%s)", async (path) => {
  const { fixture, handle, route } = await staticTransport("GET", path);
  route.fetch.mockRejectedValue(new Error("route.fetch: socket hang up"));
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledOnce();
  expect(() => fixture.assertNoEgress()).toThrow("1 guarded requests failed");
});

it("does not retry an approved POST", async () => {
  const { fixture, handle, route, request } = await staticTransport();
  route.request = () => ({
    ...request,
    method: () => "POST",
    url: () => `${config.baseURL}/store/cart/acknowledge`,
    headers: () => ({ "x-fluxkit-csrf": "1" }),
    postData: () => null,
  });
  route.fetch.mockRejectedValue(new Error("route.fetch: read ECONNRESET"));
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledOnce();
  expect(() => fixture.assertNoEgress()).toThrow("1 guarded requests failed");
});

it.each(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])(
  "never retries static traffic with method %s",
  async (method) => {
    const { fixture, handle, route, request } = await staticTransport(method);
    route.request = () => ({
      ...request,
      headers: () => ({ "x-fluxkit-csrf": "1" }),
      postData: () => null,
    });
    route.fetch.mockRejectedValue(new Error("route.fetch: read ECONNRESET"));
    await handle(route as unknown as Route);
    expect(route.fetch.mock.calls.length).toBeLessThanOrEqual(1);
    expect(() => fixture.assertNoEgress()).toThrow("1 guarded requests failed");
  },
);

it.each([
  "route.fetch: connect ECONNREFUSED 127.0.0.1:443",
  "route.fetch: read ETIMEDOUT",
  "route.fetch: Timeout 30000ms exceeded.",
  "route.fetch: getaddrinfo ENOTFOUND smoke.invalid",
  "route.fetch: certificate has expired",
  "route.fetch: aborted",
  "route.fetch: arbitrary error\nCall log:\n  - url: ECONNRESET",
  "route.fetch: read ECONNRESET\nCall log:\n  - ← 200 OK\n  - private-header: secret",
  "route.fetch: write EPIPE\nCall log:\n← 200 OK",
  "route.fetch: socket hang up\nCall log:\n  - ← 503 Service Unavailable",
])("never retries excluded static failure %s", async (message) => {
  const { fixture, handle, route } = await staticTransport();
  route.fetch.mockRejectedValue(new Error(message));
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledOnce();
  expect(() => fixture.assertNoEgress()).toThrow("1 guarded requests failed");
});

it.each([429, 500, 502, 503])("never retries static HTTP %s", async (status) => {
  const { fixture, handle, route } = await staticTransport();
  route.fetch.mockResolvedValue(response(status));
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledOnce();
  if (status !== 429) expect(() => fixture.assertNoEgress()).not.toThrow();
});

it("does not retry static delivery failures after fetch succeeded", async () => {
  const { fixture, handle, route } = await staticTransport();
  route.fulfill.mockRejectedValue(new Error("socket hang up"));
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledOnce();
  expect(() => fixture.assertNoEgress()).toThrow("1 guarded requests failed");
});

it("retains redirect refusal on the retried static fetch", async () => {
  const { fixture, handle, route } = await staticTransport();
  route.fetch.mockRejectedValueOnce(new Error("socket hang up")).mockResolvedValue(response(302));
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledTimes(2);
  expect(route.fulfill).not.toHaveBeenCalled();
  expect(() => fixture.assertNoEgress()).toThrow("Redirect blocked before browser follow");
});

it("rechecks the origin before a second static attempt", async () => {
  const { fixture, handle, route, request } = await staticTransport();
  route.fetch.mockImplementationOnce(() => {
    request.url = () => "https://foreign.invalid/_next/static/chunk.js?private=secret";
    return Promise.reject(new Error("socket hang up"));
  });
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledOnce();
  expect(() => fixture.assertNoEgress()).toThrow("Foreign or unsafe URL blocked");
});

it.each(["/admin", "/store/orders/payments/status", "/_next/image?url=/admin"])(
  "rechecks protected routes before a second static attempt (%s)",
  async (path) => {
    const { fixture, handle, route, request } = await staticTransport();
    route.fetch.mockImplementationOnce(() => {
      request.url = () => `${config.baseURL}${path}`;
      return Promise.reject(new Error("socket hang up"));
    });
    await handle(route as unknown as Route);
    expect(route.fetch).toHaveBeenCalledOnce();
    expect(route.abort).toHaveBeenCalledOnce();
    expect(route.fulfill).not.toHaveBeenCalled();
    if (path !== "/store/orders/payments/status")
      expect(() => fixture.assertNoEgress()).toThrow("forbidden requests blocked");
  },
);

it("keeps queries and raw transport context out of private guard diagnostics", async () => {
  const { fixture, handle, route } = await staticTransport(
    "GET",
    "/_next/static/private.js?token=private-token",
  );
  route.fetch.mockRejectedValue(
    new Error(
      "route.fetch: write EPIPE\nCall log:\n  - Authorization: private-header\n  - body: private-body",
    ),
  );
  await handle(route as unknown as Route);
  let message = "";
  try {
    fixture.assertNoEgress();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    message = error.message;
  }
  expect(message).toContain("Transport failure class: EPIPE.");
  for (const value of ["private.js", "private-token", "private-header", "private-body", "Call log"])
    expect(message).not.toContain(value);
  expect(safeFailureSummary({ message })).toBe(
    "network guard: 0 blocked, 1 failed; transport=EPIPE",
  );
});

it.each(["net::ERR_ABORTED", "cancelled", "Load request cancelled"])(
  "ignores a browser-cancelled vetted image delivery (%s)",
  async (errorText) => {
    const { fixture, handle, route, request } = await imageTransport();
    request.failure.mockReturnValue({ errorText });
    route.fulfill.mockRejectedValue(new Error("Image delivery was cancelled"));
    await handle(route as unknown as Route);
    expect(route.fetch).toHaveBeenCalledExactlyOnceWith({
      maxRedirects: 0,
      maxRetries: 0,
      timeout: 30_000,
    });
    expect(route.abort).not.toHaveBeenCalled();
    expect(() => fixture.assertNoEgress()).not.toThrow();
  },
);

it.each([null, "Blocked by Web Inspector", "net::ERR_ABORTED", "cancelled"])(
  "keeps an image transport timeout failing despite browser failure %s",
  async (errorText) => {
    const { fixture, handle, route, request } = await imageTransport();
    request.failure.mockReturnValue(errorText ? { errorText } : null);
    route.fetch.mockRejectedValue(new Error("route.fetch: read ETIMEDOUT"));
    await handle(route as unknown as Route);
    expect(route.fetch).toHaveBeenCalledOnce();
    expect(route.fulfill).not.toHaveBeenCalled();
    expect(route.abort).toHaveBeenCalledExactlyOnceWith("blockedbyclient");
    expect(() => fixture.assertNoEgress()).toThrow(
      "Image transport timed out; no retry was attempted.",
    );
  },
);

it("preserves image timeout guidance for write ETIMEDOUT", async () => {
  const { fixture, handle, route } = await imageTransport();
  route.fetch.mockRejectedValue(new Error("route.fetch: write ETIMEDOUT"));
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledOnce();
  expect(() => fixture.assertNoEgress()).toThrow(
    "Image transport timed out; no retry was attempted.",
  );
});

it.each(["net::ERR_ABORTED", "cancelled"])(
  "ignores a vetted image cancelled before delivery when the browser target closed (%s)",
  async (errorText) => {
    const { fixture, handle, route, request } = await imageTransport();
    request.failure.mockReturnValue({ errorText });
    route.fetch.mockRejectedValue(
      new Error("route.fetch: Target page, context or browser has been closed"),
    );
    await handle(route as unknown as Route);
    expect(route.fulfill).not.toHaveBeenCalled();
    expect(route.abort).not.toHaveBeenCalled();
    expect(() => fixture.assertNoEgress()).not.toThrow();
  },
);

it("keeps a cancelled write failing after successful transport", async () => {
  const { fixture, handle, route, request } = await imageTransport();
  route.request = () => ({
    ...request,
    method: () => "POST",
    url: () => `${config.baseURL}/store/cart/acknowledge`,
    headers: () => ({ "x-fluxkit-csrf": "1" }),
    postData: () => null,
  });
  request.failure.mockReturnValue({ errorText: "cancelled" });
  route.fulfill.mockRejectedValue(new Error("Target page, context or browser has been closed"));
  await handle(route as unknown as Route);
  expect(route.fetch).toHaveBeenCalledOnce();
  expect(() => fixture.assertNoEgress()).toThrow("1 guarded requests failed");
});

it("keeps socket failures and unproven delivery cancellation visible", async () => {
  for (const [phase, errorText] of [
    ["fetch", null],
    ["fetch", "cancelled"],
    ["fulfill", null],
    ["fulfill", "Blocked by Web Inspector"],
  ] as const) {
    const { fixture, handle, route, request } = await imageTransport();
    request.failure.mockReturnValue(errorText ? { errorText } : null);
    route[phase].mockRejectedValue(new Error("socket hang up"));
    await handle(route as unknown as Route);
    expect(() => fixture.assertNoEgress()).toThrow("1 guarded requests failed");
  }
});

it("does not reinterpret its own image abort as an independent browser cancellation", async () => {
  const { fixture, handle, route, request } = await imageTransport();
  route.fetch.mockRejectedValue(new Error("route.fetch: read ETIMEDOUT"));
  route.abort.mockImplementation(() => {
    request.failure.mockReturnValue({ errorText: "Blocked by Web Inspector" });
  });
  await handle(route as unknown as Route);
  expect(request.failure()).toEqual({ errorText: "Blocked by Web Inspector" });
  expect(() => fixture.assertNoEgress()).toThrow("Image transport timed out");
});

it.each(["/admin", "/store/orders/payments/status", "/_next/image?url=/admin"])(
  "never mistakes guard-refused traffic for browser cancellation (%s)",
  async (path) => {
    const { fixture, handle, route, request } = await imageTransport();
    request.url = () => `${config.baseURL}${path}`;
    request.failure.mockReturnValue({ errorText: "net::ERR_ABORTED" });
    route.abort.mockRejectedValue(new Error("Route already closed"));
    await handle(route as unknown as Route);
    expect(route.fetch).not.toHaveBeenCalled();
    expect(() => fixture.assertNoEgress()).toThrow("guarded requests failed");
  },
);

it("does not suppress a refused redirect when the browser reports cancellation", async () => {
  const { fixture, handle, route, request } = await imageTransport();
  request.failure.mockReturnValue({ errorText: "cancelled" });
  route.fetch.mockResolvedValue(response(302));
  route.abort.mockRejectedValue(new Error("Route already closed"));
  await handle(route as unknown as Route);
  expect(route.fulfill).not.toHaveBeenCalled();
  expect(() => fixture.assertNoEgress()).toThrow("Redirect blocked before browser follow");
});

it("keeps current and pending password durable on a transport crash and refuses credential guesses", async () => {
  const ledger = new Ledger(config);
  const identity = ledger.identity("maintenance", config.emailTemplate);
  ledger.accountState(identity.id, "registered");
  ledger.beginPasswordChange(identity.id, identity.password, `${identity.password}-new`);
  const reopened = new Ledger(config, ledger.path);
  expect(reopened.accounts[0]?.pendingPassword === `${identity.password}-new`).toBe(true);
  const fetch = vi.fn();
  await expect(
    cleanupLedger(reopened, config.baseURL, { fetch } as unknown as APIRequestContext),
  ).rejects.toThrow("password transition outcome uncertain");
  expect(fetch).not.toHaveBeenCalled();
});

it("restores the original password during cleanup after a confirmed rotation and worker restart", async () => {
  const ledger = new Ledger(config);
  const identity = ledger.identity("maintenance", config.emailTemplate);
  ledger.accountState(identity.id, "registered");
  ledger.beginPasswordChange(identity.id, identity.password, `${identity.password}-new`);
  ledger.passwordChanged(identity.id, true);
  const reopened = new Ledger(config, ledger.path);
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(response(200, { customer: { email: identity.email } }))
    .mockResolvedValueOnce(response(204))
    .mockResolvedValueOnce(response(204));
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  await cleanupLedger(reopened, config.baseURL, { fetch } as unknown as APIRequestContext);
  expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
    "/store/account/me",
    "/store/account/change-password",
    "/store/account/delete",
  ]);
  expect(reopened.accounts[0]?.password === identity.password).toBe(true);
  expect(reopened.accounts[0]?.state).toBe("deleted");
});

it("captures a saved-address id and permits edits only to tracked tagged addresses", async () => {
  const ledger = new Ledger(config);
  const identity = ledger.identity("maintenance", config.emailTemplate);
  ledger.accountState(identity.id, "registered");
  const id = randomUUID();
  const fetch = vi.fn().mockResolvedValue(response(201, { id }));
  const api = new SafeStoreApi({ fetch } as unknown as APIRequestContext, config.baseURL, ledger);
  await expect(
    api.fetch("/store/account/addresses", {
      method: "POST",
      data: {
        kind: "address",
        address: { countryCode: "UA", city: "real town", line1: "real street" },
      },
    }),
  ).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  await api.fetch("/store/account/addresses", {
    method: "POST",
    data: {
      kind: "address",
      address: { countryCode: "UA", city: "QA Smoke", line1: `QA Smoke ${identity.tag} 1` },
    },
  });
  const reopened = new Ledger(config, ledger.path);
  expect(reopened.accounts[0]?.addressIds).toEqual([id]);
  await expect(
    api.fetch(`/store/account/addresses/${randomUUID()}`, { method: "DELETE" }),
  ).rejects.toThrow();
  expect(fetch).toHaveBeenCalledOnce();
});

it.each([
  [true, false],
  [false, false],
  [false, true],
])(
  "blocks duplicate browser checkout before transport sameKey=%s afterResponse=%s",
  async (sameKey, afterResponse) => {
    const context = {
      request: { fetch: vi.fn() },
      route: vi.fn(),
      routeWebSocket: vi.fn(),
      pages: () => [],
    };
    const fixture = new SmokeFixture(
      context as unknown as BrowserContext,
      config,
      `offline-${randomUUID()}`,
    );
    await fixture.install({ demoNoticeSeen: false });
    const identity = fixture.identity("guest");
    const key = randomUUID();
    const data = {
      email: identity.email,
      firstName: "QA",
      lastName: "Smoke",
      phone: identity.phone,
      paymentMethod: "cod",
    };
    const makeRoute = (idempotency: string) => ({
      request: () => ({
        method: () => "POST",
        url: () => `${config.baseURL}/store/checkout`,
        headers: () => ({ "x-fluxkit-csrf": "1", "idempotency-key": idempotency }),
        postData: () => JSON.stringify(data),
        postDataJSON: () => data,
      }),
      fetch: vi
        .fn()
        .mockResolvedValue(
          response(201, { order: { number: "FK-1" }, accessToken: "a".repeat(43) }),
        ),
      fulfill: vi.fn(),
      abort: vi.fn(),
    });
    const first = makeRoute(key);
    const duplicate = makeRoute(sameKey ? key : randomUUID());
    const handle = context.route.mock.calls[0]?.[1] as (route: Route) => Promise<void>;
    await fixture.captureCheckout(
      async () => {
        const request = handle(first as unknown as Route);
        if (afterResponse) await request;
        await handle(duplicate as unknown as Route);
        await request;
      },
      { holdFirstRequestMs: 10 },
    );
    expect(first.fetch).toHaveBeenCalledOnce();
    expect(duplicate.fetch).not.toHaveBeenCalled();
    expect(duplicate.abort).toHaveBeenCalledOnce();
    expect(fixture.ledger.checkouts).toHaveLength(1);
    expect(() => fixture.assertNoEgress()).toThrow("guarded requests failed");
  },
);

it("generates a runner-owned run id, preserves it for worker config reloads and refuses repetitions", () => {
  const originalArgv = process.argv;
  const previous = process.env["FLUXKIT_SMOKE_INTERNAL_RUN_ID"];
  process.argv = ["node", "playwright", "--project=checkout-ui"];
  process.env["FLUXKIT_SMOKE_INTERNAL_RUN_ID"] = "caller-selected-ledger";
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const full = {
    workers: 1,
    metadata: {},
    reporter: [[resolve(import.meta.dirname, "reporter.ts")]],
    projects: [
      {
        name: "checkout-ui",
        retries: 0,
        repeatEach: 1,
        use: { trace: "off", screenshot: "off", video: "off" },
      },
    ],
  } as unknown as FullConfig;
  try {
    printBudget(full);
    expect(full.metadata["prodSmokeRunId"]).toBe(process.env["FLUXKIT_SMOKE_INTERNAL_RUN_ID"]);
    expect(full.metadata["prodSmokeRunId"]).not.toBe("caller-selected-ledger");
    expect(() => printBudget({ ...full, workers: 2 })).toThrow("multiple workers");
    expect(() => printBudget({ ...full, reporter: [["list"]] })).toThrow(
      "private-data-safe reporter",
    );
    expect(() =>
      printBudget({ ...full, projects: [{ retries: 1, repeatEach: 1 }] } as unknown as FullConfig),
    ).toThrow("retries");
    process.argv.push("account-auth");
    expect(() => printBudget(full)).toThrow("Exactly one");
  } finally {
    process.argv = originalArgv;
    if (previous === undefined) delete process.env["FLUXKIT_SMOKE_INTERNAL_RUN_ID"];
    else process.env["FLUXKIT_SMOKE_INTERNAL_RUN_ID"] = previous;
  }
});

it("keeps credentials, guest tokens and exports out of failure reporting while preserving failed status", () => {
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const reporter = new ProductionReporter();
  const secret = "PrivatePassword!";
  const token = "guest-access-token-private";
  const email = "qa+private@example.com";
  const testCase = {
    title: "Guest checkout preserves private access",
    location: { file: "e2e-prod/tests/checkout.prod.ts", line: 4 },
  } as unknown as TestCase;
  reporter.onTestBegin(testCase);
  reporter.onStdOut(`fill("${secret}") ${token} ${email} exported contacts`);
  reporter.onTestEnd(testCase, {
    status: "failed",
    errors: [{ message: `${secret} ${token} ${email}` }],
  } as TestResult);
  reporter.onEnd({ status: "failed", startTime: new Date(), duration: 1 });
  const output = stdout.mock.calls.flat().join("");
  expect(output.includes(secret)).toBe(false);
  expect(output.includes(token)).toBe(false);
  expect(output.includes(email)).toBe(false);
  expect(output).toContain("PRODUCTION SMOKE FAILED");
  expect(output).toContain("Guest checkout preserves private access");
});
