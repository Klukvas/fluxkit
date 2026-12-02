import { ROLE_PERMISSIONS } from "@fluxkit/core";
import { describe, expect, it } from "vitest";
import { couponPermissions } from "./coupon-permissions";

/**
 * Plan 15, owner answer 3A: reading coupons, their uses and the report is `orders.read`; creating, editing, activating and
 * deleting is `discounts.manage`. The UI only hides; the API refuses anyway.
 */
describe("what a role may do on the coupon screens", () => {
  it("owner and manager read and manage; the viewer neither", () => {
    for (const role of ["owner", "manager"] as const) {
      expect(couponPermissions([...ROLE_PERMISSIONS[role]]), role).toEqual({
        canRead: true,
        canManage: true,
      });
    }
    expect(couponPermissions([...ROLE_PERMISSIONS.viewer])).toEqual({
      canRead: false,
      canManage: false,
    });
  });

  it("a reader with orders.read alone gets the read-only view; nobody signed in gets nothing", () => {
    expect(couponPermissions(["orders.read"])).toEqual({ canRead: true, canManage: false });
    expect(couponPermissions(["discounts.manage"])).toEqual({ canRead: false, canManage: false });
    expect(couponPermissions(null)).toEqual({ canRead: false, canManage: false });
  });
});
