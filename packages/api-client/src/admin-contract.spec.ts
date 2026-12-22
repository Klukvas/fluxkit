import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ADMIN_OPERATIONS,
  CSRF_HEADER,
  OPERATIONS,
  type AdminClient,
  type AdminOperationName,
  type AdminOperationPermission,
} from "./index.js";
import type { AdminOrder, AdminOrderList } from "./admin-types.js";
import type * as Admin from "./admin-types.js";
import {
  compareShape,
  type OpenApiDocument,
  type OpenApiOperation,
  type Shape,
  type ShapeNode,
} from "./testing/shape.js";
import { paginated } from "./testing/admin-shapes/common.js";
import { adminUser, adminUserList, loginResult, me } from "./testing/admin-shapes/auth.js";
import { config, mediaUpload } from "./testing/admin-shapes/config.js";
import { customer, customerList } from "./testing/admin-shapes/customers.js";
import {
  adjustInventoryResult,
  locationList,
  productInventory,
  reservationList,
  stockMovementList,
  variantInventory,
} from "./testing/admin-shapes/inventory.js";
import { salesReport } from "./testing/admin-shapes/reports.js";
import { codAttentionList, order, orderList } from "./testing/admin-shapes/orders.js";
import { shipment, shipmentCreateResult, shipmentList } from "./testing/admin-shapes/shipments.js";
import {
  payment,
  paymentList,
  paymentPage,
  refundResolutionResult,
  refundResult,
} from "./testing/admin-shapes/payments.js";
import {
  attribute,
  attributeList,
  attributeOption,
  attributeWithOptions,
} from "./testing/admin-shapes/attributes.js";
import {
  shippingMethod,
  shippingMethodList,
  shippingProviderCheck,
  shippingProviderSettings,
} from "./testing/admin-shapes/shipping.js";
import {
  emailMessage,
  emailMessageDetail,
  emailMessageId,
  emailMessageList,
  emailPreview,
  emailStatusResult,
  emailSuppression,
  emailTemplateList,
} from "./testing/admin-shapes/email.js";
import { auditEventList } from "./testing/admin-shapes/audit-log.js";
import {
  emailRoute,
  getCodBankProfile,
  putCodBankProfile,
  integrationDetail,
  integrationList,
} from "./testing/admin-shapes/integrations.js";
import { brand, brandList } from "./testing/admin-shapes/brands.js";
import { homeBanner, homeBannerList } from "./testing/admin-shapes/home-banners.js";
import {
  searchRebuild,
  searchStatus,
  synonymGroup,
  synonymGroupList,
} from "./testing/admin-shapes/search.js";
import { category, categoryList } from "./testing/admin-shapes/categories.js";
import {
  option,
  optionList,
  optionValue,
  optionWithValues,
} from "./testing/admin-shapes/options.js";
import {
  productType,
  productTypeDetail,
  productTypeList,
  typeAttributeAssignment,
  typeOptionAssignment,
} from "./testing/admin-shapes/product-types.js";
import { price, priceList } from "./testing/admin-shapes/prices.js";
import {
  generateResult,
  product,
  productList,
  variant,
  variantList,
} from "./testing/admin-shapes/products.js";
import {
  erasurePreview,
  personalDataExport,
  privacyLookup,
  privacyRequest,
} from "./testing/admin-shapes/privacy.js";
import { body } from "./testing/admin-shapes/request-bodies.js";

const document = JSON.parse(
  readFileSync(new URL("../../../docs/api/openapi.json", import.meta.url), "utf8"),
) as OpenApiDocument & {
  paths: Record<string, Record<string, OpenApiOperation & { "x-fluxkit-permission"?: string }>>;
};

// ------------------------------------------------------------------ shapes
// The shapes live in `./testing/admin-shapes/`, one module per area. Every constant there is typed `Shape<T>`: change a
// hand-written type and that module stops compiling until the shape follows. The tests below then compare each shape
// with `docs/api/openapi.json`.

// ------------------------------------------------- per-operation shape tables

/** Success body per operation, typed by what the client function really returns. */
type DataOf<N extends AdminOperationName> = Extract<
  Awaited<ReturnType<AdminClient[N]>>,
  { ok: true }
>["data"];

