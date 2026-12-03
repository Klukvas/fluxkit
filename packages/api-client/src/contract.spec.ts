import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, it } from "vitest";
import { OPERATIONS, type OperationName, type StoreClient, type StoreResult } from "./index.js";
import type { Cart, CheckoutResult, Money, Order, OrderList, ProblemDetails } from "./types.js";
import {
  compareShape,
  type OpenApiDocument,
  type OpenApiOperation,
  type Shape,
  type ShapeNode,
} from "./testing/shape.js";
import {
  accountResult,
  authResult,
  changePasswordBody,
  loginBody,
  passwordResetAccepted,
  passwordResetConfirmBody,
  passwordResetRequestBody,
  registerBody,
  updateAccountBody,
  verifyEmailBody,
} from "./testing/store-shapes/accounts.js";
import {
  createSavedAddressBody,
  patchSavedAddressBody,
  savedAddress,
  savedAddressBook,
} from "./testing/store-shapes/addresses.js";
import { addCartItemBody, cart, setQuantityBody } from "./testing/store-shapes/cart.js";
import {
  categoryList,
  type CurrentListingPage,
  homeBannerList,
  productDetail,
  productList,
  searchResult,
  searchSuggestions,
  storeConfig,
} from "./testing/store-shapes/catalog.js";
import {
  checkoutBody,
  checkoutResult,
  order,
  orderAccessBody,
  orderList,
} from "./testing/store-shapes/orders.js";
import {
  guestPaymentMethodBody,
  paymentMethodBody,
  paymentMethods,
  paymentMethodsBody,
} from "./testing/store-shapes/payment-methods.js";
import {
  createAccountOrderPaymentBody,
  createdPayment,
  createOrderPaymentBody,
  orderPaymentHandoffBody,
  orderPaymentStatusBody,
  paymentHandoff,
  paymentState,
} from "./testing/store-shapes/payments.js";
import { personalDataExport } from "./testing/store-shapes/privacy.js";
import { problemDetails } from "./testing/store-shapes/problems.js";
import {
  shippingCityPage,
  shippingOptions,
  shippingPickupPointPage,
} from "./testing/store-shapes/shipping.js";

const document = JSON.parse(
  readFileSync(new URL("../../../docs/api/openapi.json", import.meta.url), "utf8"),
) as OpenApiDocument;

// ------------------------------------------------------------------ shapes
// The shapes live in `./testing/store-shapes/`, one module per area. Every constant there is typed `Shape<T>`: change the
// hand-written type and that module stops compiling until the shape follows. The tests below then compare each shape
// with `docs/api/openapi.json`.

/** Success body per operation, typed by what the client function really returns. */
type DataOf<N extends OperationName> = Extract<
  Awaited<ReturnType<StoreClient[N]>>,
  { ok: true }
>["data"];

type CurrentIntent<T> = T extends Order
  ? T & { paymentMethod: string | null }
  : T extends OrderList
    ? Omit<T, "items"> & { items: (T["items"][number] & { paymentMethod: string | null })[] }
    : T extends CheckoutResult
      ? Omit<T, "order"> & { order: Order & { paymentMethod: string | null } }
      : T;

type CurrentResponse<N extends OperationName> = N extends "getDataExport"
  ? DataOf<N> & Required<Pick<DataOf<"getDataExport">, "addresses">>
  : DataOf<N> extends {
        items: readonly { listingKey?: string; listingOption?: unknown }[];
      }
    ? CurrentListingPage<DataOf<N>>
    : CurrentIntent<DataOf<N>>;
const RESPONSE_SHAPES: { [N in OperationName]: Shape<CurrentResponse<N>> } = {
  register: authResult,
  login: authResult,
  logout: "none",
  getAccount: accountResult,
  listSavedAddresses: savedAddressBook,
  createSavedAddress: savedAddress,
  patchSavedAddress: savedAddress,
  deleteSavedAddress: "none",
  updateAccount: accountResult,
  changePassword: "none",
  getDataExport: personalDataExport,
  deleteAccount: "none",
  requestPasswordReset: passwordResetAccepted,
  confirmPasswordReset: "none",
  confirmEmailVerification: "none",
  requestEmailVerification: "none",
  getCart: cart,
  clearCart: "none",
  addCartItem: cart,
  setCartItemQuantity: cart,
  removeCartItem: cart,
  acknowledgeCart: cart,
  checkout: checkoutResult,
  getPaymentMethods: paymentMethods,
  setOrderPaymentMethod: order,
  setAccountOrderPaymentMethod: order,
  lookupOrder: order,
  cancelOrder: order,
  listAccountOrders: orderList,
  getAccountOrder: order,
  cancelAccountOrder: order,
  createOrderPayment: createdPayment,
  getOrderPaymentStatus: paymentState,
  getOrderPaymentHandoff: paymentHandoff,
  createAccountOrderPayment: createdPayment,
  getAccountOrderPayment: paymentState,
  getAccountOrderPaymentHandoff: paymentHandoff,
  listBanners: homeBannerList,
  listCategories: categoryList,
  getConfig: storeConfig,
  listProducts: productList,
  getProduct: productDetail,
  searchProducts: searchResult,
  suggestProducts: searchSuggestions,
  getShippingOptions: shippingOptions,
  listShippingCities: shippingCityPage,
  listShippingPickupPoints: shippingPickupPointPage,
};

