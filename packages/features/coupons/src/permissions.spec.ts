import "reflect-metadata";
import { RequestMethod } from "@nestjs/common";
import { AdminController, RequirePermission } from "@fluxkit/api-kit";
import type { AdminPermission } from "@fluxkit/core";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { AdminCouponsController } from "./admin-coupons.controller.js";
import { StoreCouponController } from "./store-coupon.controller.js";

/*
 * Discounts plan 9 and 15 (owner answer 3A): orders.read to read campaigns, their orders and the report; discounts.manage
 * to create, change, delete and ask for a code suggestion. The API's global guard enforces what a route declares (default
 * deny; proven end to end with the real API in apps/api/src/test/feature-coupons/coupons-admin.spec.ts). This spec reads
 * what each route declares through the kit's own decorators (the metadata keys are found by applying them to probes, as
 * the blog's spec does), and checks the feature's route document lists exactly these routes (the feature's API contract:
 * the routes are not in the core OpenAPI document).
 */

/** Nest's route metadata keys (`@nestjs/common` constants `PATH_METADATA` and `METHOD_METADATA`). */
const PATH_KEY = "path";
const METHOD_KEY = "method";

class PermissionProbe {
  @RequirePermission("discounts.manage")
  handler(): void {
    return undefined;
  }
}

@AdminController("probe")
class DefaultsProbe {}

/** The metadata keys a decorator wrote, without the TypeScript design types the compiler may add. */
function decoratorKeys(target: object): unknown[] {
  return Reflect.getMetadataKeys(target).filter(
    (key) => !(typeof key === "string" && key.startsWith("design:")),
  );
}

const PERMISSION_KEYS = decoratorKeys(PermissionProbe.prototype.handler);
const PERMISSION_KEY = PERMISSION_KEYS[0];
const DEFAULTS_KEY = Reflect.getMetadataKeys(DefaultsProbe).find((key) => {
  const value: unknown = Reflect.getMetadata(key, DefaultsProbe);
  return typeof value === "object" && value !== null && "read" in value && "write" in value;
});

interface Defaults {
  read: AdminPermission;
  write: AdminPermission;
}

/** `METHOD /path` -> the permission the API's guard requires: the route's own, else the controller's default by method. */
function declaredPermissions(
  controller: abstract new (...args: never[]) => object,
): Record<string, string> {
  const prefix: unknown = Reflect.getMetadata(PATH_KEY, controller);
  const defaults = Reflect.getMetadata(DEFAULTS_KEY, controller) as Defaults | undefined;
  const table: Record<string, string> = {};
  for (const name of Object.getOwnPropertyNames(controller.prototype)) {
    const handler: unknown = (controller.prototype as Record<string, unknown>)[name];
    if (name === "constructor" || typeof handler !== "function") continue;
    const method = Reflect.getMetadata(METHOD_KEY, handler) as RequestMethod | undefined;
    if (method === undefined) continue;
    const path: unknown = Reflect.getMetadata(PATH_KEY, handler);
    const route = `${RequestMethod[method]} /${String(prefix)}${path === "/" ? "" : `/${String(path)}`}`;
    const own = Reflect.getMetadata(PERMISSION_KEY, handler) as string | undefined;
    const byMethod = method === RequestMethod.GET ? defaults?.read : defaults?.write;
    table[route] = own ?? byMethod ?? "none";
  }
  return table;
}

const API_DOC = fileURLToPath(new URL("../../../../docs/api/features-coupons.md", import.meta.url));

describe("the permission each coupons route declares (discounts plan 9 and 15)", () => {
  it("finds the kit's metadata keys through probes", () => {
    expect(PERMISSION_KEYS).toHaveLength(1);
    expect(Reflect.getMetadata(PERMISSION_KEY, PermissionProbe.prototype.handler)).toBe(
      "discounts.manage",
    );
    expect(DEFAULTS_KEY).toBeDefined();
  });

  it("reads need orders.read, every write needs discounts.manage", () => {
    expect(declaredPermissions(AdminCouponsController)).toEqual({
      "GET /admin/coupons": "orders.read",
      "GET /admin/coupons/report": "orders.read",
      "GET /admin/coupons/:id": "orders.read",
      "GET /admin/coupons/:id/uses": "orders.read",
      "POST /admin/coupons": "discounts.manage",
      "POST /admin/coupons/code-suggestions": "discounts.manage",
      "PATCH /admin/coupons/:id": "discounts.manage",
      "DELETE /admin/coupons/:id": "discounts.manage",
    });
  });

  it("declares report before :id, so report is never read as an id", () => {
    const names = Object.getOwnPropertyNames(AdminCouponsController.prototype);
    expect(names.indexOf("report")).toBeLessThan(names.indexOf("get"));
  });

  it("keeps the store routes outside /admin", () => {
    expect(declaredPermissions(StoreCouponController)).toEqual({
      "PUT /store/cart/coupon": "none",
      "DELETE /store/cart/coupon": "none",
    });
  });

  it("documents exactly these routes in docs/api/features-coupons.md, with their permission", () => {
    const doc = readFileSync(API_DOC, "utf8");
    const documented = [
      ...doc.matchAll(/^\| `(GET|POST|PUT|PATCH|DELETE) (\/[^`]+)` \| ([^|]+)\|/gm),
    ].map((match) => [
      `${match[1] ?? ""} ${(match[2] ?? "").replace(/\{(\w+)\}/g, ":$1")}`,
      (match[3] ?? "").trim(),
    ]);
    const declared = {
      ...declaredPermissions(AdminCouponsController),
      ...declaredPermissions(StoreCouponController),
    };
    expect(documented.map(([route]) => route).sort()).toEqual(Object.keys(declared).sort());
    for (const [route, auth] of documented) {
      const permission = declared[route ?? ""];
      if (permission !== "none") expect(auth, route).toContain(`\`${String(permission)}\``);
    }
  });
});
