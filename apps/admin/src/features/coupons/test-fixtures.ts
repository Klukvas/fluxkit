import type { AdminCoupon, CouponReport } from "./coupon-api";

/** Test-only (imported by the specs of this folder, never by the app): a stored coupon as the admin API answers it. */
export function couponFixture(overrides: Partial<AdminCoupon> = {}): AdminCoupon {
  return {
    id: "5b2f7c1e-3a4d-4e5f-8a6b-7c8d9e0f1a2b",
    code: "SPRING10",
    type: "percentage",
    basisPoints: 1000,
    scope: "order",
    targets: [],
    allowSaleItems: false,
    active: false,
    startsAt: null,
    endsAt: null,
    totalLimit: null,
    perCustomerLimit: null,
    currencies: [],
    revision: 1,
    deleted: false,
    deletedAt: null,
    createdAt: "2026-11-30T08:00:00.000Z",
    updatedAt: "2026-11-30T09:00:00.000Z",
    ...overrides,
  };
}

/** A report whose granted savings are above the safe integer range (the API's exact integer strings). */
export function reportFixture(overrides: Partial<CouponReport> = {}): CouponReport {
  return {
    asOf: "2026-12-01T10:00:00.000Z",
    from: "2026-11-01T00:00:00.000Z",
    to: "2026-12-01T00:00:00.000Z",
    rows: [
      {
        couponId: "5b2f7c1e-3a4d-4e5f-8a6b-7c8d9e0f1a2b",
        code: "SPRING10",
        deleted: false,
        currency: "UAH",
        placements: "9100000000000003",
        uses: "9100000000000001",
        held: "1",
        released: "2",
        paid: "9100000000000000",
        grantedSavings: "9100000000000001",
        paidSavings: "9100000000000000",
      },
    ],
    refunds: [
      {
        couponId: "5b2f7c1e-3a4d-4e5f-8a6b-7c8d9e0f1a2b",
        code: "SPRING10",
        currency: "UAH",
        refunded: "500",
        external: "0",
      },
    ],
    ...overrides,
  };
}