/** Request body per operation; `null` where the operation has none. */
const REQUEST_SHAPES: { [N in OperationName]: ShapeNode | null } = {
  register: registerBody,
  login: loginBody,
  logout: null,
  getAccount: null,
  listSavedAddresses: null,
  createSavedAddress: createSavedAddressBody,
  patchSavedAddress: patchSavedAddressBody,
  deleteSavedAddress: null,
  updateAccount: updateAccountBody,
  changePassword: changePasswordBody,
  getDataExport: null,
  deleteAccount: { object: { password: "string", confirm: { literal: true } } },
  requestPasswordReset: passwordResetRequestBody,
  confirmPasswordReset: passwordResetConfirmBody,
  confirmEmailVerification: verifyEmailBody,
  requestEmailVerification: null,
  getCart: null,
  clearCart: null,
  addCartItem: addCartItemBody,
  setCartItemQuantity: setQuantityBody,
  removeCartItem: null,
  acknowledgeCart: null,
  checkout: checkoutBody,
  getPaymentMethods: paymentMethodsBody,
  setOrderPaymentMethod: guestPaymentMethodBody,
  setAccountOrderPaymentMethod: paymentMethodBody,
  lookupOrder: orderAccessBody,
  cancelOrder: orderAccessBody,
  listAccountOrders: null,
  getAccountOrder: null,
  cancelAccountOrder: null,
  createOrderPayment: createOrderPaymentBody,
  getOrderPaymentStatus: orderPaymentStatusBody,
  getOrderPaymentHandoff: orderPaymentHandoffBody,
  createAccountOrderPayment: createAccountOrderPaymentBody,
  getAccountOrderPayment: null,
  getAccountOrderPaymentHandoff: null,
  listBanners: null,
  listCategories: null,
  getConfig: null,
  listProducts: null,
  getProduct: null,
  searchProducts: null,
  suggestProducts: null,
  getShippingOptions: null,
  listShippingCities: null,
  listShippingPickupPoints: null,
};

// ------------------------------------------------------------------- tests

function storeOperations(): Map<string, OpenApiOperation> {
  const found = new Map<string, OpenApiOperation>();
  for (const [path, item] of Object.entries(document.paths)) {
    if (!path.startsWith("/store")) continue;
    for (const [method, operation] of Object.entries(item)) {
      if (method === "parameters") continue;
      found.set(`${method.toUpperCase()} ${path}`, operation);
    }
  }
  return found;
}

const openApiOperationFor = (name: OperationName): OpenApiOperation => {
  const spec = OPERATIONS[name];
  const operation = storeOperations().get(`${spec.method} ${spec.path}`);
  if (operation === undefined)
    throw new Error(`${name}: ${spec.method} ${spec.path} is not in openapi.json`);
  return operation;
};

const names = Object.keys(OPERATIONS) as OperationName[];

describe("operations against docs/api/openapi.json", () => {
  it("covers exactly the operations under /store and no admin route", () => {
    const documented = [...storeOperations().keys()].sort();
    const implemented = names
      .map((name) => `${OPERATIONS[name].method} ${OPERATIONS[name].path}`)
      .sort();
    expect(implemented).toEqual(documented);
    expect(implemented.some((entry) => entry.includes("/admin"))).toBe(false);
  });

  it.each(names)("%s: statuses, parameters, headers and content types match", (name) => {
    const spec = OPERATIONS[name];
    const operation = openApiOperationFor(name);
    const parameters = operation.parameters ?? [];

    const successStatuses = Object.keys(operation.responses).filter((status) =>
      status.startsWith("2"),
    );
    expect(successStatuses.sort()).toEqual(spec.successStatuses.map(String).sort());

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
    const expectedHeaders = [
      ...(spec.method === "GET" ? [] : ["X-Fluxkit-CSRF"]),
      ...(spec.requiresIdempotencyKey ? ["Idempotency-Key"] : []),
    ].sort();
    expect(headerNames).toEqual(expectedHeaders);
    for (const header of parameters.filter((p) => p.in === "header"))
      expect(header.required).toBe(true);

    expect(operation.requestBody !== undefined).toBe(spec.hasBody);
    if (operation.requestBody !== undefined) {
      expect(Object.keys(operation.requestBody.content)).toEqual(["application/json"]);
    }

    for (const [status, response] of Object.entries(operation.responses)) {
      const content = Object.keys(response.content ?? {});
      if (status.startsWith("2")) {
        expect(content, `${name} ${status}`).toEqual(status === "204" ? [] : ["application/json"]);
      } else {
        expect(content, `${name} ${status}`).toEqual(["application/problem+json"]);
        expect(response.content?.["application/problem+json"]?.schema?.$ref).toBe(
          "#/components/schemas/ProblemDetailsDoc",
        );
      }
    }
  });

  it.each(names)("%s: the response and request types match the schemas", (name) => {
    const spec = OPERATIONS[name];
    const operation = openApiOperationFor(name);
    for (const status of spec.successStatuses) {
      const response = operation.responses[String(status)];
      const schema = response?.content?.["application/json"]?.schema;
      const shape = RESPONSE_SHAPES[name] as ShapeNode;
      if (status === 204) {
        expect(shape).toBe("none");
        continue;
      }
      expect(schema, `${name} ${status} schema`).toBeDefined();
      if (schema !== undefined) expect(compareShape(shape, schema, document)).toEqual([]);
    }
    const bodyShape = REQUEST_SHAPES[name];
    if (bodyShape === null) {
      expect(operation.requestBody).toBeUndefined();
    } else {
      const schema = operation.requestBody?.content["application/json"]?.schema;
      expect(schema).toBeDefined();
      if (schema !== undefined) expect(compareShape(bodyShape, schema, document)).toEqual([]);
    }
  });

  it("ProblemDetails matches ProblemDetailsDoc", () => {
    const schema = document.components.schemas.ProblemDetailsDoc;
    expect(schema).toBeDefined();
    if (schema !== undefined)
      expect(compareShape(problemDetails as ShapeNode, schema, document)).toEqual([]);
  });
});

