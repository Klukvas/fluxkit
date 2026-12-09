import { EventEmitter } from "node:events";
import type { Page } from "@playwright/test";
import { describe, expect, it, vi } from "vitest";
import { completeCheckout, signOutThroughUi, waitForAccountOverview } from "./support/journeys.ts";
import type { SmokeFixture } from "./support/fixtures.ts";
import type { Identity } from "./support/ledger.ts";

vi.mock("./support/mobile.ts", () => ({
  hasTouch: async () => false,
  activate: async () => undefined,
  choose: async () => undefined,
}));
vi.mock("./support/fixtures.ts", () => ({
  test: { step: async (_title: string, body: () => Promise<void>) => body() },
  expect: (value: unknown, message?: string) =>
    value !== null && typeof value === "object" && "settleDestination" in value
      ? {
          toHaveURL: async (pattern: RegExp) => {
            const page = value as { destination: string; settleDestination(): void };
            expect(page.destination).toMatch(pattern);
            page.settleDestination();
          },
        }
      : value !== null && typeof value === "object" && "field" in value
        ? {
            toBeVisible: async () => undefined,
            toHaveAttribute: async () => undefined,
            toHaveCount: async () => undefined,
            toBeEnabled: async () => undefined,
          }
        : expect(value, message),
}));

function checkoutBoundary() {
  const field = {
    field: true,
    fill: vi.fn(),
    getAttribute: async () => "true",
    count: async () => 0,
    isVisible: async () => false,
    locator: () => field,
  };
  const page = Object.assign(new EventEmitter(), {
    goto: vi.fn(),
    locator: () => field,
    getByLabel: () => field,
    getByRole: () => field,
    getByText: () => field,
    waitForResponse: vi.fn().mockRejectedValue(new Error("Entry response was missed")),
  });
  const discover = () =>
    page.emit("response", {
      request: () => ({ method: () => "POST" }),
      url: () => "https://smoke.invalid/store/checkout/payment-methods",
      status: () => 200,
      json: async () => ({
        methods: [{ kind: "cod", code: "cod", labelKey: "payment.method.cod" }],
      }),
    });
  const smoke = {
    api: {
      json: async (path: string) =>
        path.startsWith("/store/cart")
          ? { requiresShipping: true }
          : { options: [{ available: true, kind: "store_pickup", title: "Pickup" }] },
    },
  };
  const identity = {
    email: "qa+entry@example.com",
    phone: "+380501234567",
    firstName: "QA",
    lastName: "Smoke",
  };
  return {
    page,
    discover,
    smoke: smoke as unknown as SmokeFixture,
    identity: identity as Identity,
  };
}

describe("checkout entry and early discovery", () => {
  it("fills the client-transition checkout without a second navigation and captures its immediate discovery", async () => {
    const { page, discover, smoke, identity } = checkoutBoundary();
    const tapCartCheckout = vi.fn(async () => {
      expect(page.listenerCount("response")).toBe(1);
      discover();
    });
    await completeCheckout(page as unknown as Page, smoke, identity, "uk", tapCartCheckout);
    expect(tapCartCheckout).toHaveBeenCalledOnce();
    expect(page.goto).not.toHaveBeenCalled();
    expect(page.waitForResponse).not.toHaveBeenCalled();
    expect(page.listenerCount("response")).toBe(0);
  });

  it("keeps the existing default navigation for desktop callers", async () => {
    const { page, discover, smoke, identity } = checkoutBoundary();
    page.goto.mockImplementation(async () => {
      discover();
    });
    await completeCheckout(page as unknown as Page, smoke, identity, "en");
    expect(page.goto).toHaveBeenCalledExactlyOnceWith("/en/checkout");
    expect(page.waitForResponse).not.toHaveBeenCalled();
    expect(page.listenerCount("response")).toBe(0);
  });

  it("removes the observer and propagates a failed entry action without navigating again", async () => {
    const { page, smoke, identity } = checkoutBoundary();
    await expect(
      completeCheckout(page as unknown as Page, smoke, identity, "uk", async () => {
        throw new Error("Tap transition failed");
      }),
    ).rejects.toThrow("Tap transition failed");
    expect(page.goto).not.toHaveBeenCalled();
    expect(page.listenerCount("response")).toBe(0);
  });
});

describe("account transitions finish before the next navigation", () => {
  function accountBoundary(destination: string) {
    let settled = false;
    const control = {
      field: true,
      getByRole: () => control,
    };
    const page = {
      destination,
      settleDestination: () => {
        settled = true;
      },
      goto: async (path: string) => {
        if (path.endsWith("/account")) return;
        if (!settled) throw new Error("Navigation interrupted by account destination");
      },
      getByRole: () => control,
      waitForResponse: async () => ({ status: () => 204 }),
    };
    return page;
  }

  it("does not start catalog navigation when logout has only updated the header", async () => {
    const page = accountBoundary("https://smoke.invalid/uk");
    await signOutThroughUi(page as unknown as Page, "uk");
    await expect(page.goto("/uk/catalog")).resolves.toBeUndefined();
  });

  it("waits for the registration destination before the profile navigation", async () => {
    const page = accountBoundary("https://smoke.invalid/en/account");
    await waitForAccountOverview(page as unknown as Page, "en");
    await expect(page.goto("/en/account/profile")).resolves.toBeUndefined();
  });
});
