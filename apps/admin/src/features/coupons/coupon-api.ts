import type { AdminResult, CallOptions, TransportOperation } from "@fluxkit/api-client";
import { adminFeatureTransport } from "../../lib/api";

/*
 * The coupons' admin routes (`docs/api/features-coupons.md`). They are not in the core API document, so they are not in the
 * client's operation table: this file describes them for the shared transport (`adminFeatureTransport`: CSRF header, time
 * limits, session signals, problem parsing). The shapes are the API's (`packages/features/coupons/src/admin-responses.ts`).
 */

export const COUPON_TYPES = ["percentage", "fixed", "free_shipping"] as const;
export type CouponType = (typeof COUPON_TYPES)[number];

export const COUPON_SCOPES = ["order", "category", "product", "variant"] as const;
export type CouponScope = (typeof COUPON_SCOPES)[number];

export const COUPON_USE_STATES = ["held", "released", "paid"] as const;
export type CouponUseState = (typeof COUPON_USE_STATES)[number];

export interface CouponTarget {
  id: string;
  /** The catalog no longer has it: it never matches a line ("target removed"). */
  removed: boolean;
}

export interface CouponCurrencyTerms {
  currency: string;
  /** Minor units; fixed codes only (then in every row). */
  fixedAmount: number | null;
  /** Minor units; the eligible merchandise must reach it. */
  minimumSubtotal: number | null;
}

export interface AdminCoupon {
  id: string;
  code: string;
  type: CouponType;
  basisPoints: number | null;
  scope: CouponScope;
  targets: CouponTarget[];
  allowSaleItems: boolean;
  active: boolean;
  startsAt: string | null;
  endsAt: string | null;
  totalLimit: number | null;
  perCustomerLimit: number | null;
  currencies: CouponCurrencyTerms[];
  revision: number;
  deleted: boolean;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CouponPage {
  items: AdminCoupon[];
  total: number;
  page: number;
  limit: number;
}

/** The terms a create or a PATCH sends (`targets` and `currencies` replace the whole set). */
export interface CouponTermsBody {
  basisPoints?: number | null;
  scope?: CouponScope;
  targets?: string[];
  allowSaleItems?: boolean;
  startsAt?: string | null;
  endsAt?: string | null;
  totalLimit?: number | null;
  perCustomerLimit?: number | null;
  currencies?: CouponCurrencyTerms[];
}

export interface CreateCouponBody extends CouponTermsBody {
  code: string;
  type: CouponType;
  scope: CouponScope;
}

export interface UpdateCouponBody extends CouponTermsBody {
  /** The revision last read; a stale one is `409 coupon_revision_stale`. */
  revision: number;
  /** `true` activates, `false` deactivates. */
  active?: boolean;
}

export interface CouponUse {
  orderId: string;
  orderNumber: string;
  placedAt: string;
  orderStatus: string;
  state: CouponUseState;
  revision: number;
  currency: string;
  merchandiseSavings: number;
  shippingSavings: number;
  savings: number;
}

export interface CouponUsePage {
  items: CouponUse[];
  total: number;
  page: number;
  limit: number;
}

/** Every count and amount an exact base-10 integer STRING (sums can pass 2^53): never `Number()` them. */
export interface CouponReportRow {
  couponId: string;
  /** `null` when the coupon row no longer exists. */
  code: string | null;
  deleted: boolean;
  currency: string;
  placements: string;
  uses: string;
  held: string;
  released: string;
  paid: string;
  grantedSavings: string;
  paidSavings: string;
}

/** Money returned on the same orders' payments, NOT attributed to the discount. */
export interface CouponReportRefunds {
  couponId: string;
  code: string | null;
  currency: string;
  refunded: string;
  external: string;
}

export interface CouponReport {
  asOf: string;
  from: string;
  to: string;
  rows: CouponReportRow[];
  refunds: CouponReportRefunds[];
}

export interface ListCouponsOptions extends CallOptions {
  page?: number;
  limit?: number;
  active?: "true" | "false";
  type?: CouponType;
  deleted?: "true" | "false";
}

export interface ListCouponUsesOptions extends CallOptions {
  page?: number;
  limit?: number;
}

export interface CouponReportOptions extends CallOptions {
  from: string;
  to: string;
}

const COUPONS = "/admin/coupons";
const COUPON = `${COUPONS}/{id}`;

export const COUPON_OPERATIONS = {
  listCoupons: {
    method: "GET",
    path: COUPONS,
    successStatuses: [200],
    query: ["page", "limit", "active", "type", "deleted"],
  },
  getCoupon: { method: "GET", path: COUPON, successStatuses: [200], query: [] },
  createCoupon: {
    method: "POST",
    path: COUPONS,
    successStatuses: [201],
    query: [],
    bodyKind: "json",
  },
  updateCoupon: {
    method: "PATCH",
    path: COUPON,
    successStatuses: [200],
    query: [],
    bodyKind: "json",
  },
  deleteCoupon: { method: "DELETE", path: COUPON, successStatuses: [204], query: [] },
  suggestCouponCode: {
    method: "POST",
    path: `${COUPONS}/code-suggestions`,
    successStatuses: [200],
    query: [],
    bodyKind: "none",
  },
  listCouponUses: {
    method: "GET",
    path: `${COUPON}/uses`,
    successStatuses: [200],
    query: ["page", "limit"],
  },
  getCouponReport: {
    method: "GET",
    path: `${COUPONS}/report`,
    successStatuses: [200],
    query: ["from", "to"],
  },
} as const satisfies Record<string, TransportOperation>;

type Result<T> = Promise<AdminResult<T>>;

/** The coupons' admin requests. `send` is the shared transport; a test passes a fake. */
export function createCouponApi(send = adminFeatureTransport) {
  const ops = COUPON_OPERATIONS;
  return {
    listCoupons: (options?: ListCouponsOptions): Result<CouponPage> =>
      send(ops.listCoupons, { options }),
    getCoupon: (id: string, options?: CallOptions): Result<AdminCoupon> =>
      send(ops.getCoupon, { pathParams: { id }, options }),
    createCoupon: (body: CreateCouponBody, options?: CallOptions): Result<AdminCoupon> =>
      send(ops.createCoupon, { body, options }),
    updateCoupon: (
      id: string,
      body: UpdateCouponBody,
      options?: CallOptions,
    ): Result<AdminCoupon> => send(ops.updateCoupon, { pathParams: { id }, body, options }),
    deleteCoupon: (id: string, options?: CallOptions): Result<undefined> =>
      send(ops.deleteCoupon, { pathParams: { id }, options }),
    suggestCouponCode: (options?: CallOptions): Result<{ code: string }> =>
      send(ops.suggestCouponCode, { options }),
    listCouponUses: (id: string, options?: ListCouponUsesOptions): Result<CouponUsePage> =>
      send(ops.listCouponUses, { pathParams: { id }, options }),
    getCouponReport: (options: CouponReportOptions): Result<CouponReport> =>
      send(ops.getCouponReport, { options }),
  };
}

export type CouponApi = ReturnType<typeof createCouponApi>;

export const couponApi: CouponApi = createCouponApi();
