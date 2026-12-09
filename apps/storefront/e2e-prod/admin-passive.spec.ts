import { describe, expect, it } from "vitest";
import { ADMIN_OPERATIONS } from "@fluxkit/api-client";
import { assertAdminRead, scopeDashboardCounter } from "./support/admin-policy.ts";

// The admin Start dashboard's counter reads (apps/admin/src/areas/home/workspace-model.ts). Apps must not
// import each other, so this is a copy; the live admin-readonly project loads the real dashboard and fails on drift.
const COUNTERS = [
  { operation: "listOrders", query: { status: "awaiting_payment", limit: 1, offset: 0 } },
  { operation: "listOrders", query: { status: "paid", limit: 1, offset: 0 } },
  { operation: "listPayments", query: { needsAttention: true, limit: 1 } },
  { operation: "listCustomers", query: { limit: 1, offset: 0 } },
  { operation: "listProducts", query: { status: "draft", limit: 1, offset: 0 } },
  { operation: "listProducts", query: { status: "active", limit: 1, offset: 0 } },
] as const;

const baseURL = "https://shop.example.com";
const email = "qa+offline-admin@example.com";
const manager = {
  role: "manager" as const,
  permissions: ["catalog.read", "orders.read", "customers.read"],
};

describe("admin SPA passive request compatibility", () => {
  it("allows Options ConfigGate and its paginated list with the existing exact read contract", () => {
    // OptionsPage uses ConfigGate.getConfig, then OptionsList.listOptions(limit, offset).
    for (const path of [
      "/admin/config",
      "/admin/options?limit=50&offset=0",
      "/admin/options?limit=50&offset=50",
    ])
      expect(assertAdminRead(baseURL, path, manager, [], []).pathname).toBe(
        new URL(path, baseURL).pathname,
      );
    for (const path of [
      "/admin/options?unknown=1",
      "/admin/options?limit=50&limit=1",
      "/admin/options/export/file",
      "/admin/options?search=private",
    ])
      expect(() => assertAdminRead(baseURL, path, manager, [], [])).toThrow();
  });
  it("accepts actual Start counters while restricting the customer counter to the owned alias", () => {
    for (const counter of COUNTERS) {
      const operation = ADMIN_OPERATIONS[counter.operation];
      const url = new URL(operation.path, baseURL);
      for (const [key, value] of Object.entries(counter.query))
        url.searchParams.set(key, String(value));
      const scoped = scopeDashboardCounter(baseURL, url.href, `${baseURL}/admin-ui/`, email);
      expect(assertAdminRead(baseURL, scoped.href, manager, [], [email]).pathname).toBe(
        url.pathname,
      );
      if (counter.operation === "listCustomers") {
        expect(scoped.searchParams.get("q")).toBe(email);
        expect(() => assertAdminRead(baseURL, url.href, manager, [], [email])).toThrow();
      }
    }
  });
  it("keeps permission failures, other order details and unknown reads blocked", () => {
    for (const path of [
      "/admin/users",
      "/admin/shipping/methods",
      "/admin/orders/foreign",
      "/admin/options/special/export",
      "/admin/unlisted",
    ])
      expect(() => assertAdminRead(baseURL, path, manager, [], [])).toThrow();
    expect(() =>
      assertAdminRead(
        baseURL,
        "/admin/options?limit=50&offset=0",
        { ...manager, permissions: [] },
        [],
        [],
      ),
    ).toThrow();
  });
});