/** `[string, string]` for a path with two placeholders: the path parameters come first in every client function. */
type Placeholders<P extends string> = P extends `${string}{${string}}${infer Rest}`
  ? [string, ...Placeholders<Rest>]
  : [];

/** The JSON body parameter of the client function; `never` for an operation whose body is not JSON. */
type JsonBodyOf<N extends AdminOperationName> =
  (typeof ADMIN_OPERATIONS)[N]["bodyKind"] extends "json"
    ? Parameters<AdminClient[N]> extends [
        ...Placeholders<(typeof ADMIN_OPERATIONS)[N]["path"]>,
        infer B,
        ...unknown[],
      ]
      ? B
      : never
    : never;

/** `null` without a body, `"binary"` for raw bytes (checked against the `string`/`binary` schema), a `Shape` for JSON. */
type RequestShapeOf<N extends AdminOperationName> =
  (typeof ADMIN_OPERATIONS)[N]["bodyKind"] extends "none"
    ? null
    : (typeof ADMIN_OPERATIONS)[N]["bodyKind"] extends "binary"
      ? "binary"
      : Shape<JsonBodyOf<N>>;

/** `"pdf"` for the one file answer (the label `Blob`, checked against the `string`/`binary` schema), a `Shape` for JSON. */
type ResponseShapeOf<N extends AdminOperationName> = N extends "getShipmentLabel"
  ? "pdf"
  : N extends "exportPrivacyRequest"
    ? Shape<DataOf<N> & Required<Pick<DataOf<"exportPrivacyRequest">, "addresses">>>
    : Shape<
        DataOf<N> extends AdminOrder
          ? DataOf<N> & { paymentMethod: string | null }
          : DataOf<N> extends AdminOrderList
            ? Omit<DataOf<N>, "items"> & {
                items: (AdminOrderList["items"][number] & { paymentMethod: string | null })[];
              }
            : DataOf<N>
      >;

