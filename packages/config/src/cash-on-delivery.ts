/*
 * Cash-on-delivery variables of the API (ADR 0063 §1, §5, §7): `PAYMENT_COD_ENABLED`, `PAYMENT_COD_MAX_AMOUNT` and
 * `ORDER_COD_DISPATCH_TTL_HOURS`. This package does not depend on `@fluxkit/core`, so the money limit and the dispatch
 * deadline range are repeated here; `apps/api/src/orders/orders-config.spec.ts` asserts they equal core's `MAX_AMOUNT` and
 * `ORDER_COD_DISPATCH_TTL_HOURS`. No message of this file contains a value, only the variable name and a reason.
 */

/** Largest `PAYMENT_COD_MAX_AMOUNT`: core `MAX_AMOUNT` (10^12 minor units). */
export const COD_MAX_AMOUNT_LIMIT = 1_000_000_000_000;

/** Hours a COD order waits for dispatch (`ORDER_COD_DISPATCH_TTL_HOURS`); core `ORDER_COD_DISPATCH_TTL_HOURS`. */
export const ORDER_COD_DISPATCH_TTL_HOURS_RANGE = Object.freeze({ min: 1, max: 720 });
export const DEFAULT_ORDER_COD_DISPATCH_TTL_HOURS = 72;

/** `PAYMENT_COD_ENABLED` and `PAYMENT_COD_MAX_AMOUNT` as the API reads them. */
export interface CashOnDeliveryEnv {
  /**
   * NEW cash-on-delivery checkouts are offered (default false). Existing COD orders always drain: dispatch, settlement and
   * closure never read this switch.
   */
  readonly enabled: boolean;
  /** The largest COD order total in minor units of the shop currency; set whenever `enabled` is true, else `null` when unset. */
  readonly maxAmount: number | null;
}

/** The issue `loadEnv` adds when COD is switched on without its cap; `undefined` when the pair is consistent. */
export function cashOnDeliveryIssue(
  enabled: boolean,
  maxAmount: number | undefined,
): { readonly path: string[]; readonly message: string } | undefined {
  if (!enabled || maxAmount !== undefined) {
    return undefined;
  }
  return {
    path: ["PAYMENT_COD_MAX_AMOUNT"],
    message:
      "is required when PAYMENT_COD_ENABLED is true (the largest order total collected on delivery, whole minor units of SHOP_CURRENCY; there is no default)",
  };
}

export function cashOnDeliveryEnv(
  enabled: boolean,
  maxAmount: number | undefined,
): CashOnDeliveryEnv {
  return Object.freeze({ enabled, maxAmount: maxAmount ?? null });
}