describe("the comparison itself fails when the contract or the types drift", () => {
  const cartSchema = () => {
    const schema = structuredClone(
      document.paths["/store/cart"]?.get?.responses["200"]?.content?.["application/json"]?.schema,
    );
    if (schema === undefined) throw new Error("cart schema missing");
    return schema;
  };

  it("passes on the real document (control)", () => {
    expect(compareShape(cart as ShapeNode, cartSchema(), document)).toEqual([]);
  });

  it("detects requiresShipping changing type", () => {
    const schema = cartSchema();
    const property = schema.properties?.requiresShipping;
    if (property === undefined) throw new Error("requiresShipping missing");
    property.type = "string";
    expect(compareShape(cart as ShapeNode, schema, document)).toEqual([
      expect.stringContaining("$.requiresShipping: type is string in openapi, boolean in types"),
    ]);
  });

  it("detects a removed, added or renamed property", () => {
    const removed = cartSchema();
    delete removed.properties?.requiresShipping;
    expect(compareShape(cart as ShapeNode, removed, document).join("\n")).toContain(
      "requiresShipping: in the type, not in openapi",
    );

    const added = cartSchema();
    if (added.properties) added.properties.surprise = { type: "string" };
    expect(compareShape(cart as ShapeNode, added, document).join("\n")).toContain(
      "surprise: in openapi, not in the type",
    );
  });

  it("detects required and nullable changes and enum drift", () => {
    const optional = cartSchema();
    optional.required = (optional.required ?? []).filter((key) => key !== "requiresShipping");
    expect(compareShape(cart as ShapeNode, optional, document).join("\n")).toContain(
      "required in the type, optional in openapi",
    );

    const nullable = cartSchema();
    const lineSchema = nullable.properties?.lines?.items;
    const title = lineSchema?.properties?.variantTitle;
    if (title === undefined) throw new Error("variantTitle missing");
    title.nullable = false;
    expect(compareShape(cart as ShapeNode, nullable, document).join("\n")).toContain(
      "nullable differs",
    );

    const enumDrift = cartSchema();
    const availabilitySchema = enumDrift.properties?.lines?.items?.properties?.availability;
    if (availabilitySchema === undefined) throw new Error("availability missing");
    availabilitySchema.enum = ["in_stock", "out_of_stock"];
    expect(compareShape(cart as ShapeNode, enumDrift, document).join("\n")).toContain(
      "enum values differ",
    );
  });

  it("detects a changed union", () => {
    const schema = cartSchema();
    const notices = schema.properties?.lines?.items?.properties?.notices?.items;
    if (notices?.oneOf === undefined) throw new Error("notices oneOf missing");
    notices.oneOf = notices.oneOf.slice(1);
    expect(compareShape(cart as ShapeNode, schema, document).join("\n")).toContain("matches no");
  });
});

describe("types the storefront relies on", () => {
  it("are what the contract says", () => {
    expectTypeOf<Cart["freeShipping"]>().toEqualTypeOf<{
      threshold: Money;
      remaining: Money;
    } | null>();
    expectTypeOf<Cart["requiresShipping"]>().toEqualTypeOf<boolean>();
    expectTypeOf<Cart["purchasable"]>().toEqualTypeOf<boolean>();
    expectTypeOf<Money["amount"]>().toEqualTypeOf<number>();
    expectTypeOf<ProblemDetails["cart"]>().toEqualTypeOf<Cart | undefined>();
    expectTypeOf<CheckoutResult["accessToken"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Order["status"]>().toEqualTypeOf<
      "awaiting_payment" | "paid" | "fulfilled" | "cancelled" | "expired" | "fulfilled_unpaid"
    >();
    expectTypeOf<Awaited<ReturnType<StoreClient["getCart"]>>>().toEqualTypeOf<StoreResult<Cart>>();
  });
});
