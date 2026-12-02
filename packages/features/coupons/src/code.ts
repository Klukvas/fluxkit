import { normalizeDiscountCode } from "@fluxkit/core";

/**
 * A coupon code (discounts plan 7, `coupon.code`): 3 to 32 ASCII upper-case letters, digits, `_` and `-`, starting with a
 * letter or digit. Stricter than core's `DISCOUNT_CODE_PATTERN` (up to 64): every coupon code is a valid core code, not
 * the other way round. The `coupon_code_check` CHECK of the migration mirrors it.
 */
export const COUPON_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{2,31}$/;

export function isCouponCode(value: unknown): value is string {
  return typeof value === "string" && COUPON_CODE_PATTERN.test(value);
}

/**
 * Core's one normalization (ASCII trim and upper case, non-ASCII refused, never mapped), then the coupon pattern.
 * `null` for anything that can never be a coupon code.
 */
export function normalizeCouponCode(raw: unknown): string | null {
  const code = normalizeDiscountCode(raw);
  return code !== null && isCouponCode(code) ? code : null;
}

/**
 * The text of a definition's fair lock key (`pg_advisory_xact_lock[_shared](hashtextextended(<key>, 0))`, C2 review M1):
 * a placement takes it SHARED before its row `FOR SHARE`, an admin write EXCLUSIVE before its row `FOR UPDATE`. Row locks
 * have no fair queue (a stream of share lockers can starve an update for ever); this heavyweight lock does, so a waiting
 * edit holds back the placements that come after it. Keyed by the code, which never changes.
 */
export function couponLockKey(code: string): string {
  return `coupon-def:${code}`;
}
