import type { CouponCurrencyTerms, CouponDefinition } from "./definition.js";
import type { CouponRow } from "./schema.js";

/*
 * Response shapes of the coupon admin routes (`docs/api/features-coupons.md`). Instants are ISO 8601 UTC strings; amounts
 * minor units. Campaign configuration only: no customer, contact or order data here (uses and reports have their own).
 */

/** A target UUID and whether the catalog still has it (`removed`: deleted since; it never matches a line). */
export interface AdminCouponTarget {
  readonly id: string;
  readonly removed: boolean;
}

export interface AdminCoupon {
  readonly id: string;
  readonly code: string;
  readonly type: CouponDefinition["type"];
  readonly basisPoints: number | null;
  readonly scope: CouponDefinition["scope"];
  readonly targets: readonly AdminCouponTarget[];
  readonly allowSaleItems: boolean;
  readonly active: boolean;
  readonly startsAt: string | null;
  readonly endsAt: string | null;
  readonly totalLimit: number | null;
  readonly perCustomerLimit: number | null;
  readonly currencies: readonly CouponCurrencyTerms[];
  readonly revision: number;
  readonly deleted: boolean;
  readonly deletedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface Paged<T> {
  readonly items: readonly T[];
  readonly total: number;
  readonly page: number;
  readonly limit: number;
}

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

/** The stored coupon as the admin routes answer it; `existing` holds the target ids the catalog still has. */
export function adminCoupon(
  row: CouponRow,
  definition: CouponDefinition,
  existing: ReadonlySet<string>,
): AdminCoupon {
  return {
    id: row.id,
    code: row.code,
    type: definition.type,
    basisPoints: row.basisPoints,
    scope: definition.scope,
    targets: definition.targets.map((id) => ({ id, removed: !existing.has(id.toLowerCase()) })),
    allowSaleItems: row.allowSaleItems,
    active: row.active,
    startsAt: iso(row.startsAt),
    endsAt: iso(row.endsAt),
    totalLimit: row.totalLimit,
    perCustomerLimit: row.perCustomerLimit,
    currencies: definition.currencies,
    revision: row.revision,
    deleted: row.deletedAt !== null,
    deletedAt: iso(row.deletedAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** One order of a coupon (`GET /admin/coupons/{id}/uses`): ids, state and savings; never a contact or an email. */
export interface AdminCouponUse {
  readonly orderId: string;
  readonly orderNumber: string;
  readonly placedAt: string;
  readonly orderStatus: string;
  readonly state: "held" | "released" | "paid";
  readonly revision: number;
  readonly currency: string;
  readonly merchandiseSavings: number;
  readonly shippingSavings: number;
  readonly savings: number;
}

/** A report row: every count and amount an exact base-10 integer string. */
export interface AdminCouponReportRow {
  readonly couponId: string;
  /** `null` when the coupon row no longer exists (the feature's tables were dropped and created again). */
  readonly code: string | null;
  readonly deleted: boolean;
  readonly currency: string;
  readonly placements: string;
  readonly uses: string;
  readonly held: string;
  readonly released: string;
  readonly paid: string;
  readonly grantedSavings: string;
  readonly paidSavings: string;
}

export interface AdminCouponReportRefunds {
  readonly couponId: string;
  readonly code: string | null;
  readonly currency: string;
  readonly refunded: string;
  readonly external: string;
}

export interface AdminCouponReport {
  readonly asOf: string;
  readonly from: string;
  readonly to: string;
  readonly rows: readonly AdminCouponReportRow[];
  readonly refunds: readonly AdminCouponReportRefunds[];
}