const RESPONSE_SHAPES: { [N in AdminOperationName]: ResponseShapeOf<N> } = {
  login: loginResult,
  logout: "none",
  getMe: me,
  changePassword: "none",
  listUsers: adminUserList,
  createUser: adminUser,
  getUser: adminUser,
  updateUser: adminUser,
  resetUserPassword: "none",
  getConfig: config,
  uploadMedia: mediaUpload,
  listCustomers: customerList,
  getCustomer: customer,
  updateCustomer: customer,
  unlockCustomer: "none",
  getProductInventory: productInventory,
  getVariantInventory: variantInventory,
  adjustInventory: adjustInventoryResult,
  listStockMovements: stockMovementList,
  listReservations: reservationList,
  listLocations: locationList,
  getSalesReport: salesReport,
  listOrders: orderList,
  getOrder: order,
  cancelOrder: order,
  markOrderPaid: order,
  markOrderFulfilled: order,
  settleCodOrder: order,
  closeCodOrder: order,
  resolveCodAttention: order,
  listCodAttention: codAttentionList,
  listShipments: shipmentList,
  createShipment: shipmentCreateResult,
  recordManualShipment: shipment,
  reconcileShipment: shipment,
  cancelShipment: shipment,
  refreshShipment: shipment,
  confirmShipmentAbsent: shipment,
  getShipmentLabel: "pdf",
  listOrderPayments: paymentList,
  refundPayment: refundResult,
  resyncPayment: payment,
  listPayments: paymentPage,
  clearPaymentAttention: payment,
  resolveRefund: refundResolutionResult,
  createAttribute: attribute,
  listAttributes: attributeList,
  getAttribute: attributeWithOptions,
  updateAttribute: attribute,
  deleteAttribute: "none",
  createAttributeOption: attributeOption,
  updateAttributeOption: attributeOption,
  deleteAttributeOption: "none",
  createShippingMethod: shippingMethod,
  listShippingMethods: shippingMethodList,
  getShippingMethod: shippingMethod,
  updateShippingMethod: shippingMethod,
  deleteShippingMethod: "none",
  getShippingProviderSettings: shippingProviderSettings,
  putShippingProviderSettings: shippingProviderSettings,
  checkShippingProvider: shippingProviderCheck,
  listEmailSuppressions: paginated(emailSuppression),
  removeEmailSuppression: "none",
  getEmailStatus: emailStatusResult,
  sendTestEmail: emailMessageId,
  listEmailMessages: emailMessageList,
  listAuditEvents: auditEventList,
  listIntegrations: integrationList,
  setEmailRouteMode: emailRoute,
  getIntegration: integrationDetail,
  getCodBankProfile,
  putCodBankProfile,
  checkIntegration: {
    object: {
      versionId: "string",
      code: { enum: ["ok", "invalid_credentials", "unavailable", "rate_limited", "not_supported"] },
      checkedAt: "string",
      retryAfterSeconds: { optional: "integer" },
    },
  } satisfies Shape<Admin.AdminIntegrationCheck>,
  putIntegrationSecret: integrationDetail,
  retireIntegrationSecret: integrationDetail,
  activateIntegration: integrationDetail,
  disableIntegration: integrationDetail,
  revokeIntegrationSecret: integrationDetail,
  privacyLookup,
  listPrivacyRequests: paginated(privacyRequest),
  createPrivacyRequest: privacyRequest,
  getPrivacyRequest: privacyRequest,
  exportPrivacyRequest: personalDataExport,
  previewPrivacyErasure: erasurePreview,
  erasePrivacyRequest: privacyRequest,
  rejectPrivacyRequest: privacyRequest,
  getEmailMessage: emailMessageDetail,
  resendEmailMessage: emailMessageId,
  cancelEmailMessage: emailMessage,
  listEmailTemplates: emailTemplateList,
  previewEmailTemplate: emailPreview,
  createBrand: brand,
  listBrands: brandList,
  getBrand: brand,
  updateBrand: brand,
  deleteBrand: "none",
  listHomeBanners: homeBannerList,
  createHomeBanner: homeBanner,
  reorderHomeBanners: homeBannerList,
  getHomeBanner: homeBanner,
  updateHomeBanner: homeBanner,
  deleteHomeBanner: "none",
  getSearchStatus: searchStatus,
  requestSearchRebuild: searchRebuild,
  listSynonymGroups: synonymGroupList,
  createSynonymGroup: synonymGroup,
  updateSynonymGroup: synonymGroup,
  deleteSynonymGroup: "none",
  createCategory: category,
  listCategories: categoryList,
  getCategory: category,
  updateCategory: category,
  deleteCategory: "none",
  moveCategory: category,
  createOption: option,
  listOptions: optionList,
  getOption: optionWithValues,
  updateOption: option,
  deleteOption: "none",
  createOptionValue: optionValue,
  updateOptionValue: optionValue,
  deleteOptionValue: "none",
  createProductType: productType,
  listProductTypes: productTypeList,
  getProductType: productTypeDetail,
  updateProductType: productType,
  deleteProductType: "none",
  putProductTypeAttribute: typeAttributeAssignment,
  removeProductTypeAttribute: "none",
  putProductTypeOption: typeOptionAssignment,
  removeProductTypeOption: "none",
  listVariantPrices: priceList,
  listProductPrices: priceList,
  putProductPrices: priceList,
  putVariantPrice: price,
  deleteVariantPrice: "none",
  createProduct: product,
  listProducts: productList,
  getProduct: product,
  updateProduct: product,
  deleteProduct: "none",
  publishProduct: product,
  unpublishProduct: product,
  archiveProduct: product,
  restoreProduct: product,
  putProductCategories: product,
  putProductMedia: product,
  putProductOptions: product,
  addProductOptionValue: product,
  listVariants: variantList,
  createVariant: variant,
  generateVariants: generateResult,
  getVariant: variant,
  updateVariant: variant,
  deleteVariant: "none",
};

