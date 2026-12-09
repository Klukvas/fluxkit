import { afterEach, describe, expect, it, vi } from "vitest";
import type { Browser, BrowserContext, Route } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, basename, resolve } from "node:path";
import { AdminHarness, readOwnPaidOrder } from "./support/admin.ts";
import * as adminState from "./support/admin-state.ts";
import { openAdminContext, refundLedgerPath } from "./support/admin-state.ts";
import { Ledger } from "./support/ledger.ts";
import { sensitiveFailure } from "./support/privacy-policy.ts";

const baseURL = "https://smoke.invalid";
const uuid = "11111111-1111-4111-8111-111111111111";
const paymentId = "22222222-2222-4222-8222-222222222222";
const refundId = "33333333-3333-4333-8333-333333333333";
const config = { baseURL, emailTemplate: "qa+{tag}@example.com" };
const who = {
  role: "manager" as const,
  permissions: [
    "catalog.read",
    "catalog.write",
    "orders.read",
    "orders.write",
    "payments.refund",
    "customers.read",
  ],
};
const cleanup: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const path of cleanup.splice(0)) if (existsSync(path)) unlinkSync(path);
});

function makeLedger(): Ledger {
  const ledger = new Ledger(config, undefined, `admin-transport-${randomUUID()}`);
  cleanup.push(ledger.path);
  const journal = resolve(dirname(ledger.path), `admin-${basename(ledger.path)}`);
  cleanup.push(journal, `${journal}.claim`);
  return ledger;
}
/** Fake only the Playwright transport boundary: the real production guard/journal handles each request. */
async function harness(ledger = makeLedger(), data: Record<string, unknown> = {}) {
  let handler: ((route: Route) => Promise<void>) | undefined;
  const get = vi
    .fn<
      (
        path: string,
      ) => Promise<{ status: () => number; json: () => Promise<Record<string, unknown>> }>
    >()
    .mockResolvedValue({ status: () => 200, json: async () => data });
  const context = {
    route: async (_pattern: string, callback: (route: Route) => Promise<void>) => {
      handler = callback;
    },
    routeWebSocket: async () => undefined,
    on: () => undefined,
    request: { get },
  } as unknown as BrowserContext;
  const admin = new AdminHarness(context, baseURL, ledger, who, "qa+smoke-admin@example.com");
  await admin.install();
  return {
    admin,
    get,
    async send(
      path: string,
      options: {
        method?: string;
        body?: unknown;
        response?: unknown;
        status?: number;
        fail?: boolean;
        /** Successive transport errors, one per call, before an answer. */
        resets?: string[];
        document?: string;
        beforeFetch?: () => void;
      } = {},
    ) {
      const resets = [...(options.resets ?? [])];
      const fetch = vi.fn(async () => {
        options.beforeFetch?.();
        const reset = resets.shift();
        if (reset !== undefined) throw new Error(reset);
        if (options.fail) throw new Error("Synthetic transport secret must not escape");
        return { status: () => options.status ?? 200, json: async () => options.response ?? {} };
      });
      const abort = vi.fn(async () => undefined);
      const fulfill = vi.fn(async () => undefined);
      const route = {
        request: () => ({
          url: () => new URL(path, baseURL).href,
          method: () => options.method ?? "GET",
          frame: () => ({ url: () => `${baseURL}${options.document ?? "/admin-ui/"}` }),
          postData: () => (options.body ? JSON.stringify(options.body) : null),
          postDataJSON: () => options.body,
          headerValue: async (name: string) => {
            if (name === "x-fluxkit-csrf") return "1";
            if (name === "idempotency-key") return uuid;
            throw new Error("Credential headers must never be read.");
          },
        }),
        fetch,
        abort,
        fulfill,
      } as unknown as Route;
      if (!handler) throw new Error("Guard not installed.");
      await handler(route);
      return { fetch, abort, fulfill };
    },
  };
}

