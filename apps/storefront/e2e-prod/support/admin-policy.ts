import { ADMIN_OPERATIONS } from "@fluxkit/api-client";
import { object } from "./ledger.ts";
import { safeURL } from "./runtime.ts";

export type AdminRole = "owner" | "manager" | "viewer";
export type AdminPrincipal = { role: AdminRole; permissions: readonly string[] };
export type Money = { amount: number; currency: string };
export type AdminOwnedOrder = {
  id: string;
  number: string;
  status: string;
  paymentMethod: string | null;
  total: Money;
  shipmentCount: number;
};
export type AdminCapability =
  | { kind: "create-draft"; tag: string; productTypeId: string }
  | { kind: "edit-draft" | "delete-draft"; tag: string; id: string }
  | { kind: "cancel-cod"; order: AdminOwnedOrder; reason: string }
  | { kind: "cancel-refunded"; order: AdminOwnedOrder; reason: string }
  | { kind: "refund"; order: AdminOwnedOrder; paymentId: string; amount: Money; note: string };

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** Browser-side cancellation of a read (navigation/reload), as WebKit and Chromium report it. */
const BROWSER_CANCELLED_READ_ERRORS = ["net::ERR_ABORTED", "cancelled", "Load request cancelled"];

/**
 * The admin SPA's own files (shell and hashed assets): static, query-free reads with no server-side effect.
 * Only these get one retry after a pre-response connection reset; admin API reads and writes never do.
 */
export function isRetryableAdminShellRead(method: string, url: URL): boolean {
  return method === "GET" && !url.search && /^\/admin-ui(?:\/|$)/.test(url.pathname);
}
export function isBrowserCancelledRead(method: string, errorText: string | undefined): boolean {
  return (
    ["GET", "HEAD"].includes(method) && BROWSER_CANCELLED_READ_ERRORS.includes(errorText ?? "")
  );
}

export function principal(body: unknown): AdminPrincipal {
  const me = object(body);
  const user = object(me["user"]);
  const role = user["role"];
  if (
    !["owner", "manager", "viewer"].includes(String(role)) ||
    user["isActive"] !== true ||
    !Array.isArray(me["permissions"]) ||
    !me["permissions"].every((permission) => typeof permission === "string")
  )
    throw new Error("Admin session response is invalid; details withheld.");
  return { role: role as AdminRole, permissions: me["permissions"] as string[] };
}

function exactKeys(body: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(body).length === keys.length && keys.every((key) => key in body);
}
function taggedTitle(value: unknown, tag: string): boolean {
  const title = object(value);
  return (
    exactKeys(title, ["uk", "en"]) &&
    title["uk"] === `QA Smoke ${tag}` &&
    title["en"] === `QA Smoke ${tag}`
  );
}
export function assertAdminWrite(
  who: AdminPrincipal,
  capability: AdminCapability,
  method: string,
  path: string,
  body: unknown,
  headers: Record<string, string>,
): void {
  if (headers["x-fluxkit-csrf"] !== "1" || who.role === "viewer")
    throw new Error("Admin write refused: CSRF or role boundary.");
  const data = body === undefined ? {} : object(body);
  const draft = capability.kind.endsWith("draft");
  if (
    !who.permissions.includes(
      draft ? "catalog.write" : capability.kind === "refund" ? "payments.refund" : "orders.write",
    )
  )
    throw new Error("Admin write refused: session lacks permission.");
  let allowed = false;
  switch (capability.kind) {
    case "create-draft":
      allowed =
        method === "POST" &&
        path === "/admin/products" &&
        /^smoke-[a-z0-9-]{5,100}$/.test(capability.tag) &&
        UUID.test(capability.productTypeId) &&
        exactKeys(data, ["productTypeId", "title", "slug"]) &&
        data["productTypeId"] === capability.productTypeId &&
        data["slug"] === capability.tag &&
        taggedTitle(data["title"], capability.tag);
      break;
    case "edit-draft":
      allowed =
        method === "PATCH" &&
        UUID.test(capability.id) &&
        path === `/admin/products/${capability.id}` &&
        exactKeys(data, ["title"]) &&
        taggedTitle(data["title"], `${capability.tag}-edited`);
      break;
    case "delete-draft":
      allowed =
        method === "DELETE" &&
        UUID.test(capability.id) &&
        path === `/admin/products/${capability.id}` &&
        exactKeys(data, []);
      break;
    case "cancel-cod":
      allowed =
        method === "POST" &&
        path === `/admin/orders/${capability.order.id}/cancel` &&
        UUID.test(capability.order.id) &&
        capability.order.status === "awaiting_payment" &&
        capability.order.paymentMethod === "cod" &&
        capability.order.shipmentCount === 0 &&
        exactKeys(data, ["reason"]) &&
        data["reason"] === capability.reason;
      break;
    case "cancel-refunded":
      allowed =
        who.role === "manager" &&
        method === "POST" &&
        path === `/admin/orders/${capability.order.id}/cancel` &&
        UUID.test(capability.order.id) &&
        capability.order.status === "paid" &&
        capability.order.paymentMethod === "monobank" &&
        capability.order.shipmentCount === 0 &&
        exactKeys(data, ["reason"]) &&
        data["reason"] === capability.reason;
      break;
    case "refund": {
      const amount = object(data["amount"]);
      allowed =
        who.role === "manager" &&
        method === "POST" &&
        path === `/admin/orders/${capability.order.id}/payments/${capability.paymentId}/refunds` &&
        UUID.test(capability.order.id) &&
        UUID.test(capability.paymentId) &&
        UUID.test(headers["idempotency-key"] ?? "") &&
        capability.order.status === "paid" &&
        Number.isSafeInteger(capability.amount.amount) &&
        capability.amount.amount > 0 &&
        capability.amount.currency === capability.order.total.currency &&
        exactKeys(data, ["amount", "note"]) &&
        exactKeys(amount, ["amount", "currency"]) &&
        amount["amount"] === capability.amount.amount &&
        amount["currency"] === capability.amount.currency &&
        data["note"] === capability.note;
      break;
    }
  }
  if (!allowed) throw new Error("Admin write refused: request differs from the owned operation.");
}

