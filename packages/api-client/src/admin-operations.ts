import type { AdminPermission } from "./admin-types.js";
import type { HttpMethod } from "./request.js";

/**
 * What `x-fluxkit-permission` in `docs/api/openapi.json` may say: a permission name the signed-in admin must hold,
 * `authenticated` (any signed-in admin), `public` (no session) or `denied` (nobody; the route is refused).
 */
export type AdminOperationPermission = AdminPermission | "authenticated" | "public" | "denied";

export type AdminBodyKind = "none" | "json" | "binary";

/** What a success answer carries: JSON (every operation but one), or a PDF file (the shipment label, ADR 0029). */
export type AdminResponseKind = "json" | "pdf";

/** One row per operation of the admin API: `docs/api/openapi.json`, every path under `/admin`. */
export interface AdminOperationSpec {
  method: HttpMethod;
  /** OpenAPI path template. */
  path: string;
  /** Success statuses the document lists. Every other 2xx is an unexpected answer. */
  successStatuses: readonly number[];
  /** The permission the API enforces, copied from `x-fluxkit-permission`. The SPA hides what the user may not do; the API decides. */
  permission: AdminOperationPermission;
  /** Whether the operation takes a request body of any kind (`bodyKind !== "none"`). */
  hasBody: boolean;
  /**
   * `json`: `application/json`. `binary`: raw bytes with `application/octet-stream`, the media upload only (ADR 0028);
   * the API refuses that type on every other admin route.
   */
  bodyKind: AdminBodyKind;
  /** Query parameter names the document lists. */
  query: readonly string[];
  /** `pdf`: the success body is the raw file (`application/pdf`), handed out as a `Blob`; `json` otherwise. */
  responseKind: AdminResponseKind;
  /** Whether the operation requires the `Idempotency-Key` header (a payment refund). */
  requiresIdempotencyKey: boolean;
}

interface OperationRow<
  Method extends HttpMethod,
  Path extends string,
  Statuses extends readonly number[],
  Permission extends AdminOperationPermission,
  Kind extends AdminBodyKind,
  Query extends readonly string[],
> extends AdminOperationSpec {
  method: Method;
  path: Path;
  successStatuses: Statuses;
  permission: Permission;
  hasBody: Kind extends "none" ? false : true;
  bodyKind: Kind;
  query: Query;
}

/**
 * Overloads (not a defaulted type parameter): TypeScript widens an inferred-from-nothing parameter to its constraint,
 * which would turn every `bodyKind: "none"` into the whole union and break the types the contract test derives.
 */
function operation<
  const Method extends HttpMethod,
  const Path extends string,
  const Statuses extends readonly number[],
  const Permission extends AdminOperationPermission,
  const Kind extends Exclude<AdminBodyKind, "none">,
  const Query extends readonly string[] = readonly [],
>(
  method: Method,
  path: Path,
  successStatuses: Statuses,
  permission: Permission,
  options: {
    body: Kind;
    query?: Query;
    response?: AdminResponseKind;
    requiresIdempotencyKey?: boolean;
  },
): OperationRow<Method, Path, Statuses, Permission, Kind, Query>;
function operation<
  const Method extends HttpMethod,
  const Path extends string,
  const Statuses extends readonly number[],
  const Permission extends AdminOperationPermission,
  const Query extends readonly string[] = readonly [],
>(
  method: Method,
  path: Path,
  successStatuses: Statuses,
  permission: Permission,
  options?: { query?: Query; response?: AdminResponseKind },
): OperationRow<Method, Path, Statuses, Permission, "none", Query>;
function operation(
  method: HttpMethod,
  path: string,
  successStatuses: readonly number[],
  permission: AdminOperationPermission,
  options: {
    body?: AdminBodyKind;
    query?: readonly string[];
    response?: AdminResponseKind;
    requiresIdempotencyKey?: boolean;
  } = {},
): AdminOperationSpec {
  const bodyKind = options.body ?? "none";
  return {
    method,
    path,
    successStatuses,
    permission,
    hasBody: bodyKind !== "none",
    bodyKind,
    query: options.query ?? [],
    responseKind: options.response ?? "json",
    requiresIdempotencyKey: options.requiresIdempotencyKey ?? false,
  };
}

const COD_BANK_PROFILE_PATH = "/admin/integrations/{id}/cod-bank-profile";