/** Request body per operation, typed by the body parameter of the client function; `null` where there is none. */
const REQUEST_SHAPES: { [N in AdminOperationName]: RequestShapeOf<N> } = {
  login: body.login,
  logout: null,
  getMe: null,
  changePassword: body.changePassword,
  listUsers: null,
  createUser: body.createUser,
  getUser: null,
  updateUser: body.updateUser,
  resetUserPassword: body.resetUserPassword,
  getConfig: null,
  uploadMedia: "binary",
  listCustomers: null,
  getCustomer: null,
  updateCustomer: body.updateCustomer,
  unlockCustomer: null,
  getProductInventory: null,
  getVariantInventory: null,
  adjustInventory: body.adjustInventory,
  listStockMovements: null,
  listReservations: null,
  listLocations: null,
  getSalesReport: null,
  listOrders: null,
  getOrder: null,
  cancelOrder: body.cancelOrder,
  markOrderPaid: body.markOrderPaid,
  markOrderFulfilled: null,
  settleCodOrder: body.settleCodOrder,
  closeCodOrder: body.closeCodOrder,
  resolveCodAttention: body.resolveCodAttention,
  listCodAttention: null,
  listShipments: null,
  createShipment: body.createShipment,
  recordManualShipment: body.recordManualShipment,
  reconcileShipment: null,
  cancelShipment: null,
  refreshShipment: null,
  confirmShipmentAbsent: body.confirmShipmentAbsent,
  getShipmentLabel: null,
  listOrderPayments: null,
  refundPayment: body.refundPayment,
  resyncPayment: null,
  listPayments: null,
  clearPaymentAttention: null,
  resolveRefund: body.resolveRefund,
  createAttribute: body.createAttribute,
  listAttributes: null,
  getAttribute: null,
  updateAttribute: body.updateAttribute,
  deleteAttribute: null,
  createAttributeOption: body.createAttributeOption,
  updateAttributeOption: body.updateAttributeOption,
  deleteAttributeOption: null,
  createShippingMethod: body.createShippingMethod,
  listShippingMethods: null,
  getShippingMethod: null,
  updateShippingMethod: body.updateShippingMethod,
  deleteShippingMethod: null,
  getShippingProviderSettings: null,
  putShippingProviderSettings: body.putShippingProviderSettings,
  checkShippingProvider: null,
  listEmailSuppressions: null,
  removeEmailSuppression: null,
  getEmailStatus: null,
  sendTestEmail: body.sendTestEmail,
  listEmailMessages: null,
  listAuditEvents: null,
  listIntegrations: null,
  setEmailRouteMode: body.setEmailRouteMode,
  getIntegration: null,
  getCodBankProfile: null,
  putCodBankProfile: body.putCodBankProfile,
  checkIntegration: body.checkIntegration,
  putIntegrationSecret: body.putIntegrationSecret,
  retireIntegrationSecret: body.retireIntegrationSecret,
  activateIntegration: body.activateIntegration,
  disableIntegration: body.disableIntegration,
  revokeIntegrationSecret: body.revokeIntegrationSecret,
  privacyLookup: body.privacyLookup,
  listPrivacyRequests: null,
  createPrivacyRequest: body.createPrivacyRequest,
  getPrivacyRequest: null,
  exportPrivacyRequest: body.exportPrivacyRequest,
  previewPrivacyErasure: body.exportPrivacyRequest,
  erasePrivacyRequest: body.erasePrivacyRequest,
  rejectPrivacyRequest: body.rejectPrivacyRequest,
  getEmailMessage: null,
  resendEmailMessage: null,
  cancelEmailMessage: null,
  listEmailTemplates: null,
  previewEmailTemplate: null,
  createBrand: body.createBrand,
  listBrands: null,
  getBrand: null,
  updateBrand: body.updateBrand,
  deleteBrand: null,
  listHomeBanners: null,
  createHomeBanner: body.createHomeBanner,
  reorderHomeBanners: body.reorderHomeBanners,
  getHomeBanner: null,
  updateHomeBanner: body.updateHomeBanner,
  deleteHomeBanner: null,
  getSearchStatus: null,
  requestSearchRebuild: null,
  listSynonymGroups: null,
  createSynonymGroup: body.createSynonymGroup,
  updateSynonymGroup: body.updateSynonymGroup,
  deleteSynonymGroup: null,
  createCategory: body.createCategory,
  listCategories: null,
  getCategory: null,
  updateCategory: body.updateCategory,
  deleteCategory: null,
  moveCategory: body.moveCategory,
  createOption: body.createOption,
  listOptions: null,
  getOption: null,
  updateOption: body.updateOption,
  deleteOption: null,
  createOptionValue: body.createOptionValue,
  updateOptionValue: body.updateOptionValue,
  deleteOptionValue: null,
  createProductType: body.createProductType,
  listProductTypes: null,
  getProductType: null,
  updateProductType: body.updateProductType,
  deleteProductType: null,
  putProductTypeAttribute: body.putProductTypeAttribute,
  removeProductTypeAttribute: null,
  putProductTypeOption: body.putProductTypeOption,
  removeProductTypeOption: null,
  listVariantPrices: null,
  listProductPrices: null,
  putProductPrices: body.putProductPrices,
  putVariantPrice: body.putVariantPrice,
  deleteVariantPrice: null,
  createProduct: body.createProduct,
  listProducts: null,
  getProduct: null,
  updateProduct: body.updateProduct,
  deleteProduct: null,
  publishProduct: null,
  unpublishProduct: null,
  archiveProduct: null,
  restoreProduct: null,
  putProductCategories: body.putProductCategories,
  putProductMedia: body.putProductMedia,
  putProductOptions: body.putProductOptions,
  addProductOptionValue: body.addProductOptionValue,
  listVariants: null,
  createVariant: body.createVariant,
  generateVariants: null,
  getVariant: null,
  updateVariant: body.updateVariant,
  deleteVariant: null,
};

