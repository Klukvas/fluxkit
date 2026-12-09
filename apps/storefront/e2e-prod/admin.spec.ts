import { afterEach, describe, expect, it } from "vitest";
import { existsSync, lstatSync, readFileSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { AdminJournal } from "./support/admin-journal.ts";
import {
  assertAdminRead,
  assertAdminWrite,
  isBrowserCancelledRead,
  principal,
  scopeDashboardCounter,
  type AdminCapability,
  type AdminOwnedOrder,
} from "./support/admin-policy.ts";
import { bindOwnedOrder } from "./support/admin.ts";
import { loadAdminState, privateAdminPath } from "./support/admin-state.ts";
import { Ledger } from "./support/ledger.ts";

const baseURL = "https://shop.example.com";
const config = { baseURL, emailTemplate: "qa+{tag}@example.com" };
const uuid = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const manager = {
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
const order: AdminOwnedOrder = {
  id: uuid,
  number: "QA-123",
  status: "awaiting_payment",
  paymentMethod: "cod",
  total: { amount: 100, currency: "UAH" },
  shipmentCount: 0,
};
const paths: string[] = [];
afterEach(() => {
  for (const path of paths.splice(0)) if (existsSync(path)) unlinkSync(path);
});
function ledger(): Ledger {
  const ledger = new Ledger(config, undefined, `admin-offline-${randomUUID()}`);
  paths.push(ledger.path);
  return ledger;
}
function journal(ledger: Ledger): AdminJournal {
  const journal = new AdminJournal(ledger.path, baseURL);
  paths.push(journal.path, `${journal.path}.claim`);
  return journal;
}
const csrf = { "x-fluxkit-csrf": "1", "idempotency-key": uuid };
const tag = "smoke-offline-draft";
const create: AdminCapability = { kind: "create-draft", tag, productTypeId: uuid };
const body = {
  productTypeId: uuid,
  title: { uk: `QA Smoke ${tag}`, en: `QA Smoke ${tag}` },
  slug: tag,
};

describe("browser-cancelled reads", () => {
  it("ignores reads a navigation or reload cancelled in WebKit and Chromium", () => {
    expect(isBrowserCancelledRead("GET", "cancelled")).toBe(true);
    expect(isBrowserCancelledRead("GET", "net::ERR_ABORTED")).toBe(true);
    expect(isBrowserCancelledRead("HEAD", "Load request cancelled")).toBe(true);
  });

  it("still counts writes, transport errors and unknown failures", () => {
    expect(isBrowserCancelledRead("POST", "cancelled")).toBe(false);
    expect(isBrowserCancelledRead("GET", "net::ERR_CONNECTION_RESET")).toBe(false);
    expect(isBrowserCancelledRead("GET", undefined)).toBe(false);
  });
});

describe("admin exact role and passive boundaries", () => {
  it("takes role and permissions only from exact authenticated me shape", () => {
    expect(
      principal({ user: { role: "viewer", isActive: true }, permissions: ["catalog.read"] }),
    ).toEqual({ role: "viewer", permissions: ["catalog.read"] });
    for (const input of [
      { role: "owner", permissions: [] },
      { user: { role: "owner", isActive: false }, permissions: [] },
      { user: { role: "root", isActive: true }, permissions: [] },
    ])
      expect(() => principal(input)).toThrow();
  });
  it("allows passive reads by actual permission and refuses other order/customer details", () => {
    expect(
      assertAdminRead(baseURL, `/admin/orders/${uuid}/payments`, manager, [order], []).pathname,
    ).toContain(uuid);
    expect(
      assertAdminRead(
        baseURL,
        "/admin/customers?q=qa%2Bsmoke%40example.com",
        manager,
        [],
        ["qa+smoke@example.com"],
      ).pathname,
    ).toBe("/admin/customers");
    for (const path of [
      `/admin/orders/${other}`,
      `/admin/customers/${uuid}`,
      "/admin/customers",
      "/admin/customers?q=another@example.com",
      "/admin/products?unexpected=1",
      "/admin/orders/x/payments/y/resync",
      "https://foreign.example/admin/auth/me",
      "/admin/orders/%2e%2e",
    ])
      expect(() => assertAdminRead(baseURL, path, manager, [order], [])).toThrow();
    expect(() => assertAdminRead(baseURL, "/admin/users", manager, [], [])).toThrow();
  });
  it("scopes the exact home counter to QA before HTTP and refuses all other unscoped customer reads", () => {
    const raw = "/admin/customers?limit=1&offset=0";
    const email = "qa+smoke-admin@example.com";
    const forwarded = scopeDashboardCounter(baseURL, raw, `${baseURL}/admin-ui/`, email);
    expect(forwarded.searchParams.get("q")).toBe(email);
    expect(assertAdminRead(baseURL, forwarded.href, manager, [], [email]).pathname).toBe(
      "/admin/customers",
    );
    expect(
      scopeDashboardCounter(baseURL, raw, `${baseURL}/admin-ui/customers`, email).searchParams.has(
        "q",
      ),
    ).toBe(false);
    for (const path of [
      raw,
      "/admin/customers?limit=2&offset=0",
      "/admin/customers?limit=1&offset=0&q=other",
      `/admin/customers/${uuid}`,
    ])
      expect(() => assertAdminRead(baseURL, path, manager, [], [])).toThrow();
  });
  it("binds one exact current-run order number and refuses missing, duplicate and foreign associations", () => {
    const saved = ledger();
    const intent = saved.beginCheckout({}, randomUUID());
    saved.capture(intent, { order: { number: order.number }, accessToken: "A".repeat(43) });
    const item = { ...order, shipments: [] };
    expect(bindOwnedOrder(saved, order.number, { items: [item] }).id).toBe(uuid);
    for (const items of [[], [item, item], [{ ...item, id: "bad" }]])
      expect(() => bindOwnedOrder(saved, order.number, { items })).toThrow();
    expect(() => bindOwnedOrder(saved, "ANOTHER", { items: [item] })).toThrow();
  });
});

describe("admin mutations are exact one-operation capabilities", () => {
  it("permits the tagged draft CRUD without publish, prices, stock or another product", () => {
    expect(() =>
      assertAdminWrite(manager, create, "POST", "/admin/products", body, csrf),
    ).not.toThrow();
    expect(() =>
      assertAdminWrite(
        manager,
        { kind: "edit-draft", id: uuid, tag },
        "PATCH",
        `/admin/products/${uuid}`,
        { title: { uk: `QA Smoke ${tag}-edited`, en: `QA Smoke ${tag}-edited` } },
        csrf,
      ),
    ).not.toThrow();
    expect(() =>
      assertAdminWrite(
        manager,
        { kind: "delete-draft", id: uuid, tag },
        "DELETE",
        `/admin/products/${uuid}`,
        undefined,
        csrf,
      ),
    ).not.toThrow();
    for (const mutation of [
      { ...body, status: "active" },
      { ...body, slug: "existing" },
      { ...body, title: { en: "Other", uk: "Other" } },
    ])
      expect(() =>
        assertAdminWrite(manager, create, "POST", "/admin/products", mutation, csrf),
      ).toThrow();
    for (const path of [
      `/admin/products/${uuid}/publish`,
      `/admin/products/${other}`,
      `/admin/products/${uuid}/prices`,
      `/admin/products/${uuid}/inventory`,
      "/admin/shipping/methods",
      "/admin/integrations/email-route",
      "/admin/users",
      "/admin/search/reindex",
      "/admin/privacy/requests",
      "/admin/banners",
      "/admin/categories",
      "/admin/auth/login",
      "/admin/auth/change-password",
    ])
      expect(() => assertAdminWrite(manager, create, "POST", path, body, csrf)).toThrow();
  });
  it("refuses viewers, missing permissions, CSRF and mismatched methods before transport", () => {
    expect(() =>
      assertAdminWrite(
        { ...manager, role: "viewer" },
        create,
        "POST",
        "/admin/products",
        body,
        csrf,
      ),
    ).toThrow();
    expect(() =>
      assertAdminWrite(
        { ...manager, permissions: [] },
        create,
        "POST",
        "/admin/products",
        body,
        csrf,
      ),
    ).toThrow();
    expect(() => assertAdminWrite(manager, create, "POST", "/admin/products", body, {})).toThrow();
    expect(() =>
      assertAdminWrite(manager, create, "PATCH", "/admin/products", body, csrf),
    ).toThrow();
  });
  it("allows only own awaiting COD cancellation without shipment", () => {
    const capability: AdminCapability = { kind: "cancel-cod", order, reason: "QA smoke cleanup" };
    expect(() =>
      assertAdminWrite(
        manager,
        capability,
        "POST",
        `/admin/orders/${uuid}/cancel`,
        { reason: capability.reason },
        csrf,
      ),
    ).not.toThrow();
    for (const changed of [
      { ...order, status: "paid" },
      { ...order, paymentMethod: "monobank" },
      { ...order, shipmentCount: 1 },
    ])
      expect(() =>
        assertAdminWrite(
          manager,
          { ...capability, order: changed },
          "POST",
          `/admin/orders/${uuid}/cancel`,
          { reason: capability.reason },
          csrf,
        ),
      ).toThrow();
    for (const path of [
      `/admin/orders/${other}/cancel`,
      `/admin/orders/${uuid}/mark-paid`,
      `/admin/orders/${uuid}/mark-fulfilled`,
      `/admin/orders/${uuid}/shipments`,
    ])
      expect(() =>
        assertAdminWrite(manager, capability, "POST", path, { reason: capability.reason }, csrf),
      ).toThrow();
  });
  it("requires exact manager, payment id, integer amount/currency and idempotency key for refund", () => {
    const capability: AdminCapability = {
      kind: "refund",
      order: { ...order, status: "paid", paymentMethod: "monobank" },
      paymentId: other,
      amount: order.total,
      note: "QA authorized TEST refund",
    };
    const payload = { amount: order.total, note: capability.note };
    const path = `/admin/orders/${uuid}/payments/${other}/refunds`;
    expect(() => assertAdminWrite(manager, capability, "POST", path, payload, csrf)).not.toThrow();
    expect(() =>
      assertAdminWrite({ ...manager, role: "owner" }, capability, "POST", path, payload, csrf),
    ).toThrow();
    for (const amount of [
      { amount: 0, currency: "UAH" },
      { amount: 1.1, currency: "UAH" },
      { amount: 101, currency: "UAH" },
      { amount: 100, currency: "EUR" },
    ])
      expect(() =>
        assertAdminWrite(manager, capability, "POST", path, { ...payload, amount }, csrf),
      ).toThrow();
    expect(() =>
      assertAdminWrite(manager, capability, "POST", path, payload, {
        ...csrf,
        "idempotency-key": "bad",
      }),
    ).toThrow();
  });
});

describe("durable private admin claims", () => {
  it("persists before sending, refuses overlapping invocations and unresolved actions after restart", () => {
    const saved = ledger();
    const first = journal(saved);
    expect(() => new AdminJournal(saved.path, baseURL)).toThrow(/claimed/);
    const id = first.begin(create);
    expect(lstatSync(first.path).mode & 0o077).toBe(0);
    expect(readFileSync(first.path, "utf8")).toContain('"pending"');
    expect(() => first.begin(create)).toThrow(/Unresolved/);
    expect(() => first.close()).toThrow(/uncertain/);
    expect(() => new AdminJournal(saved.path, baseURL)).toThrow();
    expect(id).toMatch(/^[a-f0-9-]+$/);
  });
  it("reads the completed journal after acquiring claim and never repeats create/refund", () => {
    const saved = ledger();
    const first = journal(saved);
    const id = first.begin(create);
    first.confirm(id, uuid);
    first.confirm(first.begin({ kind: "delete-draft", tag, id: uuid }));
    first.close();
    const second = journal(saved);
    expect(second.entries).toHaveLength(2);
    expect(() => second.begin(create)).toThrow(/already attempted/);
    second.close();
  });
  it("retains a run with a confirmed but unremoved draft so cleanup cannot be reported complete", () => {
    const saved = ledger();
    const actions = journal(saved);
    actions.confirm(actions.begin(create), uuid);
    expect(() => actions.assertComplete()).toThrow(/draft/);
  });
  it("refuses external state paths, broad readable files and ledger/state collision without reading credentials", () => {
    const saved = ledger();
    expect(() => privateAdminPath("/etc/credentials.json")).toThrow();
    const prior = process.env["PROD_SMOKE_ADMIN_STATE"];
    try {
      process.env["PROD_SMOKE_ADMIN_STATE"] = saved.path;
      expect(() => loadAdminState()).toThrow(/private/);
    } finally {
      if (prior === undefined) delete process.env["PROD_SMOKE_ADMIN_STATE"];
      else process.env["PROD_SMOKE_ADMIN_STATE"] = prior;
    }
  });
});