describe("admin guarded transport", () => {
  it("forwards the exact dashboard counter with only the QA email added before HTTP", async () => {
    const { admin, send } = await harness();
    const result = await send("/admin/customers?limit=1&offset=0");
    expect(result.fetch).toHaveBeenCalledOnce();
    const args = result.fetch.mock.calls[0] as unknown as [
      { url: string; maxRedirects: number; maxRetries: number },
    ];
    const forwarded = new URL(args[0].url);
    expect(forwarded.searchParams.get("q")).toBe(admin.qaEmail);
    expect(args[0]).toMatchObject({ maxRedirects: 0, maxRetries: 0 });
    await admin.finish();
  });
  it("blocks unscoped customers outside Home, other order details, config writes and foreign traffic", async () => {
    for (const [path, method, document] of [
      ["/admin/customers?limit=1&offset=0", "GET", "/admin-ui/customers"],
      [`/admin/orders/${uuid}`, "GET", "/admin-ui/orders"],
      ["/admin/integrations/email-route", "PUT", "/admin-ui/integrations"],
      ["https://foreign.example/admin/auth/me", "GET", "/admin-ui/"],
    ]) {
      const { send } = await harness();
      const result = await send(path ?? "", { method, document });
      expect(result.fetch).not.toHaveBeenCalled();
      expect(result.abort).toHaveBeenCalledOnce();
    }
  });
  it("stops browser reads, direct reads and armed writes after the first 429", async () => {
    const { admin, send, get } = await harness();
    const limited = await send("/admin/config", { status: 429 });
    expect(limited.fetch).toHaveBeenCalledOnce();
    expect(limited.abort).toHaveBeenCalledOnce();
    const later = await send("/admin/config");
    expect(later.fetch).not.toHaveBeenCalled();
    await expect(admin.get("/admin/config")).rejects.toThrow(/rate limited/);
    expect(get).not.toHaveBeenCalled();
    await expect(
      admin.arm({ kind: "create-draft", tag: "smoke-offline-draft", productTypeId: uuid }),
    ).rejects.toThrow(/rate limited/);
  });
  it("stops browser transport after a direct-read 429", async () => {
    const { admin, send, get } = await harness();
    get.mockImplementationOnce(async () => ({
      status: () => 429,
      json: async () => ({}),
    }));
    await expect(admin.get("/admin/config")).rejects.toThrow();
    await expect(admin.get("/admin/config")).rejects.toThrow(/rate limited/);
    expect(get).toHaveBeenCalledOnce();
    expect((await send("/admin/config")).fetch).not.toHaveBeenCalled();
  });
  it("durably records before HTTP, consumes one capability and refuses another write", async () => {
    const ledger = makeLedger();
    const { admin, send } = await harness(ledger);
    const tag = "smoke-offline-draft";
    await admin.arm({ kind: "create-draft", tag, productTypeId: uuid });
    const body = {
      productTypeId: uuid,
      title: { uk: `QA Smoke ${tag}`, en: `QA Smoke ${tag}` },
      slug: tag,
    };
    const result = await send("/admin/products", {
      method: "POST",
      body,
      status: 201,
      response: { id: uuid, slug: tag, status: "draft", publishedAt: null },
      beforeFetch: () =>
        expect(
          readFileSync(resolve(dirname(ledger.path), `admin-${basename(ledger.path)}`), "utf8"),
        ).toContain('"pending"'),
    });
    expect(result.fulfill).toHaveBeenCalledOnce();
    expect(admin.createdDraftId).toBe(uuid);
    const repeated = await send("/admin/products", { method: "POST", body });
    expect(repeated.fetch).not.toHaveBeenCalled();
    await expect(admin.finish()).rejects.toThrow(/draft/);
  });
  it("retries an admin SPA file read once after a pre-response reset", async () => {
    const { admin, send } = await harness();
    const result = await send("/admin-ui/assets/index-abc123.js", {
      resets: ["route.fetch: read ECONNRESET"],
    });
    expect(result.fetch).toHaveBeenCalledTimes(2);
    expect(result.fulfill).toHaveBeenCalledOnce();
    expect(result.abort).not.toHaveBeenCalled();
    await expect(admin.finish()).resolves.toBeUndefined();
  });
  it.each([
    [
      "a second reset",
      "/admin-ui/assets/index-abc123.js",
      ["read ECONNRESET", "read ECONNRESET"],
      2,
    ],
    ["a timeout", "/admin-ui/assets/index-abc123.js", ["Timeout 30000ms exceeded."], 1],
    ["a query string", "/admin-ui/brands?page=2", ["read ECONNRESET"], 1],
    ["an admin API read", "/admin/brands", ["read ECONNRESET"], 1],
  ])("does not retry %s", async (_case, path, resets, calls) => {
    const { admin, send } = await harness();
    const result = await send(path, { resets, document: "/admin-ui/brands" });
    expect(result.fetch).toHaveBeenCalledTimes(calls);
    expect(result.abort).toHaveBeenCalledOnce();
    await expect(admin.finish()).rejects.toThrow(/guard/);
  });
  it("keeps transport uncertainty durable and never retries a mutation", async () => {
    const ledger = makeLedger();
    const { admin, send } = await harness(ledger);
    const tag = "smoke-offline-draft";
    await admin.arm({ kind: "create-draft", tag, productTypeId: uuid });
    const result = await send("/admin/products", {
      method: "POST",
      body: {
        productTypeId: uuid,
        title: { uk: `QA Smoke ${tag}`, en: `QA Smoke ${tag}` },
        slug: tag,
      },
      fail: true,
    });
    expect(result.fetch).toHaveBeenCalledOnce();
    expect(result.abort).toHaveBeenCalledOnce();
    await expect(admin.finish()).rejects.toThrow(/uncertain/);
  });
  it("never forwards over-refunds or cancellation of a paid unrefunded order", async () => {
    const ledger = makeLedger();
    const intent = ledger.beginCheckout({ paymentMethod: "monobank" }, randomUUID());
    const saved = ledger.capture(intent, {
      order: { number: "QA-123" },
      accessToken: "A".repeat(43),
    });
    ledger.beginPayment(saved.id, "human", randomUUID());
    ledger.updatePayment({ paymentId, state: "paid" });
    ledger.paid(saved.id);
    const item = {
      id: uuid,
      number: saved.number,
      status: "paid",
      paymentMethod: "monobank",
      total: { amount: 100, currency: "UAH" },
      shipments: [],
    };
    const { admin, get } = await harness(ledger);
    get.mockImplementation(async (path: unknown) => ({
      status: () => 200,
      json: async () =>
        String(path).includes("/payments")
          ? {
              items: [
                {
                  id: paymentId,
                  status: "succeeded",
                  amount: item.total,
                  refundableAmount: { amount: 50, currency: "UAH" },
                  refunds: [],
                },
              ],
            }
          : String(path).includes("?q=")
            ? { items: [item] }
            : item,
    }));
    const order = await admin.ownOrder(saved.number);
    vi.stubEnv("PROD_SMOKE_BASE_URL", baseURL);
    vi.stubEnv("PROD_SMOKE_TEST_PAYMENT_ORIGIN", baseURL);
    await expect(
      admin.arm({ kind: "refund", order, paymentId, amount: item.total, note: "QA TEST refund" }),
    ).rejects.toThrow(/refundable/);
    await expect(
      admin.arm({ kind: "cancel-refunded", order, reason: "QA cleanup" }),
    ).rejects.toThrow(/confirmed full/);
    await admin.finish();
  });
  it("forwards a processing refund once, retains claim, and confirms only the exact succeeded receipt by reads", async () => {
    const ledger = makeLedger();
    const intent = ledger.beginCheckout({ paymentMethod: "monobank" }, randomUUID());
    const saved = ledger.capture(intent, {
      order: { number: "QA-123" },
      accessToken: "A".repeat(43),
    });
    ledger.beginPayment(saved.id, "human", randomUUID());
    ledger.updatePayment({ paymentId, state: "paid" });
    ledger.paid(saved.id);
    const item = {
      id: uuid,
      number: saved.number,
      status: "paid",
      paymentMethod: "monobank",
      total: { amount: 100, currency: "UAH" },
      shipments: [],
    };
    const { admin, get, send } = await harness(ledger);
    let status = "processing";
    get.mockImplementation(async (path: unknown) => ({
      status: () => 200,
      json: async () =>
        String(path).includes("/payments")
          ? {
              items: [
                {
                  id: paymentId,
                  status: "succeeded",
                  amount: item.total,
                  refundableAmount: item.total,
                  refunds: [{ id: refundId, amount: item.total, status }],
                },
              ],
            }
          : String(path).includes("?q=")
            ? { items: [item] }
            : item,
    }));
    const order = await admin.ownOrder(saved.number);
    vi.stubEnv("PROD_SMOKE_BASE_URL", baseURL);
    for (const attestation of [undefined, "https://other.invalid"]) {
      vi.stubEnv("PROD_SMOKE_TEST_PAYMENT_ORIGIN", attestation);
      await expect(
        admin.arm({ kind: "refund", order, paymentId, amount: item.total, note: "QA TEST refund" }),
      ).rejects.toThrow("PROD_SMOKE_TEST_PAYMENT_ORIGIN");
    }
    vi.stubEnv("PROD_SMOKE_TEST_PAYMENT_ORIGIN", baseURL);
    await admin.arm({
      kind: "refund",
      order,
      paymentId,
      amount: item.total,
      note: "QA TEST refund",
    });
    const result = await send(`/admin/orders/${uuid}/payments/${paymentId}/refunds`, {
      method: "POST",
      body: { amount: item.total, note: "QA TEST refund" },
      status: 202,
      response: { refund: { id: refundId, amount: item.total, status } },
    });
    expect(result.fulfill).toHaveBeenCalledOnce();
    expect(admin.refundId).toBe(refundId);
    expect(await admin.confirmRefund()).toBe(false);
    status = "succeeded";
    expect(await admin.confirmRefund()).toBe(true);
    await admin.finish();
  });
  it("redacts malformed opaque state errors including nested parser excerpts", async () => {
    const browser = {
      newContext: async () => {
        throw new Error("parser synthetic-secret", { cause: new Error("synthetic-secret") });
      },
    } as unknown as Browser;
    let received: unknown;
    try {
      await openAdminContext(browser, { storageState: "opaque-path" });
    } catch (error) {
      received = error;
    }
    expect(received).toBeInstanceOf(Error);
    expect((received as Error).message).toBe(sensitiveFailure);
    expect((received as Error).cause).toBeUndefined();
    expect(JSON.stringify(received)).not.toContain("synthetic-secret");
  });
  it.each([401, 200])(
    "skips optional paid panel before opening a page for expired/viewer state (%s)",
    async (status) => {
      vi.spyOn(adminState, "loadAdminState").mockReturnValue("opaque-state-path");
      const newPage = vi.fn();
      const close = vi.fn(async () => undefined);
      const context = {
        request: {
          get: vi.fn(async () => ({
            status: () => status,
            json: async () => ({
              user: { role: "viewer", isActive: true },
              permissions: ["orders.read"],
            }),
          })),
        },
        newPage,
        close,
      };
      const browser = { newContext: vi.fn(async () => context) } as unknown as Browser;
      const result = await readOwnPaidOrder(browser, baseURL, makeLedger(), "QA-123", paymentId, {
        amount: 100,
        currency: "UAH",
      });
      expect(result.available).toBe(false);
      expect(result.reason).toMatch(status === 401 ? /expired/ : /permission/);
      expect(newPage).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledOnce();
    },
  );
  it("keeps optional panel context initialization errors opaque", async () => {
    vi.spyOn(adminState, "loadAdminState").mockReturnValue("opaque-state-path");
    const browser = {
      newContext: async () => {
        throw new Error("Synthetic secret parser excerpt");
      },
    } as unknown as Browser;
    await expect(
      readOwnPaidOrder(browser, baseURL, makeLedger(), "QA-123", paymentId, {
        amount: 100,
        currency: "UAH",
      }),
    ).rejects.toThrow(sensitiveFailure);
  });
  it.each(["Paid", "Wrong status"])(
    "checks the rendered owned payment panel separately from API facts (%s)",
    async (shownStatus) => {
      vi.spyOn(adminState, "loadAdminState").mockReturnValue("opaque-state-path");
      const ledger = makeLedger();
      const intent = ledger.beginCheckout({}, randomUUID());
      ledger.capture(intent, { order: { number: "QA-123" }, accessToken: "A".repeat(43) });
      const item = {
        id: uuid,
        number: "QA-123",
        status: "paid",
        paymentMethod: "monobank",
        total: { amount: 100, currency: "UAH" },
        shipments: [],
      };
      const actualText: Record<string, string> = {
        Status: shownStatus,
        Amount: "UAH\u00a01.00",
        "Can still be refunded": "UAH\u00a01.00",
      };
      const checked: string[] = [];
      const visible = {
        _apiName: "Locator",
        _expect: async () => ({ matches: true, received: "visible" }),
      };
      const panel = {
        ...visible,
        locator: (selector: string) => {
          expect(selector).toBe("dt");
          return {
            filter: ({ hasText }: { hasText: RegExp }) => {
              const label = Object.keys(actualText).find((key) => hasText.test(key));
              if (!label) throw new Error("Unknown panel term");
              return {
                locator: (parent: string) => {
                  expect(parent).toBe("..");
                  return {
                    locator: (selector: string) => {
                      expect(selector).toBe("dd");
                      return {
                        _apiName: "Locator",
                        _expect: async (
                          _expression: string,
                          options: { expectedText: { string: string }[] },
                        ) => {
                          checked.push(label);
                          return {
                            matches: actualText[label] === options.expectedText[0]?.string,
                            received: actualText[label],
                          };
                        },
                      };
                    },
                  };
                },
              };
            },
          };
        },
      };
      const page = {
        goto: vi.fn(),
        getByRole: vi.fn(() => visible),
        locator: vi.fn((selector: string) => {
          expect(selector).toBe(`article[aria-labelledby="payment-${paymentId}"]`);
          return panel;
        }),
      };
      const get = vi.fn(async (path: string) => ({
        status: () => 200,
        json: async () =>
          path.endsWith("/auth/me")
            ? { user: { role: "manager", isActive: true }, permissions: who.permissions }
            : path.endsWith("/config")
              ? { supportedCurrencies: [{ code: "UAH", exponent: 2 }] }
              : path.includes("/payments")
                ? {
                    items: [
                      {
                        id: paymentId,
                        status: "succeeded",
                        amount: item.total,
                        refundableAmount: item.total,
                      },
                    ],
                  }
                : path.includes("?q=")
                  ? { items: [item] }
                  : item,
      }));
      const close = vi.fn(async () => undefined);
      const context = {
        request: { get },
        newPage: vi.fn(async () => page),
        close,
        route: vi.fn(),
        routeWebSocket: vi.fn(),
        on: vi.fn(),
        addInitScript: vi.fn(),
      };
      const newContext = vi.fn(async () => context);
      const observed = readOwnPaidOrder(
        { newContext } as unknown as Browser,
        baseURL,
        ledger,
        item.number,
        paymentId,
        item.total,
      );
      if (shownStatus === "Paid") {
        await expect(observed).resolves.toMatchObject({
          available: true,
          refundableAmount: item.total,
        });
        expect(checked).toEqual(["Status", "Amount", "Can still be refunded"]);
      } else await expect(observed).rejects.toThrow(sensitiveFailure);
      expect(newContext).toHaveBeenCalledWith(
        expect.objectContaining({
          storageState: "opaque-state-path",
          serviceWorkers: "block",
          acceptDownloads: false,
        }),
      );
      expect(context.route).toHaveBeenCalledOnce();
      expect(close).toHaveBeenCalledOnce();
    },
  );
  it("rejects legacy/credential ledgers before reading them for a refund", () => {
    expect(() => refundLedgerPath("/ignored/ledger-old-account.json")).toThrow(/operator-payment/);
    expect(() => refundLedgerPath("/ignored/ledger-payment-operator-abc-1234abcd.json")).toThrow(
      /test-results-prod/,
    );
  });
});
