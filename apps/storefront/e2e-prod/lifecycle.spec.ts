import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { APIRequestContext } from "@playwright/test";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { SafeStoreApi } from "./support/api.ts";
import { cancelOrder, cleanupLedger } from "./support/cleanup.ts";
import { Ledger } from "./support/ledger.ts";
import { rateLimitError, withCleanupRetry } from "./support/rate-limit.ts";
import { ledgerRoot } from "./support/runtime.ts";

vi.mock("./support/runtime.ts", async (original) => ({
  ...(await original<typeof import("./support/runtime.ts")>()),
  ledgerRoot: mkdtempSync(join(tmpdir(), "fluxkit-offline-ledger-")),
}));
afterAll(() => rmSync(ledgerRoot, { recursive: true }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const config = { baseURL: "https://smoke.invalid", emailTemplate: "qa+{tag}@example.com" };

function setup() {
  const ledger = new Ledger(config);
  const identity = ledger.identity("account", config.emailTemplate);
  const fetch = vi.fn();
  const context = { fetch } as unknown as APIRequestContext;
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  return { ledger, identity, fetch, context, stdout };
}

function response(status: number, body?: unknown, retryAfter?: string) {
  return { status: () => status, headers: () => ({ "retry-after": retryAfter }), json: () => body };
}

it.each(["capture", "older ledger"])(
  "uses the guest token after loss of the intended customer session (%s)",
  async (source) => {
    const { ledger, identity, fetch, context, stdout } = setup();
    const intent = ledger.beginCheckout({ email: identity.email }, randomUUID(), identity.id);
    const token = "a".repeat(43);
    const order = ledger.capture(intent, { order: { number: "FK-1" }, accessToken: token });
    if (source === "older ledger") {
      const file = JSON.parse(readFileSync(ledger.path, "utf8")) as { orders: unknown[] };
      file.orders = [
        {
          id: order.id,
          number: order.number,
          status: "pending",
          identityId: identity.id,
          accessToken: token,
        },
      ];
      writeFileSync(ledger.path, JSON.stringify(file));
    }
    const reopened = new Ledger(config, ledger.path);
    const [recorded] = reopened.orders;
    if (!recorded) throw new Error("Missing order.");
    expect(recorded.access).toBe("guest");
    expect(recorded.identityId).toBeUndefined();
    expect(reopened.checkouts[0]?.identityId).toBe(identity.id);
    fetch
      .mockResolvedValueOnce(response(200, { status: "awaiting_payment" }))
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(response(200, { status: "cancelled" }));
    await cancelOrder(reopened, config.baseURL, recorded, context);
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      "/store/orders/lookup",
      "/store/orders/cancel",
      "/store/orders/lookup",
    ]);
    for (const [, options] of fetch.mock.calls)
      expect(options).toMatchObject({
        method: "POST",
        data: { number: recorded.number, accessToken: token },
      });
    expect(stdout.mock.calls.flat().join("")).not.toContain(token);
    reopened.assertComplete();
  },
);

it("preserves the intended account when its captured guest order still needs cancellation", async () => {
  const { ledger, identity, fetch, context } = setup();
  ledger.accountState(identity.id, "registered");
  const intent = ledger.beginCheckout({ email: identity.email }, randomUUID(), identity.id);
  ledger.capture(intent, { order: { number: "FK-1" }, accessToken: "a".repeat(43) });
  fetch.mockResolvedValue(response(429, {}, "150"));
  await expect(cleanupLedger(ledger, config.baseURL, context)).rejects.toThrow(
    "erasure blocked by unresolved checkout",
  );
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(ledger.accounts[0]?.state).toBe("registered");
});

it("confirms ownership of a live session and erases without another login", async () => {
  const { ledger, identity, fetch, context, stdout } = setup();
  ledger.accountState(identity.id, "registered");
  fetch
    .mockResolvedValueOnce(response(200, { customer: { email: identity.email } }))
    .mockResolvedValueOnce(response(204));
  await cleanupLedger(ledger, config.baseURL, context);
  expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
    "/store/account/me",
    "/store/account/delete",
  ]);
  expect(stdout).toHaveBeenCalledWith(`account ${identity.tag}: delete 204\n`);
  expect(ledger.accounts[0]?.state).toBe("deleted");
});

it("retries only the limited cleanup operation, logs its status and preserves private values", async () => {
  const { ledger, identity, fetch, context, stdout } = setup();
  ledger.accountState(identity.id, "registered");
  fetch
    .mockResolvedValueOnce(response(401))
    .mockResolvedValueOnce(response(429, {}, "0"))
    .mockResolvedValueOnce(response(200))
    .mockResolvedValueOnce(response(204));
  await cleanupLedger(ledger, config.baseURL, context);
  expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
    "/store/account/me",
    "/store/account/login",
    "/store/account/login",
    "/store/account/delete",
  ]);
  expect(stdout).toHaveBeenCalledWith(`account ${identity.tag}: login 429 retry-after 0\n`);
  const log = stdout.mock.calls.flat().join("");
  expect(log).not.toContain(identity.email);
  expect(log).not.toContain(identity.password);
});

it("surfaces long waits through cleanup aggregation and leaves recovery pending", async () => {
  const { ledger, identity, fetch, context } = setup();
  ledger.accountState(identity.id, "registered");
  fetch.mockResolvedValueOnce(response(401)).mockResolvedValueOnce(response(429, {}, "121"));
  await expect(cleanupLedger(ledger, config.baseURL, context)).rejects.toThrow(
    "rate limited: /store/account/login, retry after 121 s",
  );
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(() => ledger.assertComplete()).toThrow("incomplete");
});

it("fails a test-time 429 immediately with a redacted route and the wait", async () => {
  const { ledger, fetch, context } = setup();
  fetch.mockResolvedValue(response(429, {}, "30"));
  const api = new SafeStoreApi(context, config.baseURL, ledger);
  await expect(api.fetch("/store/products/a-private-value?token=secret")).rejects.toThrow(
    "rate limited: /store/products/[redacted], retry after 30 s",
  );
  expect(fetch).toHaveBeenCalledOnce();
});

it("waits the full inclusive 120-second cleanup boundary and reports a second refusal", async () => {
  vi.useFakeTimers();
  const summary = "GET https://smoke.invalid /store/config";
  const when = new Date(Date.now() + 120_000).toUTCString();
  const operation = vi
    .fn()
    .mockRejectedValueOnce(rateLimitError(summary, when))
    .mockRejectedValueOnce(rateLimitError(summary, "17"));
  const check = expect(withCleanupRetry(operation)).rejects.toThrow("retry after 17 s");
  await vi.advanceTimersByTimeAsync(119_999);
  expect(operation).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  await check;
  expect(operation).toHaveBeenCalledTimes(2);
});

it.each([undefined, "unknown", "-1", "1.5"])(
  "refuses to guess an invalid cooldown (%s)",
  async (header) => {
    const operation = vi
      .fn()
      .mockRejectedValue(rateLimitError("POST https://smoke.invalid /store/orders/lookup", header));
    await expect(withCleanupRetry(operation)).rejects.toThrow("Retry-After missing or invalid");
    expect(operation).toHaveBeenCalledOnce();
  },
);
