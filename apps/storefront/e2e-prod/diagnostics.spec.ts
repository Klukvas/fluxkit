import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chmodSync,
  existsSync,
  linkSync,
  readFileSync,
  lstatSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { resolve, dirname } from "node:path";
import type { FullConfig, Suite, TestCase, TestResult, TestStep } from "@playwright/test/reporter";
import { randomUUID } from "node:crypto";
import type { APIRequestContext, BrowserContext, Route } from "@playwright/test";
import { SmokeFixture } from "./support/fixtures.ts";
import { AdminHarness, adminSessionResponse } from "./support/admin.ts";
import { SafeStoreApi } from "./support/api.ts";
import { cleanupLedger } from "./support/cleanup.ts";
import type { Ledger } from "./support/ledger.ts";
import ProductionReporter from "./reporter.ts";
import { resultsRoot } from "./support/runtime.ts";
import {
  diagnosticsFor,
  Diagnostics,
  diagnosticRoute,
  safeConsoleMessage,
  safeFailureSummary,
} from "./support/diagnostics.ts";

const created: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const path of created.splice(0)) if (existsSync(path)) unlinkSync(path);
});

describe("private structured production diagnostics", () => {
  it("retains route structure without IDs, queries or origins", () => {
    expect(
      diagnosticRoute(
        "POST",
        "https://smoke.invalid/admin/orders/private-id/payments/secret/refunds?email=private@example.com",
      ),
    ).toEqual({ method: "POST", route: "/admin/orders/:id/payments/:id/refunds" });
    expect(
      diagnosticRoute("GET", "https://smoke.invalid/store/shipping/options?cartId=secret").route,
    ).toBe("/store/shipping/options");
    expect(
      diagnosticRoute("GET", "https://smoke.invalid/admin/customers/private@example.com").route,
    ).toBe("/admin/customers/:id");
  });
  it("never preserves arbitrary console identities, addresses or credentials", () => {
    const message = safeConsoleMessage(
      "Alice Jones +380501234567 private@example.com password=secret Bearer token 42 Private Street",
    );
    expect(message.length).toBeLessThanOrEqual(300);
    expect(message).not.toMatch(
      /Alice|Jones|380501234567|private@example|secret|token|Private Street/,
    );
    expect(
      safeConsoleMessage(
        "Failed to load resource: the server responded with a status of 500 (Server Error)",
      ),
    ).toContain("500");
  });
  it("persists every event in a private file, discarding unapproved event fields", () => {
    const recorder = new Diagnostics(
      `diagnostics-test-${Date.now().toString(36)}`,
      "Static scenario",
    );
    created.push(recorder.path);
    recorder.record({
      kind: "guard",
      step: "browser request",
      error: new Error("No armed admin action."),
      method: "POST",
      url: "https://smoke.invalid/admin/orders/secret/cancel?accessToken=secret",
      guardRule: "admin-scope",
      status: 403,
    });
    recorder.record({
      kind: "console",
      step: "console",
      error: new Error("Alice Jones private@example.com password=secret"),
    });
    const text = readFileSync(recorder.path, "utf8");
    expect(statSync(recorder.path).mode & 0o777).toBe(0o600);
    expect(text).not.toMatch(/Alice|Jones|private@example|accessToken|secret/);
    const saved = JSON.parse(text) as {
      entries: { message: string; route?: string; guardRule?: string }[];
    };
    expect(saved.entries).toHaveLength(2);
    expect(saved.entries[0]).toMatchObject({
      message: "No armed admin action.",
      route: "/admin/orders/:id/cancel",
      guardRule: "admin-scope",
    });
  });
  it("refuses unsafe run IDs before writing", () => {
    expect(() => new Diagnostics("../outside", "Static scenario")).toThrow(
      "Invalid smoke diagnostics run id",
    );
  });
  it("classifies the exact maximum-failure runner control event", () => {
    expect(
      safeFailureSummary({ message: "Testing stopped early after 1 maximum allowed failures." }),
    ).toBe("runner stopped after maximum allowed failures");
    expect(
      safeFailureSummary({
        message: "Testing stopped early after secret maximum allowed failures.",
      }),
    ).toBe("unclassified failure; inspect private artifacts");
  });
  it("keeps useful console fragments within only the first 300 characters", () => {
    expect(
      safeConsoleMessage(
        "TypeError: Failed to fetch https://secret.invalid?password=secret Alice Jones +380501234567 private@example.com",
      ),
    ).toBe("TypeError: … Failed to fetch [withheld]");
    expect(safeConsoleMessage(`${"x".repeat(301)}Failed to fetch secret`)).toBe(
      "Browser console error; free text withheld.",
    );
  });
  it.each(["symlink", "hardlink", "mode"])("refuses existing %s artifacts", (kind) => {
    const runId = `writer-test-${Date.now().toString(36)}-${kind}`;
    const path = resolve(resultsRoot, "private", `diagnostics-${runId}.json`);
    const target = `${path}.target`;
    created.push(path, target);
    writeFileSync(target, "private fixture", { mode: 0o600 });
    if (kind === "symlink") symlinkSync(target, path);
    else if (kind === "hardlink") linkSync(target, path);
    else {
      writeFileSync(path, "private fixture", { mode: 0o600 });
      chmodSync(path, 0o644);
    }
    expect(() => new Diagnostics(runId, "Static scenario")).toThrow();
    expect(readFileSync(target, "utf8")).toBe("private fixture");
  });
  it("refuses dangling symlinks without replacing the link", () => {
    const runId = `dangling-test-${Date.now().toString(36)}`;
    const path = resolve(resultsRoot, "private", `diagnostics-${runId}.json`);
    created.push(path);
    symlinkSync(`${path}.missing`, path);
    try {
      expect(() => new Diagnostics(runId, "Static scenario")).toThrow("symlinks");
      expect(lstatSync(path).isSymbolicLink()).toBe(true);
    } finally {
      unlinkSync(path);
    }
  });
  it("writes under private and retains worker evidence when reporter flushes last", () => {
    const runId = `reporter-test-${Date.now().toString(36)}`;
    const recorder = new Diagnostics(runId, "Static scenario");
    created.push(recorder.path);
    expect(dirname(recorder.path)).toBe(resolve(resultsRoot, "private"));
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const reporter = new ProductionReporter();
    vi.stubEnv("FLUXKIT_SMOKE_INTERNAL_RUN_ID", runId);
    const test = {
      title: "Static scenario",
      parent: { project: () => ({ name: "admin-readonly" }) },
      location: { file: "e2e-prod/tests/admin-readonly.prod.ts", line: 1 },
      annotations: [],
    } as unknown as TestCase;
    reporter.onBegin(
      { metadata: { prodSmokeRunId: runId } } as unknown as FullConfig,
      { allTests: () => [test] } as Suite,
    );
    recorder.record({
      kind: "guard",
      step: "browser request",
      error: new Error("Admin read refused: role permission."),
      method: "GET",
      url: "https://smoke.invalid/admin/options?private=secret",
      guardRule: "admin-scope",
    });
    const result = {
      status: "failed",
      errors: [{ message: "Touch input was not configured for this context." }],
    } as TestResult;
    reporter.onStepEnd(test, result, {
      category: "pw:api",
      title: 'locator.fill "PrivatePassword!"',
      error: { message: "Touch input was not configured for this context." },
    } as TestStep);
    reporter.onTestEnd(test, result);
    recorder.record({
      kind: "request-failed",
      step: "browser request",
      method: "GET",
      url: "https://smoke.invalid/admin/options",
      status: 500,
    });
    expect(
      (JSON.parse(readFileSync(recorder.path, "utf8")) as { entries: unknown[] }).entries,
    ).toHaveLength(2);
    reporter.onError({ message: "Testing stopped early after 1 maximum allowed failures." });
    reporter.onEnd({ status: "failed", startTime: new Date(), duration: 1 });
    const saved = readFileSync(recorder.path, "utf8");
    expect((JSON.parse(saved) as { entries: unknown[] }).entries).toHaveLength(5);
    expect(saved).toContain('"step":"browser fill"');
    expect(saved).toContain('"route":"/admin/options"');
    expect(saved).not.toContain("PrivatePassword");
    expect(stdout.mock.calls.flat().join("")).toContain("PRIVATE DIAGNOSTICS");
    expect(stdout.mock.calls.flat().join("")).not.toContain("role permission");
  });
  it.each(["catalog", "account-ui", "account-profile"])(
    "keeps ordinary %s projects outside diagnostics scope",
    (name) => {
      expect(
        diagnosticsFor({
          config: { metadata: { prodSmokeRunId: "guest-ordinary-run" } },
          project: { name },
          title: "Static scenario",
        }),
      ).toBeUndefined();
    },
  );
  it("sanitizes bounded shipping/payment/skip observations", () => {
    const recorder = new Diagnostics(`metadata-test-${Date.now().toString(36)}`, "Static scenario");
    created.push(recorder.path);
    recorder.recordShippingOffers([
      {
        methodCode: "nova_post_branch",
        providerCode: "nova_post",
        kind: "pickup_point",
        available: true,
        reason: "provider_not_enabled",
        exclusion: "carrier_mode",
        name: "Private Person",
      },
      {
        methodCode: "alice",
        providerCode: "private-token",
        kind: "private",
        reason: "secret",
        exclusion: "secret",
      },
    ]);
    recorder.recordPaymentMethods({
      methods: [
        { code: "cod", kind: "cod", labelKey: "Private Person" },
        { code: "private-token", kind: "private" },
      ],
      reasons: [
        { code: "cod", reason: "shipping_not_cod" },
        { code: "secret", reason: "secret" },
      ],
      body: "private",
    });
    recorder.recordPreconditionObservations({
      role: "viewer",
      permissionPresent: false,
      candidateCount: 0,
      offeredCod: false,
    });
    const saved = readFileSync(recorder.path, "utf8");
    expect(saved).toContain("nova_post_branch");
    expect(saved).toContain("shipping_not_cod");
    expect(saved).not.toMatch(/Private Person|private-token|alice|secret/);
  });
  it.each([401, 403, 500, 302])(
    "retains admin session HTTP %s before fixture handling",
    async (status) => {
      const recorder = new Diagnostics(
        `session-test-${Date.now().toString(36)}-${status}`,
        "Static scenario",
      );
      created.push(recorder.path);
      const get = vi.fn(async () => ({ status: () => status }));
      await adminSessionResponse(
        { request: { get } } as unknown as BrowserContext,
        "https://smoke.invalid",
        recorder,
      );
      expect(JSON.parse(readFileSync(recorder.path, "utf8"))).toMatchObject({
        entries: [{ method: "GET", route: "/admin/auth/me", status }],
      });
      expect(get).toHaveBeenCalledOnce();
    },
  );
  it("retains admin session transport context without printing its payload", async () => {
    const recorder = new Diagnostics(
      `session-transport-${Date.now().toString(36)}`,
      "Static scenario",
    );
    created.push(recorder.path);
    await expect(
      adminSessionResponse(
        {
          request: {
            get: async () => {
              throw new Error(
                "apiRequestContext.get: connect ECONNRESET private@example.com password=secret",
              );
            },
          },
        } as unknown as BrowserContext,
        "https://smoke.invalid",
        recorder,
      ),
    ).rejects.toThrow("details withheld");
    const saved = readFileSync(recorder.path, "utf8");
    expect(JSON.parse(saved)).toMatchObject({
      entries: [{ method: "GET", route: "/admin/auth/me", errorClass: "ECONNRESET" }],
    });
    expect(saved).not.toMatch(/private@example|password|secret/);
  });
  it("retains invalid JSON response context without response contents", async () => {
    const recorder = new Diagnostics(`json-test-${Date.now().toString(36)}`, "Static scenario");
    created.push(recorder.path);
    const api = new SafeStoreApi(
      {
        fetch: async () => ({
          status: () => 200,
          ok: () => true,
          json: async () => {
            throw new SyntaxError("private@example.com secret response");
          },
        }),
      } as unknown as APIRequestContext,
      "https://smoke.invalid",
      {} as Ledger,
      recorder,
    );
    await expect(api.json("/store/config")).rejects.toThrow("invalid JSON");
    const saved = readFileSync(recorder.path, "utf8");
    expect(JSON.parse(saved)).toMatchObject({
      entries: [{ method: "GET", route: "/store/config", status: 200 }],
    });
    expect(saved).not.toMatch(/private@example|secret response/);
  });
  it("records cleanup request transport before its aggregate is sanitized", async () => {
    const recorder = new Diagnostics(`cleanup-test-${Date.now().toString(36)}`, "Static scenario");
    created.push(recorder.path);
    const ledger = {
      orders: [
        {
          id: "owned-id",
          number: "FK-OWN",
          access: "guest",
          status: "awaiting_payment",
          accessToken: "private-token",
        },
      ],
      checkouts: [{ id: "owned-id", data: { email: "private@example.com" } }],
      payments: [],
      accounts: [],
    } as unknown as Ledger;
    await expect(
      cleanupLedger(
        ledger,
        "https://smoke.invalid",
        {
          fetch: async () => {
            throw new Error("socket hang up private@example.com private-token");
          },
        } as unknown as APIRequestContext,
        recorder,
      ),
    ).rejects.toThrow("cleanup incomplete");
    const saved = readFileSync(recorder.path, "utf8");
    expect(JSON.parse(saved).entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "POST",
          route: "/store/orders/lookup",
          errorClass: "SOCKET_HANG_UP",
        }),
      ]),
    );
    expect(saved).not.toMatch(/private@example|private-token|FK-OWN/);
  });
  it("preserves HTTP 200 parse status on a passive admin read", async () => {
    const recorder = new Diagnostics(`admin-json-${Date.now().toString(36)}`, "Static scenario");
    created.push(recorder.path);
    const admin = new AdminHarness(
      {
        request: {
          get: async () => ({
            status: () => 200,
            json: async () => {
              throw new SyntaxError("private@example.com secret response");
            },
          }),
        },
      } as unknown as BrowserContext,
      "https://smoke.invalid",
      { accounts: [] } as unknown as Ledger,
      { role: "manager", permissions: ["catalog.read"] },
      "",
      recorder,
    );
    await expect(admin.get("/admin/options")).rejects.toThrow("details withheld");
    const saved = readFileSync(recorder.path, "utf8");
    expect(JSON.parse(saved).entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "GET",
          route: "/admin/options",
          status: 200,
          errorClass: "SyntaxError",
        }),
      ]),
    );
    expect(saved).not.toMatch(/private@example|secret response/);
  });
  it("observes manually constructed shopper context errors during install exactly once", async () => {
    const recorder = new Diagnostics(
      `shopper-observe-${Date.now().toString(36)}`,
      "Static scenario",
    );
    created.push(recorder.path);
    const events: Record<string, (payload: unknown) => void> = {};
    const page = {
      on: (name: string, handler: (payload: unknown) => void) => {
        events[name] = handler;
      },
    };
    const context = {
      pages: () => [page],
      on: vi.fn(),
      addInitScript: async () => undefined,
      route: async () => undefined,
      routeWebSocket: async () => undefined,
    } as unknown as BrowserContext;
    await SmokeFixture.prototype.install.call({
      context,
      baseURL: "https://smoke.invalid",
      diagnostics: recorder,
    } as unknown as SmokeFixture);
    events["console"]?.({
      type: () => "error",
      text: () => "TypeError: Failed to fetch private@example.com secret",
      location: () => ({ url: "https://smoke.invalid/admin/options" }),
    });
    recorder.observeContext(context, "https://smoke.invalid");
    events["pageerror"]?.(new TypeError("private@example.com secret page error"));
    events["requestfailed"]?.({
      url: () => "https://smoke.invalid/store/config?secret=private",
      method: () => "GET",
      failure: () => ({ errorText: "net::ERR_CONNECTION_RESET" }),
    });
    const saved = readFileSync(recorder.path, "utf8");
    expect(JSON.parse(saved).entries).toHaveLength(3);
    expect(saved).toContain("ECONNRESET");
    expect(saved).not.toMatch(/private@example|secret/);
  });
  it.each(
    [200, 201].flatMap((status) =>
      ["parse", "capture", "fulfill"].map((phase) => ({ status, phase })),
    ),
  )("retains checkout $status $phase failure without replay", async ({ status, phase }) => {
    const runId = `response-${randomUUID().slice(0, 8)}`;
    const diagnostics = new Diagnostics(runId, "Static checkout response");
    const context = {
      request: {},
      pages: () => [],
      on: vi.fn(),
      route: vi.fn(),
      routeWebSocket: vi.fn(),
    };
    const fixture = new SmokeFixture(
      context as unknown as BrowserContext,
      { baseURL: "https://smoke.invalid", emailTemplate: "qa+{tag}@example.com" },
      runId,
      diagnostics,
    );
    created.push(diagnostics.path, fixture.ledger.path);
    await fixture.install({ demoNoticeSeen: false });
    const identity = fixture.guestIdentity("checkout");
    const data = {
      email: identity.email,
      firstName: "QA",
      lastName: "Smoke",
      phone: identity.phone,
      paymentMethod: "cod",
    };
    const route = {
      request: () => ({
        method: () => "POST",
        url: () => "https://smoke.invalid/store/checkout",
        headers: () => ({ "x-fluxkit-csrf": "1", "idempotency-key": randomUUID() }),
        postData: () => "{}",
        postDataJSON: () => data,
        failure: () => null,
      }),
      fetch: vi.fn(async () => ({
        status: () => status,
        json: async () => {
          if (phase === "parse") throw new SyntaxError("private@example.com secret parse");
          return phase === "capture"
            ? {}
            : { order: { number: "FK-OWN" }, accessToken: "a".repeat(43) };
        },
      })),
      fulfill: vi.fn(async () => {
        if (phase === "fulfill") throw new Error("socket hang up private@example.com secret");
      }),
      abort: vi.fn(),
    };
    const handle = context.route.mock.calls[0]?.[1] as (route: Route) => Promise<void>;
    await expect(
      fixture.captureCheckout(async () => {
        await handle(route as unknown as Route);
        throw new Error("Offline observation complete");
      }),
    ).rejects.toThrow("Offline observation complete");
    expect(route.fetch).toHaveBeenCalledOnce();
    expect(route.abort).toHaveBeenCalledOnce();
    expect(() => fixture.assertNoEgress()).toThrow("1 guarded requests failed");
    const saved = readFileSync(diagnostics.path, "utf8");
    expect(JSON.parse(saved).entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "failure",
          method: "POST",
          route: "/store/checkout",
          status,
        }),
      ]),
    );
    expect(
      JSON.parse(saved).entries.every(
        (entry: { guardRule?: string }) => entry.guardRule !== "storefront-scope",
      ),
    ).toBe(true);
    expect(saved).not.toMatch(/private@example|secret|FK-OWN/);
  });
  it("retains a recovered immutable transport failure without failing or adding retries", async () => {
    const runId = `recovered-response-${randomUUID()}`;
    const diagnostics = new Diagnostics(runId, "Static retry observation");
    const context = {
      request: {},
      pages: () => [],
      on: vi.fn(),
      route: vi.fn(),
      routeWebSocket: vi.fn(),
    };
    const fixture = new SmokeFixture(
      context as unknown as BrowserContext,
      { baseURL: "https://smoke.invalid", emailTemplate: "qa+{tag}@example.com" },
      runId,
      diagnostics,
    );
    created.push(diagnostics.path, fixture.ledger.path);
    await fixture.install({ demoNoticeSeen: false });
    const route = {
      request: () => ({
        method: () => "GET",
        url: () => "https://smoke.invalid/_next/static/chunks/private.js",
        resourceType: () => "script",
        failure: () => null,
      }),
      fetch: vi
        .fn()
        .mockRejectedValueOnce(new Error("route.fetch: read ECONNRESET private@example.com secret"))
        .mockResolvedValue({ status: () => 200 }),
      fulfill: vi.fn(),
      abort: vi.fn(),
    };
    const handle = context.route.mock.calls[0]?.[1] as (route: Route) => Promise<void>;
    await handle(route as unknown as Route);
    expect(route.fetch).toHaveBeenCalledTimes(2);
    for (const [options] of route.fetch.mock.calls)
      expect(options).toEqual({ maxRedirects: 0, maxRetries: 0, timeout: 30_000 });
    expect(route.fulfill).toHaveBeenCalledOnce();
    expect(route.abort).not.toHaveBeenCalled();
    expect(() => fixture.assertNoEgress()).not.toThrow();
    expect(fixture.ledger.checkouts).toHaveLength(0);
    const saved = readFileSync(diagnostics.path, "utf8");
    expect(JSON.parse(saved).entries).toEqual([
      expect.objectContaining({
        kind: "request-failed",
        errorClass: "ECONNRESET",
        guardRule: "transport",
        method: "GET",
        route: "/_next/static/:id",
      }),
    ]);
    expect(saved).not.toMatch(/private@example|secret|private.js/);
  });
  it("preserves invoice status and storefront route across both actual browser guards", async () => {
    const runId = `invoice-${randomUUID().slice(0, 8)}`;
    const config = { baseURL: "https://smoke.invalid", emailTemplate: "qa+{tag}@example.com" };
    vi.stubEnv("PROD_SMOKE_BASE_URL", config.baseURL);
    vi.stubEnv("PROD_SMOKE_TEST_PAYMENT_ORIGIN", config.baseURL);
    const diagnostics = new Diagnostics(runId, "Static invoice response");
    const page = { on: vi.fn() };
    const frame = { page: () => page };
    const context = {
      request: {},
      pages: () => [page],
      on: vi.fn(),
      route: vi.fn(),
      routeWebSocket: vi.fn(),
    };
    const fixture = new SmokeFixture(
      context as unknown as BrowserContext,
      config,
      runId,
      diagnostics,
    );
    created.push(diagnostics.path, fixture.ledger.path);
    await fixture.install({ demoNoticeSeen: false });
    fixture.enablePayment("automatic");
    const identity = fixture.guestIdentity("payment");
    const intent = fixture.ledger.beginCheckout(
      { email: identity.email, paymentMethod: "monobank" },
      randomUUID(),
    );
    const order = fixture.ledger.capture(intent, {
      order: { number: "FK-OWN" },
      accessToken: "a".repeat(43),
    });
    const data = {
      number: order.number,
      accessToken: order.accessToken,
      provider: "monobank",
      locale: "en",
    };
    const route = {
      request: () => ({
        method: () => "POST",
        url: () => `${config.baseURL}/store/orders/payments`,
        frame: () => frame,
        headers: () => ({ "x-fluxkit-csrf": "1", "idempotency-key": randomUUID() }),
        postData: () => "{}",
        postDataJSON: () => data,
        failure: () => null,
      }),
      fetch: vi.fn(async () => ({
        status: () => 201,
        json: async () => {
          throw new SyntaxError("private@example.com secret");
        },
      })),
      fulfill: vi.fn(),
      abort: vi.fn(),
    };
    const handle = context.route.mock.calls[0]?.[1] as (route: Route) => Promise<void>;
    await handle(route as unknown as Route);
    expect(route.fetch).toHaveBeenCalledOnce();
    expect(route.abort).toHaveBeenCalledOnce();
    const saved = readFileSync(diagnostics.path, "utf8");
    const entries = JSON.parse(saved).entries as {
      route: string;
      status: number;
      guardRule?: string;
    }[];
    expect(entries.length).toBeGreaterThan(0);
    expect(
      entries.every(
        (entry) =>
          entry.route === "/store/orders/payments" &&
          entry.status === 201 &&
          entry.guardRule === undefined,
      ),
    ).toBe(true);
    expect(saved).not.toMatch(/private@example|secret|FK-OWN/);
    expect(fixture.ledger.payments).toHaveLength(1);
    expect(fixture.ledger.payments[0]?.state).toBe("uncertain");
  });
});
