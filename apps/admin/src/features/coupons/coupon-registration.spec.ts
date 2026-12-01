import { ExtensionIcon } from "@fluxkit/ui";
import { ROLE_PERMISSIONS } from "@fluxkit/core";
import { describe, expect, it } from "vitest";
import { discountSourceLink } from "../discount-sources";
import { FEATURE_NAVIGATION, visibleNavigation } from "../../layout/navigation";
import { FEATURE_ROUTES } from "../../routes";
import { feature } from "./feature";

const ID = "5b2f7c1e-3a4d-4e5f-8a6b-7c8d9e0f1a2b";

/** How the coupons plug into the admin through their manifest (discounts plan 9 and 11, PR 5). Deleted with the slice. */
describe("the coupons' admin manifest", () => {
  it("registers four screens: reading is orders.read, creating discounts.manage", () => {
    expect(
      FEATURE_ROUTES.filter((route) => route.feature === "coupons").map((route) => [
        route.id,
        route.path,
        route.permission,
      ]),
    ).toEqual([
      ["feature.coupons.list", "/features/coupons", "orders.read"],
      ["feature.coupons.new", "/features/coupons/new", "discounts.manage"],
      ["feature.coupons.report", "/features/coupons/report", "orders.read"],
      ["feature.coupons.detail", "/features/coupons/:id", "orders.read"],
    ]);
  });

  it("adds Promo codes to the daily (sales) group after Payments, for owner and manager; never for the viewer", () => {
    expect(FEATURE_NAVIGATION.find((entry) => entry.feature === "coupons")).toEqual({
      icon: ExtensionIcon,
      feature: "coupons",
      group: "sales",
      routeId: "feature.coupons.list",
      labelKey: "features.coupons.nav",
      href: "/features/coupons",
      permission: "orders.read",
    });
    for (const role of ["owner", "manager"] as const) {
      const sales = visibleNavigation([...ROLE_PERMISSIONS[role]], ["coupons"]).find(
        (group) => group.id === "sales",
      );
      expect(sales?.items.map((item) => item.routeId).slice(-2), role).toEqual([
        "payments",
        "feature.coupons.list",
      ]);
    }
    const entries = (permissions: string[], enabled: string[]) =>
      visibleNavigation(permissions, enabled)
        .flatMap((group) => group.items)
        .filter((item) => item.routeId === "feature.coupons.list");
    expect(entries([...ROLE_PERMISSIONS.viewer], ["coupons"])).toEqual([]);
    // A reader with orders.read alone sees the entry (the read-only view).
    expect(entries(["orders.read"], ["coupons"])).toHaveLength(1);
    expect(entries([...ROLE_PERMISSIONS.owner], [])).toEqual([]);
  });

  it("links an order's coupons discount to its coupon, only while the feature is enabled", () => {
    const snapshot = { source: "coupons", sourceId: ID };
    expect(discountSourceLink(snapshot, ["coupons"], [...ROLE_PERMISSIONS.manager])).toEqual({
      href: `/features/coupons/${ID}`,
      labelKey: "features.coupons.orderLink",
    });
    expect(discountSourceLink(snapshot, [], [...ROLE_PERMISSIONS.manager])).toBeNull();
  });

  it("loads its screens and its messages as their own chunks, with the core files the screens reuse", async () => {
    for (const route of feature.routes) {
      const page = await route.load();
      expect(typeof page.Component, route.id).toBe("function");
      expect(page.messageFiles, route.id).toEqual([
        "catalog-dictionaries",
        "orders",
        "feature:coupons",
      ]);
    }
    expect((await feature.messages.en())["features.coupons.nav"]).toBe("Promo codes");
    expect((await feature.messages.uk())["features.coupons.nav"]).toBe("Промокоди");
  });
});
