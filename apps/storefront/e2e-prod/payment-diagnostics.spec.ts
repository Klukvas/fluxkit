import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { APIRequestContext, Route } from "@playwright/test";
import { afterAll, expect, it, vi } from "vitest";
import { Diagnostics } from "./support/diagnostics.ts";
import { Ledger } from "./support/ledger.ts";
import { PaymentHarness } from "./support/payment.ts";
import { resultsRoot } from "./support/runtime.ts";

vi.mock("./support/runtime.ts", async (original) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "fluxkit-payment-diagnostics-"));
  return {
    ...(await original<typeof import("./support/runtime.ts")>()),
    ledgerRoot: root,
    resultsRoot: root,
  };
});
afterAll(() => rmSync(resultsRoot, { recursive: true }));
const config = { baseURL: "https://smoke.invalid", emailTemplate: "qa+{tag}@example.com" };
const providerURL = "https://pay.monobank.ua/private-invoice?secret=signed-secret";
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
  const diagnostics = new Diagnostics(`offline-${randomUUID()}`, "Payment offline diagnostics");
  const fetch = vi.fn();
  const payment = new PaymentHarness(
    ledger,
    config.baseURL,
    { fetch } as unknown as APIRequestContext,
    mode,
    undefined,
    undefined,
    diagnostics,
  );
  const route = {
    request: () => ({
      method: () => "POST",
      postDataJSON: () => ({
        number: order.number,
        accessToken: order.accessToken,
        provider: "monobank",
        locale: "en",
      }),
      headers: () => ({ "x-fluxkit-csrf": "1", "idempotency-key": randomUUID() }),
    }),
    fetch: vi.fn().mockResolvedValue({
      status: () => 201,
      json: async () => ({
        paymentId: randomUUID(),
        status: "waiting",
        redirectUrl: providerURL,
        expiresAt: "2027-01-01T00:00:00Z",
      }),
    }),
    fulfill: vi.fn(),
  };
  return { payment, fetch, route, order, diagnostics };
}
function records(diagnostics: Diagnostics): string {
  return readFileSync(diagnostics.path, "utf8");
}

it("retains direct payment status transport failure without contact, tokens or call logs", async () => {
  const { payment, fetch, route, order, diagnostics } = setup();
  await payment.browserStore(
    route as unknown as Route,
    new URL(`${config.baseURL}/store/orders/payments`),
  );
  fetch.mockRejectedValue(
    new Error(`socket hang up\nCall log:\n${providerURL} ${order.number} ${order.accessToken}`),
  );
  await expect(payment.status(order)).rejects.toThrow(/socket hang up/);
  const saved = records(diagnostics);
  expect(JSON.parse(saved)).toMatchObject({
    entries: [
      {
        step: "api request",
        errorClass: "SOCKET_HANG_UP",
        method: "POST",
        route: "/store/orders/payments/status",
      },
    ],
  });
  expect(saved).toContain("/store/orders/payments/status");
  expect(saved).not.toContain("signed-secret");
  expect(saved).not.toContain(order.number);
  expect(saved).not.toContain(order.accessToken);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("captures payment HTTP status and one-invoice refusal before a duplicate transport", async () => {
  const { payment, fetch, route, order, diagnostics } = setup();
  await payment.browserStore(
    route as unknown as Route,
    new URL(`${config.baseURL}/store/orders/payments`),
  );
  await expect(
    payment.browserStore(
      route as unknown as Route,
      new URL(`${config.baseURL}/store/orders/payments`),
    ),
  ).rejects.toThrow();
  expect(route.fetch).toHaveBeenCalledTimes(1);
  fetch.mockResolvedValue({ status: () => 503 });
  await expect(payment.status(order)).rejects.toThrow();
  expect(JSON.parse(records(diagnostics)).entries).toEqual(
    expect.arrayContaining([expect.objectContaining({ status: 503, step: "api request" })]),
  );
});

it("refuses provider authority with a fixed route instead of storing its signed URL", async () => {
  const { payment, route, diagnostics } = setup();
  await payment.browserStore(
    route as unknown as Route,
    new URL(`${config.baseURL}/store/orders/payments`),
  );
  const foreign = {
    request: () => ({ url: () => "https://foreign.invalid/private-secret", method: () => "GET" }),
  } as unknown as Route;
  await expect(payment.external(foreign)).rejects.toThrow(/foreign origin/);
  const saved = records(diagnostics);
  expect(saved).not.toContain("private-secret");
  expect(saved).not.toContain("signed-secret");
  expect(saved).not.toContain("foreign.invalid");
  expect(JSON.parse(saved).entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        guardRule: "payment-capability",
        route: "/{payment-provider}",
        method: "GET",
      }),
    ]),
  );
});

