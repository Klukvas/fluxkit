import { canAccess } from "../../permissions";
import { useSession } from "../../session/session-context";

/**
 * What the signed-in role may do on the coupon screens (discounts plan 15, owner answer 3A): read coupons, their uses and
 * the report with `orders.read`; create, edit, activate, deactivate and delete with `discounts.manage` (every write screen
 * also reads the coupon, so it needs both). A control is rendered only when allowed; the API decides anyway.
 */
export interface CouponPermissions {
  canRead: boolean;
  canManage: boolean;
}

export function couponPermissions(permissions: readonly string[] | null): CouponPermissions {
  const canRead = canAccess(permissions, "orders.read");
  return { canRead, canManage: canRead && canAccess(permissions, "discounts.manage") };
}

export function useCouponPermissions(): CouponPermissions {
  const session = useSession();
  return couponPermissions(session.state.me?.permissions ?? null);
}