/**
 * The names are the client function names. `admin-contract.spec.ts` walks `docs/api/openapi.json` and fails when an
 * `/admin` operation is missing here, when a row has no operation in the document, or when method, path, statuses,
 * query parameters, body, CSRF header or permission differ. No store route belongs here (see `OPERATIONS`).
 */
export const ADMIN_OPERATIONS = {
  login: operation("POST", "/admin/auth/login", [200], "public", { body: "json" }),
  logout: operation("POST", "/admin/auth/logout", [204], "authenticated"),
  getMe: operation("GET", "/admin/auth/me", [200], "authenticated"),
  changePassword: operation("POST", "/admin/auth/change-password", [204], "authenticated", {
    body: "json",
  }),
  listUsers: operation("GET", "/admin/users", [200], "users.manage", {
    query: ["limit", "offset"],
  }),
  createUser: operation("POST", "/admin/users", [201], "users.manage", { body: "json" }),
  getUser: operation("GET", "/admin/users/{id}", [200], "users.manage"),
  updateUser: operation("PATCH", "/admin/users/{id}", [200], "users.manage", { body: "json" }),
  resetUserPassword: operation("POST", "/admin/users/{id}/reset-password", [204], "users.manage", {
    body: "json",
  }),
  getConfig: operation("GET", "/admin/config", [200], "authenticated"),
  /** The only binary body: the file bytes, `application/octet-stream`, `Content-Length` set by `fetch`. */
  uploadMedia: operation("POST", "/admin/media/uploads", [201], "catalog.write", {
    body: "binary",
  }),
  listCustomers: operation("GET", "/admin/customers", [200], "customers.read", {
    query: ["q", "limit", "offset"],
  }),
  getCustomer: operation("GET", "/admin/customers/{id}", [200], "customers.read"),
  updateCustomer: operation("PATCH", "/admin/customers/{id}", [200], "customers.write", {
    body: "json",
  }),
  unlockCustomer: operation("POST", "/admin/customers/{id}/unlock", [204], "customers.write"),
  getProductInventory: operation("GET", "/admin/products/{id}/inventory", [200], "catalog.read"),
  getVariantInventory: operation(
    "GET",
    "/admin/products/{id}/variants/{variantId}/inventory",
    [200],
    "catalog.read",
  ),
  adjustInventory: operation(
    "POST",
    "/admin/products/{id}/variants/{variantId}/inventory/adjustments",
    [201],
    "catalog.write",
    { body: "json" },
  ),
  listStockMovements: operation(
    "GET",
    "/admin/products/{id}/variants/{variantId}/inventory/movements",
    [200],
    "catalog.read",
    { query: ["limit", "offset"] },
  ),
  listReservations: operation(
    "GET",
    "/admin/products/{id}/variants/{variantId}/inventory/reservations",
    [200],
    "orders.read",
    { query: ["status", "limit", "offset"] },
  ),
  listLocations: operation("GET", "/admin/locations", [200], "catalog.read"),
  getSalesReport: operation("GET", "/admin/reports/sales", [200], "orders.read", {
    query: ["from", "to", "interval", "currency", "timeZone"],
  }),
  listOrders: operation("GET", "/admin/orders", [200], "orders.read", {
    query: ["customerId", "q", "placedTo", "placedFrom", "status", "offset", "limit"],
  }),
  getOrder: operation("GET", "/admin/orders/{id}", [200], "orders.read"),
  cancelOrder: operation("POST", "/admin/orders/{id}/cancel", [200], "orders.write", {
    body: "json",
  }),
  markOrderPaid: operation("POST", "/admin/orders/{id}/mark-paid", [200], "orders.write", {
    body: "json",
  }),
  listShipments: operation("GET", "/admin/orders/{id}/shipments", [200], "orders.read"),
  /** A carrier write: never retried. A `shipment.status` of `unknown` is settled with `reconcileShipment`. */
  createShipment: operation("POST", "/admin/orders/{id}/shipments", [201], "orders.write", {
    body: "json",
  }),
  recordManualShipment: operation(
    "POST",
    "/admin/orders/{id}/shipments/manual",
    [201],
    "orders.write",
    {
      body: "json",
    },
  ),
  reconcileShipment: operation(
    "POST",
    "/admin/orders/{id}/shipments/{shipmentId}/reconcile",
    [200],
    "orders.write",
  ),
  cancelShipment: operation(
    "POST",
    "/admin/orders/{id}/shipments/{shipmentId}/cancel",
    [200],
    "orders.write",
  ),
  refreshShipment: operation(
    "POST",
    "/admin/orders/{id}/shipments/{shipmentId}/refresh",
    [200],
    "orders.write",
  ),
  /** COD only (ADR 0063 §6): an operator confirms the waybill of an open carrier operation does not exist. No carrier call. */
  confirmShipmentAbsent: operation(
    "POST",
    "/admin/orders/{id}/shipments/{shipmentId}/confirm-absent",
    [200],
    "orders.write",
    { body: "json" },
  ),
  /** The only file answer: the label PDF (`application/pdf`), a `Blob` in the result. */
  getShipmentLabel: operation(
    "GET",
    "/admin/orders/{id}/shipments/{shipmentId}/label",
    [200],
    "orders.read",
    { response: "pdf" },
  ),
  markOrderFulfilled: operation("POST", "/admin/orders/{id}/mark-fulfilled", [200], "orders.write"),
  /** Cash on delivery (ADR 0063): never retried by the client; a replay of the same payout answers the settled order. */
  settleCodOrder: operation("POST", "/admin/orders/{id}/cod-settlement", [200], "orders.write", {
    body: "json",
  }),
  closeCodOrder: operation("POST", "/admin/orders/{id}/cod-closure", [200], "orders.write", {
    body: "json",
  }),
  resolveCodAttention: operation(
    "POST",
    "/admin/orders/{id}/cod-attention/{attentionId}/resolve",
    [200],
    "orders.write",
    { body: "json" },
  ),
  listCodAttention: operation("GET", "/admin/cod-attention", [200], "orders.read", {
    query: ["offset", "limit"],
  }),
  listOrderPayments: operation("GET", "/admin/orders/{id}/payments", [200], "orders.read"),
  /**
   * Moves money: never retried by the client. A replay with the same `Idempotency-Key` and body answers the same refund
   * (200) without a second provider call; `refund.status` `unknown` is settled by the API, never sent again.
   */
  refundPayment: operation(
    "POST",
    "/admin/orders/{id}/payments/{paymentId}/refunds",
    [202, 200],
    "payments.refund",
    { body: "json", requiresIdempotencyKey: true },
  ),
  resyncPayment: operation(
    "POST",
    "/admin/orders/{id}/payments/{paymentId}/resync",
    [200],
    "orders.write",
  ),
  listPayments: operation("GET", "/admin/payments", [200], "orders.read", {
    query: ["needsAttention", "limit", "cursor"],
  }),
  clearPaymentAttention: operation(
    "POST",
    "/admin/payments/{paymentId}/attention/clear",
    [200],
    "payments.refund",
  ),
  /**
   * Records money in the books from operator evidence: never retried by the client. The same outcome and evidence again
   * answers the stored resolution (200) without a second write.
   */
  resolveRefund: operation(
    "POST",
    "/admin/payments/{paymentId}/refunds/{refundId}/resolve",
    [200],
    "payments.refund",
    { body: "json" },
  ),
  createAttribute: operation("POST", "/admin/attributes", [201], "catalog.write", {
    body: "json",
  }),
  listAttributes: operation("GET", "/admin/attributes", [200], "catalog.read", {
    query: ["limit", "offset"],
  }),
  getAttribute: operation("GET", "/admin/attributes/{id}", [200], "catalog.read"),
  updateAttribute: operation("PATCH", "/admin/attributes/{id}", [200], "catalog.write", {
    body: "json",
  }),
  deleteAttribute: operation("DELETE", "/admin/attributes/{id}", [204], "catalog.write"),
  createAttributeOption: operation(
    "POST",
    "/admin/attributes/{id}/options",
    [201],
    "catalog.write",
    { body: "json" },
  ),
  updateAttributeOption: operation(
    "PATCH",
    "/admin/attributes/{id}/options/{optionId}",
    [200],
    "catalog.write",
    { body: "json" },
  ),
  deleteAttributeOption: operation(
    "DELETE",
    "/admin/attributes/{id}/options/{optionId}",
    [204],
    "catalog.write",
  ),
  createBrand: operation("POST", "/admin/brands", [201], "catalog.write", { body: "json" }),
  listBrands: operation("GET", "/admin/brands", [200], "catalog.read", {
    query: ["limit", "offset"],
  }),
  getBrand: operation("GET", "/admin/brands/{id}", [200], "catalog.read"),
  updateBrand: operation("PATCH", "/admin/brands/{id}", [200], "catalog.write", { body: "json" }),
  deleteBrand: operation("DELETE", "/admin/brands/{id}", [204], "catalog.write"),
  listHomeBanners: operation("GET", "/admin/banners", [200], "catalog.read"),
  createHomeBanner: operation("POST", "/admin/banners", [201], "catalog.write", { body: "json" }),
  reorderHomeBanners: operation("PUT", "/admin/banners/order", [200], "catalog.write", {
    body: "json",
  }),
  getHomeBanner: operation("GET", "/admin/banners/{id}", [200], "catalog.read"),
  updateHomeBanner: operation("PATCH", "/admin/banners/{id}", [200], "catalog.write", {
    body: "json",
  }),
  deleteHomeBanner: operation("DELETE", "/admin/banners/{id}", [204], "catalog.write"),
  createShippingMethod: operation("POST", "/admin/shipping/methods", [201], "shipping.manage", {
    body: "json",
  }),
  listShippingMethods: operation("GET", "/admin/shipping/methods", [200], "shipping.manage", {
    query: ["limit", "offset"],
  }),
  getShippingMethod: operation("GET", "/admin/shipping/methods/{id}", [200], "shipping.manage"),
  updateShippingMethod: operation(
    "PATCH",
    "/admin/shipping/methods/{id}",
    [200],
    "shipping.manage",
    {
      body: "json",
    },
  ),
  deleteShippingMethod: operation(
    "DELETE",
    "/admin/shipping/methods/{id}",
    [204],
    "shipping.manage",
  ),
  getShippingProviderSettings: operation(
    "GET",
    "/admin/shipping/providers/{code}/settings",
    [200],
    "shipping.manage",
  ),
  putShippingProviderSettings: operation(
    "PUT",
    "/admin/shipping/providers/{code}/settings",
    [200],
    "shipping.manage",
    { body: "json" },
  ),
  checkShippingProvider: operation(
    "POST",
    "/admin/shipping/providers/{code}/check",
    [200],
    "shipping.manage",
  ),
  privacyLookup: operation("POST", "/admin/privacy/lookup", [200], "privacy.manage", {
    body: "json",
  }),
  listPrivacyRequests: operation("GET", "/admin/privacy/requests", [200], "privacy.manage", {
    query: ["limit", "offset", "status"],
  }),
  createPrivacyRequest: operation("POST", "/admin/privacy/requests", [201], "privacy.manage", {
    body: "json",
  }),
  getPrivacyRequest: operation("GET", "/admin/privacy/requests/{id}", [200], "privacy.manage"),
  exportPrivacyRequest: operation(
    "POST",
    "/admin/privacy/requests/{id}/export",
    [200],
    "privacy.manage",
    { body: "json" },
  ),
  previewPrivacyErasure: operation(
    "POST",
    "/admin/privacy/requests/{id}/erase-preview",
    [200],
    "privacy.manage",
    { body: "json" },
  ),
  erasePrivacyRequest: operation(
    "POST",
    "/admin/privacy/requests/{id}/erase",
    [200],
    "privacy.manage",
    { body: "json" },
  ),
  rejectPrivacyRequest: operation(
    "POST",
    "/admin/privacy/requests/{id}/reject",
    [200],
    "privacy.manage",
    { body: "json" },
  ),
  listAuditEvents: operation("GET", "/admin/audit-events", [200], "users.manage", {
    query: ["limit", "offset", "action", "adminUserId", "targetKind", "targetId", "from", "to"],
  }),
  listEmailSuppressions: operation("GET", "/admin/email/suppressions", [200], "email.manage", {
    query: ["limit", "offset"],
  }),
  removeEmailSuppression: operation(
    "DELETE",
    "/admin/email/suppressions/{id}",
    [204],
    "email.manage",
  ),
  getEmailStatus: operation("GET", "/admin/email/status", [200], "email.manage"),
  sendTestEmail: operation("POST", "/admin/email/test", [202], "email.manage", { body: "json" }),
  listEmailMessages: operation("GET", "/admin/email/messages", [200], "email.manage", {
    query: [
      "limit",
      "offset",
      "status",
      "template",
      "recipient",
      "orderId",
      "customerId",
      "createdFrom",
      "createdTo",
    ],
  }),
  getEmailMessage: operation("GET", "/admin/email/messages/{id}", [200], "email.manage"),
  resendEmailMessage: operation("POST", "/admin/email/messages/{id}/resend", [202], "email.manage"),
  cancelEmailMessage: operation("POST", "/admin/email/messages/{id}/cancel", [200], "email.manage"),
  listEmailTemplates: operation("GET", "/admin/email/templates", [200], "email.manage"),
  previewEmailTemplate: operation(
    "GET",
    "/admin/email/templates/{key}/preview",
    [200],
    "email.manage",
    { query: ["locale"] },
  ),
  listIntegrations: operation("GET", "/admin/integrations", [200], "integrations.manage"),
  setEmailRouteMode: operation(
    "PUT",
    "/admin/integrations/email-route",
    [200],
    "integrations.manage",
    {
      body: "json",
    },
  ),
  getIntegration: operation("GET", "/admin/integrations/{id}", [200], "integrations.manage"),
  getCodBankProfile: operation("GET", COD_BANK_PROFILE_PATH, [200], "integrations.manage"),
  putCodBankProfile: operation("PUT", COD_BANK_PROFILE_PATH, [200], "integrations.manage", {
    body: "json",
  }),
  checkIntegration: operation(
    "POST",
    "/admin/integrations/{id}/check",
    [200],
    "integrations.manage",
    { body: "json" },
  ),
  putIntegrationSecret: operation(
    "PUT",
    "/admin/integrations/{id}/secrets/{field}",
    [200],
    "integrations.manage",
    { body: "json" },
  ),
  retireIntegrationSecret: operation(
    "POST",
    "/admin/integrations/{id}/retire-secret",
    [200],
    "integrations.manage",
    { body: "json" },
  ),
  activateIntegration: operation(
    "POST",
    "/admin/integrations/{id}/activate",
    [200],
    "integrations.manage",
    {
      body: "json",
    },
  ),
  disableIntegration: operation(
    "POST",
    "/admin/integrations/{id}/disable",
    [200],
    "integrations.manage",
    {
      body: "json",
    },
  ),
  revokeIntegrationSecret: operation(
    "POST",
    "/admin/integrations/{id}/revoke-secret",
    [200],
    "integrations.manage",
    { body: "json" },
  ),
  createCategory: operation("POST", "/admin/categories", [201], "catalog.write", { body: "json" }),
  listCategories: operation("GET", "/admin/categories", [200], "catalog.read", {
    query: ["parentId", "limit", "offset"],
  }),
  getCategory: operation("GET", "/admin/categories/{id}", [200], "catalog.read"),
  updateCategory: operation("PATCH", "/admin/categories/{id}", [200], "catalog.write", {
    body: "json",
  }),
  deleteCategory: operation("DELETE", "/admin/categories/{id}", [204], "catalog.write"),
  moveCategory: operation("POST", "/admin/categories/{id}/move", [200], "catalog.write", {
    body: "json",
  }),
  createOption: operation("POST", "/admin/options", [201], "catalog.write", { body: "json" }),
  listOptions: operation("GET", "/admin/options", [200], "catalog.read", {
    query: ["limit", "offset"],
  }),
  getOption: operation("GET", "/admin/options/{id}", [200], "catalog.read"),
  updateOption: operation("PATCH", "/admin/options/{id}", [200], "catalog.write", {
    body: "json",
  }),
  deleteOption: operation("DELETE", "/admin/options/{id}", [204], "catalog.write"),
  createOptionValue: operation("POST", "/admin/options/{id}/values", [201], "catalog.write", {
    body: "json",
  }),
  updateOptionValue: operation(
    "PATCH",
    "/admin/options/{id}/values/{valueId}",
    [200],
    "catalog.write",
    { body: "json" },
  ),
  deleteOptionValue: operation(
    "DELETE",
    "/admin/options/{id}/values/{valueId}",
    [204],
    "catalog.write",
  ),
  createProductType: operation("POST", "/admin/product-types", [201], "catalog.write", {
    body: "json",
  }),
  listProductTypes: operation("GET", "/admin/product-types", [200], "catalog.read", {
    query: ["limit", "offset"],
  }),
  getProductType: operation("GET", "/admin/product-types/{id}", [200], "catalog.read"),
  updateProductType: operation("PATCH", "/admin/product-types/{id}", [200], "catalog.write", {
    body: "json",
  }),
  deleteProductType: operation("DELETE", "/admin/product-types/{id}", [204], "catalog.write"),
  putProductTypeAttribute: operation(
    "PUT",
    "/admin/product-types/{id}/attributes/{attributeId}",
    [200, 201],
    "catalog.write",
    { body: "json" },
  ),
  removeProductTypeAttribute: operation(
    "DELETE",
    "/admin/product-types/{id}/attributes/{attributeId}",
    [204],
    "catalog.write",
  ),
  putProductTypeOption: operation(
    "PUT",
    "/admin/product-types/{id}/options/{optionId}",
    [200, 201],
    "catalog.write",
    { body: "json" },
  ),
  removeProductTypeOption: operation(
    "DELETE",
    "/admin/product-types/{id}/options/{optionId}",
    [204],
    "catalog.write",
  ),
  listVariantPrices: operation(
    "GET",
    "/admin/products/{id}/variants/{variantId}/prices",
    [200],
    "catalog.read",
  ),
  listProductPrices: operation("GET", "/admin/products/{id}/prices", [200], "catalog.read"),
  putProductPrices: operation("PUT", "/admin/products/{id}/prices", [200], "catalog.write", {
    body: "json",
  }),
  putVariantPrice: operation(
    "PUT",
    "/admin/products/{id}/variants/{variantId}/prices/{currency}",
    [200, 201],
    "catalog.write",
    { body: "json" },
  ),
  deleteVariantPrice: operation(
    "DELETE",
    "/admin/products/{id}/variants/{variantId}/prices/{currency}",
    [204],
    "catalog.write",
  ),
  createProduct: operation("POST", "/admin/products", [201], "catalog.write", { body: "json" }),
  listProducts: operation("GET", "/admin/products", [200], "catalog.read", {
    query: ["q", "brandId", "categoryId", "status", "limit", "offset"],
  }),
  getProduct: operation("GET", "/admin/products/{id}", [200], "catalog.read"),
  updateProduct: operation("PATCH", "/admin/products/{id}", [200], "catalog.write", {
    body: "json",
  }),
  deleteProduct: operation("DELETE", "/admin/products/{id}", [204], "catalog.write"),
  publishProduct: operation("POST", "/admin/products/{id}/publish", [200], "catalog.publish"),
  unpublishProduct: operation("POST", "/admin/products/{id}/unpublish", [200], "catalog.publish"),
  archiveProduct: operation("POST", "/admin/products/{id}/archive", [200], "catalog.publish"),
  restoreProduct: operation("POST", "/admin/products/{id}/restore", [200], "catalog.publish"),
  putProductCategories: operation(
    "PUT",
    "/admin/products/{id}/categories",
    [200],
    "catalog.write",
    { body: "json" },
  ),
  putProductMedia: operation("PUT", "/admin/products/{id}/media", [200], "catalog.write", {
    body: "json",
  }),
  putProductOptions: operation("PUT", "/admin/products/{id}/options", [200], "catalog.write", {
    body: "json",
  }),
  addProductOptionValue: operation(
    "POST",
    "/admin/products/{id}/options/{optionId}/values",
    [201],
    "catalog.write",
    { body: "json" },
  ),
  listVariants: operation("GET", "/admin/products/{id}/variants", [200], "catalog.read", {
    query: ["limit", "offset"],
  }),
  createVariant: operation("POST", "/admin/products/{id}/variants", [201], "catalog.write", {
    body: "json",
  }),
  generateVariants: operation(
    "POST",
    "/admin/products/{id}/variants/generate",
    [200],
    "catalog.write",
  ),
  getVariant: operation("GET", "/admin/products/{id}/variants/{variantId}", [200], "catalog.read"),
  updateVariant: operation(
    "PATCH",
    "/admin/products/{id}/variants/{variantId}",
    [200],
    "catalog.write",
    { body: "json" },
  ),
  deleteVariant: operation(
    "DELETE",
    "/admin/products/{id}/variants/{variantId}",
    [204],
    "catalog.write",
  ),
  getSearchStatus: operation("GET", "/admin/search/status", [200], "catalog.read"),
  requestSearchRebuild: operation("POST", "/admin/search/rebuild", [202], "catalog.write"),
  listSynonymGroups: operation("GET", "/admin/search/synonyms", [200], "catalog.read", {
    query: ["limit", "offset", "locale"],
  }),
  createSynonymGroup: operation("POST", "/admin/search/synonyms", [201], "catalog.write", {
    body: "json",
  }),
  updateSynonymGroup: operation("PATCH", "/admin/search/synonyms/{id}", [200], "catalog.write", {
    body: "json",
  }),
  deleteSynonymGroup: operation("DELETE", "/admin/search/synonyms/{id}", [204], "catalog.write"),
} as const satisfies Record<string, AdminOperationSpec>;

export type AdminOperationName = keyof typeof ADMIN_OPERATIONS;