it("records expected provider aborts and unsigned 401 without changing the passing flow", async () => {
  const { payment, fetch, route, diagnostics } = setup();
  await payment.browserStore(
    route as unknown as Route,
    new URL(`${config.baseURL}/store/orders/payments`),
  );
  const frame = { page: () => page };
  const page = { mainFrame: () => frame };
  const provider = {
    request: () => ({
      url: () => providerURL,
      method: () => "GET",
      isNavigationRequest: () => true,
      frame: () => frame,
    }),
    abort: vi.fn().mockResolvedValue(undefined),
  };
  await expect(payment.external(provider as unknown as Route)).resolves.toBe(true);
  await expect(payment.external(provider as unknown as Route)).resolves.toBe(true);
  fetch.mockResolvedValue({ status: () => 401, body: async () => Buffer.alloc(0) });
  await expect(payment.unsignedWebhook()).resolves.toBeUndefined();
  expect(provider.abort).toHaveBeenCalledTimes(2);
  expect(JSON.parse(records(diagnostics)).entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "refused-request", guardRule: "payment-capability" }),
      expect.objectContaining({ status: 401, route: "/webhooks/payments/monobank" }),
    ]),
  );
  expect(records(diagnostics)).not.toContain("signed-secret");
});

it("retains foreign provider redirect status without a URL or capability misclassification", async () => {
  const { payment, route, diagnostics } = setup("human");
  await payment.browserStore(
    route as unknown as Route,
    new URL(`${config.baseURL}/store/orders/payments`),
  );
  const frame = { page: () => page };
  const page = { mainFrame: () => frame };
  const provider = {
    request: () => ({
      url: () => providerURL,
      method: () => "GET",
      isNavigationRequest: () => true,
      frame: () => frame,
    }),
    fetch: vi.fn(async () => ({
      status: () => 302,
      headers: () => ({ location: "https://foreign.invalid/private-secret?token=private-token" }),
    })),
    fulfill: vi.fn(),
  };
  await expect(payment.external(provider as unknown as Route)).rejects.toThrow();
  const saved = records(diagnostics);
  expect(JSON.parse(saved).entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        status: 302,
        guardRule: "redirect",
        route: "/{payment-provider}",
        method: "GET",
      }),
    ]),
  );
  expect(
    JSON.parse(saved)
      .entries.filter((entry: { status?: number }) => entry.status === 302)
      .every((entry: { guardRule?: string }) => entry.guardRule === "redirect"),
  ).toBe(true);
  expect(provider.fetch).toHaveBeenCalledOnce();
  expect(provider.fulfill).not.toHaveBeenCalled();
  expect(saved).not.toMatch(/foreign.invalid|private-secret|private-token|signed-secret/);
});
it("retains a captured invoice's fulfillment failure status", async () => {
  const { payment, route, diagnostics } = setup();
  route.fulfill.mockRejectedValue(new Error("socket hang up private@example.com secret"));
  await expect(
    payment.browserStore(
      route as unknown as Route,
      new URL(`${config.baseURL}/store/orders/payments`),
    ),
  ).rejects.toThrow("socket hang up");
  expect(JSON.parse(records(diagnostics)).entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        status: 201,
        method: "POST",
        route: "/store/orders/payments",
        errorClass: "SOCKET_HANG_UP",
      }),
    ]),
  );
  expect(route.fetch).toHaveBeenCalledOnce();
});
it("retains status on the direct status result's second JSON read", async () => {
  const { payment, fetch, route, order, diagnostics } = setup();
  await payment.browserStore(
    route as unknown as Route,
    new URL(`${config.baseURL}/store/orders/payments`),
  );
  const answer = {
    paymentId: payment.record.paymentId,
    status: "waiting",
    expiresAt: "2027-01-01T00:00:00Z",
  };
  const json = vi
    .fn()
    .mockResolvedValueOnce(answer)
    .mockRejectedValueOnce(new SyntaxError("private@example.com secret"));
  fetch.mockResolvedValue({ status: () => 200, json });
  await expect(payment.status(order)).rejects.toThrow();
  expect(JSON.parse(records(diagnostics)).entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        status: 200,
        method: "POST",
        route: "/store/orders/payments/status",
        errorClass: "SyntaxError",
      }),
    ]),
  );
  expect(fetch).toHaveBeenCalledOnce();
});
it("retains 401 when the unsigned-webhook response body cannot be read", async () => {
  const { payment, fetch, route, diagnostics } = setup();
  await payment.browserStore(
    route as unknown as Route,
    new URL(`${config.baseURL}/store/orders/payments`),
  );
  fetch.mockResolvedValue({
    status: () => 401,
    body: async () => {
      throw new Error("socket hang up private@example.com secret");
    },
  });
  await expect(payment.unsignedWebhook()).rejects.toThrow();
  expect(JSON.parse(records(diagnostics)).entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "failure",
        status: 401,
        method: "POST",
        route: "/webhooks/payments/monobank",
        errorClass: "SOCKET_HANG_UP",
      }),
    ]),
  );
  expect(fetch).toHaveBeenCalledOnce();
});
