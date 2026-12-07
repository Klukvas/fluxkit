import { EventEmitter } from "node:events";
import type { BrowserContext, Page, Route } from "@playwright/test";
import { describe, expect, it, vi } from "vitest";
import { collectBrowserErrors } from "./support/console.ts";
import { SmokeFixture } from "./support/fixtures.ts";

vi.mock("./support/ledger.ts", async (original) => ({
  ...(await original<typeof import("./support/ledger.ts")>()),
  Ledger: vi.fn(function () {
    return { accounts: [], checkouts: [] };
  }),
}));

const baseURL = "https://smoke.invalid";

async function browserHarness() {
  const page = { close: vi.fn().mockResolvedValue(undefined) };
  const context = {
    request: { fetch: vi.fn() },
    route: vi.fn(),
    routeWebSocket: vi.fn(),
    pages: () => [page],
  };
  const fixture = new SmokeFixture(
    context as unknown as BrowserContext,
    { baseURL, emailTemplate: "qa+{tag}@example.com" },
    "offline-run",
  );
  await fixture.install({ demoNoticeSeen: false });
  const handle = context.route.mock.calls[0]?.[1] as (route: Route) => Promise<void>;
  return { context, fixture, page, handle };
}

function readRoute(path: string, method: string, status = 200) {
  return {
    request: () => ({
      method: () => method,
      url: () => new URL(path, baseURL).href,
      failure: () => null,
    }),
    fetch: vi.fn().mockResolvedValue({
      status: () => status,
      headers: () => ({ "retry-after": "60" }),
    }),
    fulfill: vi.fn(),
    abort: vi.fn(),
  };
}

describe("case-insensitive smoke guard boundaries", () => {
  it.each(["GET", "HEAD"])(
    "refuses mixed-case protected %s reads in both transports",
    async (method) => {
      const { context, fixture, handle } = await browserHarness();
      for (const path of [
        "/store/account/orders/example/Payments/example",
        "/store/Orders/PAyments/Status",
        "/store/account/Password-Reset/CONFIRM",
        "/store/account/Verify-Email",
        "/AdMiN",
        "/WebHooks/payments/example",
        "/en/Payment/Handoff",
      ]) {
        const route = readRoute(path, method);
        await handle(route as unknown as Route);
        expect(route.abort).toHaveBeenCalledOnce();
        expect(route.fetch).not.toHaveBeenCalled();
        await expect(fixture.api.fetch(path, { method })).rejects.toThrow("refused");
        expect(context.request.fetch).not.toHaveBeenCalled();
      }
    },
  );
});

it("rejects a mixed-case image optimizer request sourcing a protected route", async () => {
  const { fixture, handle } = await browserHarness();
  const route = readRoute("/_NeXt/Image?url=/store/Orders/Payments/status", "GET");
  await handle(route as unknown as Route);
  expect(route.fetch).not.toHaveBeenCalled();
  expect(route.abort).toHaveBeenCalledOnce();
  expect(() => fixture.assertNoEgress()).toThrow("Unsafe image source blocked");
});

it("honors one Retry-After for each guest-cart cleanup operation", async () => {
  const { fixture, context } = await browserHarness();
  const limited = { status: () => 429, headers: () => ({ "retry-after": "0" }) };
  const cart = { status: () => 200, ok: () => true, json: () => ({ lines: [{}] }) };
  context.request.fetch
    .mockResolvedValueOnce(limited)
    .mockResolvedValueOnce(cart)
    .mockResolvedValueOnce(limited)
    .mockResolvedValueOnce({ status: () => 204 });
  await fixture.cleanupCart();
  expect(
    context.request.fetch.mock.calls.map(([, options]) => (options as { method: string }).method),
  ).toEqual(["GET", "GET", "DELETE", "DELETE"]);
});

it("interrupts open pages and a pending checkout capture with the redacted browser 429", async () => {
  const { fixture, page, handle } = await browserHarness();
  const capture = fixture.captureCheckout(() => Promise.resolve());
  const expected = "rate limited: /store/products/[redacted], retry after 60 s";
  const rejected = expect(capture).rejects.toThrow(expected);
  const route = readRoute("/store/products/private?token=secret", "GET", 429);
  await handle(route as unknown as Route);
  await rejected;
  expect(page.close).toHaveBeenCalledExactlyOnceWith({ reason: expected });
  expect(() => fixture.assertNoEgress()).toThrow(expected);
  const later = readRoute("/store/config", "GET");
  await handle(later as unknown as Route);
  expect(later.fetch).not.toHaveBeenCalled();
  expect(later.abort).toHaveBeenCalledOnce();
});

describe("home-page console health", () => {
  const probeURL = baseURL + "/store/account/me";
  const unauthorized =
    "Failed to load resource: the server responded with a status of 401 (Unauthorized)";

  function observe() {
    const page = new EventEmitter();
    const errors = collectBrowserErrors(page as unknown as Page, baseURL);
    const log = (text = unauthorized, url = probeURL, args: unknown[] = []) => {
      page.emit("console", {
        type: () => "error",
        text: () => text,
        location: () => ({ url }),
        args: () => args,
      });
    };
    const response = (method = "GET", status = 401, url = probeURL) => {
      page.emit("response", {
        url: () => url,
        request: () => ({ method: () => method }),
        status: () => status,
      });
    };
    return { errors, log, response };
  }

  it.each([true, false])(
    "matches one browser network message per confirmed guest probe (response first = %s)",
    (first) => {
      const { log, response, errors } = observe();
      if (first) response();
      log();
      if (!first) response();
      expect(errors()).toEqual([]);
      log();
      expect(errors()).toEqual([unauthorized]);
    },
  );

  it.each([
    ["POST", 401, probeURL],
    ["GET", 403, probeURL],
    ["GET", 429, probeURL],
    ["GET", 401, "https://foreign.invalid/store/account/me"],
    ["GET", 401, probeURL + "?extra=1"],
  ] as const)("requires the exact GET 401 (%s %i %s)", (method, status, url) => {
    const { log, response, errors } = observe();
    response(method, status, url);
    log();
    expect(errors()).toEqual([unauthorized]);
  });

  it("keeps an ambiguous resource message when both GET and PATCH answered 401", () => {
    const { log, response, errors } = observe();
    response();
    response("PATCH");
    log();
    expect(errors()).toEqual([unauthorized]);
  });

  it("keeps unrelated errors at the probe URL and identical messages from another source", () => {
    const { log, response, errors } = observe();
    response();
    log("Failed to load resource: the server responded with a status of 403 (Forbidden)");
    log("other error");
    log(unauthorized, "https://foreign.invalid/store/account/me");
    log(unauthorized, probeURL, ["script log"]);
    expect(errors()).toHaveLength(4);
  });
});