const READ_NAMES = [
  "getMe",
  "getConfig",
  "listUsers",
  "listProducts",
  "getProduct",
  "listProductTypes",
  "getProductType",
  "listCategories",
  "listProductPrices",
  "getProductInventory",
  "listLocations",
  "listVariants",
  "listShipments",
  "listBrands",
  "getBrand",
  "getCategory",
  "getOption",
  "getAttribute",
  "listOptions",
  "listAttributes",
  "listHomeBanners",
  "listOrders",
  "getOrder",
  "listOrderPayments",
  "listCodAttention",
  "listPayments",
  "listCustomers",
  "listShippingMethods",
  "getEmailStatus",
  "listEmailMessages",
  "listEmailTemplates",
  "listEmailSuppressions",
  "listIntegrations",
  "getIntegration",
  "getCodBankProfile",
  "listPrivacyRequests",
  "listAuditEvents",
  "getSearchStatus",
  "listSynonymGroups",
] as const satisfies readonly (keyof typeof ADMIN_OPERATIONS)[];
export function assertAdminRead(
  baseURL: string,
  raw: string,
  who: AdminPrincipal,
  orders: readonly AdminOwnedOrder[],
  customerEmails: readonly string[],
): URL {
  const url = safeURL(baseURL, raw);
  const keys = [...url.searchParams.keys()];
  if (keys.length !== new Set(keys).size)
    throw new Error("Admin read refused: duplicate query parameters.");
  const feature =
    url.pathname === "/admin/blog/posts"
      ? { permission: "catalog.read", query: ["status", "page", "limit"] }
      : url.pathname === "/admin/coupons"
        ? { permission: "orders.read", query: ["page", "limit", "active", "type", "deleted"] }
        : undefined;
  if (feature) {
    if (
      !who.permissions.includes(feature.permission) ||
      keys.some((key) => !feature.query.includes(key))
    )
      throw new Error("Admin feature read refused.");
    return url;
  }
  const operations = Object.entries(ADMIN_OPERATIONS).filter(([name]) =>
    (READ_NAMES as readonly string[]).includes(name),
  );
  const matched = operations.find(([, operation]) => {
    const pattern = new RegExp(`^${operation.path.replace(/\{[^}]+\}/g, "[^/]+")}$`);
    return operation.method === "GET" && pattern.test(url.pathname);
  });
  if (!matched) throw new Error("Admin read refused: route is outside the passive allowlist.");
  const operation = matched[1];
  if (operation.permission !== "authenticated" && !who.permissions.includes(operation.permission))
    throw new Error("Admin read refused: role permission.");
  if (
    [...url.searchParams.keys()].some(
      (key) => !(operation.query as readonly string[]).includes(key),
    )
  )
    throw new Error("Admin read refused: unknown query parameter.");
  if (
    /^\/admin\/orders\//.test(url.pathname) &&
    !orders.some((order) =>
      ["", "/payments", "/shipments"].some(
        (suffix) => url.pathname === `/admin/orders/${order.id}${suffix}`,
      ),
    )
  )
    throw new Error("Admin read refused: another order's detail.");
  if (
    url.pathname === "/admin/customers" &&
    !customerEmails.includes(url.searchParams.get("q") ?? "")
  )
    throw new Error("Admin read refused: customer search requires the owned QA email.");
  return url;
}

/** Scope the dashboard's single counter read before transport; never expose an unrelated customer row. */
export function scopeDashboardCounter(
  baseURL: string,
  raw: string,
  documentURL: string,
  qaEmail: string,
): URL {
  const url = safeURL(baseURL, raw);
  const document = safeURL(baseURL, documentURL);
  if (
    ["/admin-ui", "/admin-ui/"].includes(document.pathname) &&
    url.pathname === "/admin/customers" &&
    url.searchParams.size === 2 &&
    url.searchParams.get("limit") === "1" &&
    url.searchParams.get("offset") === "0"
  )
    url.searchParams.set("q", qaEmail);
  return url;
}
