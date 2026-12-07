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
import ProductionReporter from "./reporter.ts";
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
    projects: [{ retries: 0, repeatEach: 1 }],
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