// ------------------------------------------------------------------- tests

type DocumentOperation = OpenApiOperation & { "x-fluxkit-permission"?: string };

function adminOperations(): Map<string, DocumentOperation> {
  const found = new Map<string, DocumentOperation>();
  for (const [path, item] of Object.entries(document.paths)) {
    if (!path.startsWith("/admin")) continue;
    for (const [method, operation] of Object.entries(item)) {
      if (method === "parameters") continue;
      found.set(`${method.toUpperCase()} ${path}`, operation);
    }
  }
  return found;
}

const operationFor = (name: AdminOperationName): DocumentOperation => {
  const spec = ADMIN_OPERATIONS[name];
  const operation = adminOperations().get(`${spec.method} ${spec.path}`);
  if (operation === undefined)
    throw new Error(`${name}: ${spec.method} ${spec.path} is not in openapi.json`);
  return operation;
};

const names = Object.keys(ADMIN_OPERATIONS) as AdminOperationName[];
const KNOWN_PERMISSIONS: readonly AdminOperationPermission[] = [
  "catalog.read",
  "catalog.write",
  "catalog.publish",
  "users.manage",
  "orders.read",
  "orders.write",
  "customers.read",
  "customers.write",
  "shipping.manage",
  "email.manage",
  "payments.refund",
  "privacy.manage",
  "integrations.manage",
  "discounts.manage",
  "authenticated",
  "public",
  "denied",
];

describe("ADMIN_OPERATIONS against docs/api/openapi.json", () => {
  it("covers exactly the operations under /admin: every one, and nothing extra", () => {
    const documented = [...adminOperations().keys()].sort();
    const implemented = names
      .map((name) => `${ADMIN_OPERATIONS[name].method} ${ADMIN_OPERATIONS[name].path}`)
      .sort();
    expect(implemented).toEqual(documented);
    expect(documented.length).toBeGreaterThan(0);
  });

  it("only the media upload takes raw bytes, with catalog.write; every other body is JSON", () => {
    const binary = names.filter((name) => ADMIN_OPERATIONS[name].bodyKind === "binary");
    expect(binary).toEqual(["uploadMedia"]);
    expect(ADMIN_OPERATIONS.uploadMedia).toMatchObject({
      method: "POST",
      path: "/admin/media/uploads",
      successStatuses: [201],
      permission: "catalog.write",
      hasBody: true,
      bodyKind: "binary",
    });
  });

  it("only the shipment label answers a file (a PDF), with orders.read; every other success is JSON", () => {
    const files = names.filter((name) => ADMIN_OPERATIONS[name].responseKind === "pdf");
    expect(files).toEqual(["getShipmentLabel"]);
    expect(ADMIN_OPERATIONS.getShipmentLabel).toMatchObject({
      method: "GET",
      path: "/admin/orders/{id}/shipments/{shipmentId}/label",
      successStatuses: [200],
      permission: "orders.read",
      bodyKind: "none",
      responseKind: "pdf",
    });
  });

  it("shares no operation with the store table and lists no store route", () => {
    const store = new Set(Object.values(OPERATIONS).map((s) => `${s.method} ${s.path}`));
    for (const name of names) {
      const spec = ADMIN_OPERATIONS[name];
      expect(store.has(`${spec.method} ${spec.path}`)).toBe(false);
      expect(spec.path.startsWith("/admin/")).toBe(true);
    }
  });

  it("every operation name is also a client function name, and the response and request tables have a row each", () => {
    expect(Object.keys(RESPONSE_SHAPES).sort()).toEqual([...names].sort());
    expect(Object.keys(REQUEST_SHAPES).sort()).toEqual([...names].sort());
  });

  it.each(names)("%s: statuses, parameters, header, permission and content types match", (name) => {
    const spec = ADMIN_OPERATIONS[name];
    const operation = operationFor(name);
    const parameters = operation.parameters ?? [];

    expect(
      Object.keys(operation.responses)
        .filter((status) => status.startsWith("2"))
        .sort(),
    ).toEqual(spec.successStatuses.map(String).sort());

    expect(
      parameters
        .filter((p) => p.in === "query")
        .map((p) => p.name)
        .sort(),
    ).toEqual([...spec.query].sort());
    const placeholders = [...spec.path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
    expect(
      parameters
        .filter((p) => p.in === "path")
        .map((p) => p.name)
        .sort(),
    ).toEqual(placeholders.sort());

    const headerNames = parameters
      .filter((p) => p.in === "header")
      .map((p) => p.name)
      .sort();
    expect(headerNames).toEqual(
      [
        ...(spec.method === "GET" ? [] : [CSRF_HEADER]),
        ...(spec.requiresIdempotencyKey ? ["Idempotency-Key"] : []),
      ].sort(),
    );
    for (const header of parameters.filter((p) => p.in === "header"))
      expect(header.required).toBe(true);

    expect(operation["x-fluxkit-permission"]).toBe(spec.permission);
    expect(KNOWN_PERMISSIONS).toContain(spec.permission);

    expect(operation.requestBody !== undefined).toBe(spec.bodyKind !== "none");
    expect(spec.hasBody).toBe(spec.bodyKind !== "none");
    if (operation.requestBody !== undefined) {
      expect(Object.keys(operation.requestBody.content)).toEqual([
        spec.bodyKind === "binary" ? "application/octet-stream" : "application/json",
      ]);
      expect(operation.requestBody.required).toBe(true);
    }

    for (const [status, response] of Object.entries(operation.responses)) {
      const content = Object.keys(response.content ?? {});
      if (status.startsWith("2")) {
        const success = spec.responseKind === "pdf" ? "application/pdf" : "application/json";
        expect(content, `${name} ${status}`).toEqual(status === "204" ? [] : [success]);
      } else {
        expect(content, `${name} ${status}`).toEqual(["application/problem+json"]);
        expect(response.content?.["application/problem+json"]?.schema?.$ref).toBe(
          "#/components/schemas/ProblemDetailsDoc",
        );
      }
    }
  });

  it.each(names)("%s: the response and request types match the schemas", (name) => {
    const spec = ADMIN_OPERATIONS[name];
    const operation = operationFor(name);
    for (const status of spec.successStatuses) {
      const schema = operation.responses[String(status)]?.content?.["application/json"]?.schema;
      const shape = RESPONSE_SHAPES[name] as ShapeNode | "pdf";
      if (status === 204) {
        expect(shape).toBe("none");
        continue;
      }
      if (shape === "pdf") {
        expect(spec.responseKind).toBe("pdf");
        expect(
          operation.responses[String(status)]?.content?.["application/pdf"]?.schema,
        ).toMatchObject({ type: "string", format: "binary" });
        continue;
      }
      expect(schema, `${name} ${status} schema`).toBeDefined();
      if (schema !== undefined) expect(compareShape(shape, schema, document)).toEqual([]);
    }
    const bodyShape = REQUEST_SHAPES[name] as ShapeNode | "binary" | null;
    if (bodyShape === null) {
      expect(operation.requestBody).toBeUndefined();
    } else if (bodyShape === "binary") {
      expect(spec.bodyKind).toBe("binary");
      const schema = operation.requestBody?.content["application/octet-stream"]?.schema;
      expect(schema).toMatchObject({ type: "string", format: "binary" });
    } else {
      const schema = operation.requestBody?.content["application/json"]?.schema;
      expect(schema).toBeDefined();
      if (schema !== undefined) expect(compareShape(bodyShape, schema, document)).toEqual([]);
    }
  });
});

describe("the comparison fails when an admin type drifts from the contract", () => {
  const productSchema = () => {
    const schema = structuredClone(
      document.paths["/admin/products/{id}"]?.get?.responses["200"]?.content?.["application/json"]
        ?.schema,
    );
    if (schema === undefined) throw new Error("product schema missing");
    return schema;
  };
  const configSchema = () => {
    const schema = structuredClone(
      document.paths["/admin/config"]?.get?.responses["200"]?.content?.["application/json"]?.schema,
    );
    if (schema === undefined) throw new Error("config schema missing");
    return schema;
  };

  it("passes on the real document (control)", () => {
    expect(compareShape(product as ShapeNode, productSchema(), document)).toEqual([]);
    expect(compareShape(config as ShapeNode, configSchema(), document)).toEqual([]);
  });

  it("detects a changed, removed or added field", () => {
    const schema = configSchema();
    const exponent = schema.properties?.supportedCurrencies?.items?.properties?.exponent;
    if (exponent === undefined) throw new Error("exponent missing");
    exponent.type = "string";
    expect(compareShape(config as ShapeNode, schema, document).join("\n")).toContain(
      "supportedCurrencies[].exponent: type is string in openapi, integer in types",
    );

    const removed = configSchema();
    delete removed.properties?.lowStockThreshold;
    expect(compareShape(config as ShapeNode, removed, document).join("\n")).toContain(
      "lowStockThreshold: in the type, not in openapi",
    );

    const added = configSchema();
    if (added.properties) added.properties.surprise = { type: "string" };
    expect(compareShape(config as ShapeNode, added, document).join("\n")).toContain(
      "surprise: in openapi, not in the type",
    );
  });

  it("detects nullable, required and enum changes", () => {
    const nullable = productSchema();
    const brandId = nullable.properties?.brandId;
    if (brandId === undefined) throw new Error("brandId missing");
    brandId.nullable = false;
    expect(compareShape(product as ShapeNode, nullable, document).join("\n")).toContain(
      "nullable differs",
    );

    const required = productSchema();
    required.required = (required.required ?? []).filter((key) => key !== "status");
    expect(compareShape(product as ShapeNode, required, document).join("\n")).toContain(
      "required in the type, optional in openapi",
    );

    const enumDrift = productSchema();
    const status = enumDrift.properties?.status;
    if (status === undefined) throw new Error("status missing");
    status.enum = ["draft", "active"];
    expect(compareShape(product as ShapeNode, enumDrift, document).join("\n")).toContain(
      "enum values differ",
    );
  });

  it("detects a boolean literal that drifts (the shipping check result)", () => {
    const schema = structuredClone(
      document.paths["/admin/shipping/providers/{code}/check"]?.post?.responses["200"]?.content?.[
        "application/json"
      ]?.schema,
    );
    if (schema === undefined) throw new Error("check schema missing");
    expect(compareShape(shippingProviderCheck as ShapeNode, schema, document)).toEqual([]);
    const ok = schema.oneOf?.[0]?.properties?.ok;
    if (ok === undefined) throw new Error("ok missing");
    expect(compareShape({ literal: true }, ok, document)).toEqual([]);
    (ok as { enum?: unknown }).enum = [false];
    expect(compareShape({ literal: true }, ok, document).join("\n")).toContain(
      "openapi is not the boolean literal true",
    );
  });

  it("an attribute value schema that gains a constraint no longer matches 'any JSON'", () => {
    const schema = productSchema();
    const attributes = schema.properties?.attributes;
    if (attributes === undefined) throw new Error("attributes missing");
    attributes.additionalProperties = { type: "string" };
    expect(compareShape(product as ShapeNode, schema, document).join("\n")).toContain(
      "openapi constrains the value",
    );
  });
});

it("requires both sales dates, currency and time zone and defaults to daily", () => {
  const parameters = operationFor("getSalesReport").parameters ?? [];
  expect(
    parameters
      .filter((p) => p.required)
      .map((p) => p.name)
      .sort(),
  ).toEqual(["currency", "from", "timeZone", "to"]);
  expect(parameters.find((p) => p.name === "interval")).toMatchObject({
    required: false,
    schema: { enum: ["day", "month"], default: "day" },
  });
});
