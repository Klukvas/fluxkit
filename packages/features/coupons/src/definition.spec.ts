import { MAX_AMOUNT } from "@fluxkit/core";
import { describe, expect, it } from "vitest";
import {
  couponTermsViolations,
  MAX_COUPON_LIMIT,
  MAX_COUPON_TARGETS,
  type CouponTerms,
} from "./definition.js";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function terms(overrides: Partial<CouponTerms> = {}): CouponTerms {
  return {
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
    deleted: false,
    currencies: [],
    ...overrides,
  };
}

const rulesOf = (input: CouponTerms) => couponTermsViolations(input).map((v) => v.rule);

/* Discounts plan 3 (types, targets, minimum/currency, dates) and 7 (`coupon`, `coupon_currency`, targets). */
describe("coupon definition rules", () => {
  it("accepts a whole-order percentage with no currency rows, limits or dates", () => {
    expect(couponTermsViolations(terms())).toEqual([]);
  });

  describe("code", () => {
    it("must already be a normalized coupon code", () => {
      expect(couponTermsViolations(terms({ code: "spring10" }))).toEqual([
        { path: "code", rule: "code_format" },
      ]);
      expect(rulesOf(terms({ code: "AB" }))).toEqual(["code_format"]);
      expect(rulesOf(terms({ code: "A".repeat(33) }))).toEqual(["code_format"]);
    });
  });

  describe("type parameters", () => {
    it("percentage needs integer basis points from 1 to 10000", () => {
      for (const ok of [1, 10_000, 2_500]) {
        expect(rulesOf(terms({ basisPoints: ok })), String(ok)).toEqual([]);
      }
      for (const bad of [0, -1, 10_001, 12.5, null, Number.NaN]) {
        expect(couponTermsViolations(terms({ basisPoints: bad })), String(bad)).toEqual([
          { path: "basisPoints", rule: "basis_points_range" },
        ]);
      }
    });

    it("basis points belong to percentage only", () => {
      expect(
        couponTermsViolations(terms({ type: "free_shipping", basisPoints: 1000, currencies: [] })),
      ).toEqual([{ path: "basisPoints", rule: "basis_points_forbidden" }]);
    });

    it("refuses an unknown type or scope", () => {
      expect(rulesOf(terms({ type: "bogo" as CouponTerms["type"] }))).toContain("type_unknown");
      expect(rulesOf(terms({ scope: "brand" as CouponTerms["scope"] }))).toContain("scope_unknown");
    });

    it("free shipping is whole-order only", () => {
      expect(
        couponTermsViolations(
          terms({ type: "free_shipping", basisPoints: null, scope: "product", targets: [ID(1)] }),
        ),
      ).toEqual([{ path: "scope", rule: "free_shipping_order_scope" }]);
      expect(rulesOf(terms({ type: "free_shipping", basisPoints: null }))).toEqual([]);
    });
  });

  describe("fixed amounts and minimums per currency", () => {
    const fixed = (currencies: CouponTerms["currencies"]) =>
      terms({ type: "fixed", basisPoints: null, currencies });

    it("fixed needs at least one currency and an amount in every currency it offers", () => {
      expect(couponTermsViolations(fixed([]))).toEqual([
        { path: "currencies", rule: "fixed_currency_required" },
      ]);
      expect(
        rulesOf(fixed([{ currency: "UAH", fixedAmount: 5000, minimumSubtotal: null }])),
      ).toEqual([]);
      expect(
        couponTermsViolations(
          fixed([
            { currency: "UAH", fixedAmount: 5000, minimumSubtotal: 10_000 },
            { currency: "EUR", fixedAmount: null, minimumSubtotal: 1000 },
          ]),
        ),
      ).toEqual([{ path: "currencies.1.fixedAmount", rule: "fixed_amount_required" }]);
    });

    it("a configured minimum must cover every fixed currency", () => {
      expect(
        couponTermsViolations(
          fixed([
            { currency: "UAH", fixedAmount: 5000, minimumSubtotal: 10_000 },
            { currency: "EUR", fixedAmount: 100, minimumSubtotal: null },
          ]),
        ),
      ).toEqual([{ path: "currencies.1.minimumSubtotal", rule: "minimum_coverage" }]);
      expect(
        rulesOf(
          fixed([
            { currency: "UAH", fixedAmount: 5000, minimumSubtotal: 0 },
            { currency: "EUR", fixedAmount: 100, minimumSubtotal: 2000 },
          ]),
        ),
      ).toEqual([]);
    });

    it("other types take minimums only (their rows restrict the currencies)", () => {
      expect(
        rulesOf(
          terms({ currencies: [{ currency: "UAH", fixedAmount: null, minimumSubtotal: 0 }] }),
        ),
      ).toEqual([]);
      expect(
        couponTermsViolations(
          terms({ currencies: [{ currency: "UAH", fixedAmount: 100, minimumSubtotal: 0 }] }),
        ),
      ).toEqual([{ path: "currencies.0.fixedAmount", rule: "fixed_amount_forbidden" }]);
    });

    it("a currency row needs an amount or a minimum", () => {
      expect(
        couponTermsViolations(
          terms({ currencies: [{ currency: "UAH", fixedAmount: null, minimumSubtotal: null }] }),
        ),
      ).toEqual([{ path: "currencies.0", rule: "currency_terms_empty" }]);
    });

    it("amounts are bounded integers: fixed positive, minimum non-negative", () => {
      const fixedRules = (fixedAmount: number) =>
        rulesOf(fixed([{ currency: "UAH", fixedAmount, minimumSubtotal: null }]));
      expect(fixedRules(1)).toEqual([]);
      expect(fixedRules(MAX_AMOUNT)).toEqual([]);
      for (const bad of [0, -5, MAX_AMOUNT + 1, 1.5]) {
        expect(fixedRules(bad), String(bad)).toEqual(["fixed_amount_range"]);
      }
      const minimumRules = (minimumSubtotal: number) =>
        rulesOf(terms({ currencies: [{ currency: "UAH", fixedAmount: null, minimumSubtotal }] }));
      expect(minimumRules(0)).toEqual([]);
      expect(minimumRules(MAX_AMOUNT)).toEqual([]);
      for (const bad of [-1, MAX_AMOUNT + 1, 0.5]) {
        expect(minimumRules(bad), String(bad)).toEqual(["minimum_range"]);
      }
    });

    it("refuses an unsupported or repeated currency", () => {
      expect(
        couponTermsViolations(
          terms({
            currencies: [
              { currency: "uah", fixedAmount: null, minimumSubtotal: 0 },
              { currency: "XYZ", fixedAmount: null, minimumSubtotal: 0 },
            ],
          }),
        ),
      ).toEqual([
        { path: "currencies.0.currency", rule: "currency_unknown" },
        { path: "currencies.1.currency", rule: "currency_unknown" },
      ]);
      expect(
        couponTermsViolations(
          terms({
            currencies: [
              { currency: "UAH", fixedAmount: null, minimumSubtotal: 0 },
              { currency: "UAH", fixedAmount: null, minimumSubtotal: 10 },
            ],
          }),
        ),
      ).toEqual([{ path: "currencies.1.currency", rule: "currency_duplicate" }]);
    });
  });

  describe("targets", () => {
    it("whole-order codes have none; the other scopes need 1 to 100 distinct UUIDs", () => {
      expect(couponTermsViolations(terms({ targets: [ID(1)] }))).toEqual([
        { path: "targets", rule: "targets_forbidden" },
      ]);
      for (const scope of ["category", "product", "variant"] as const) {
        expect(couponTermsViolations(terms({ scope, targets: [] })), scope).toEqual([
          { path: "targets", rule: "targets_required" },
        ]);
        expect(rulesOf(terms({ scope, targets: [ID(1), ID(2)] })), scope).toEqual([]);
      }
      const hundred = Array.from({ length: MAX_COUPON_TARGETS }, (_, i) => ID(i + 1));
      expect(rulesOf(terms({ scope: "product", targets: hundred }))).toEqual([]);
      expect(
        couponTermsViolations(terms({ scope: "product", targets: [...hundred, ID(101)] })),
      ).toEqual([{ path: "targets", rule: "targets_too_many" }]);
      expect(MAX_COUPON_TARGETS).toBe(100);
    });

    it("refuses a malformed or repeated target", () => {
      expect(
        couponTermsViolations(terms({ scope: "variant", targets: ["not-a-uuid", ID(1), ID(1)] })),
      ).toEqual([
        { path: "targets.0", rule: "target_format" },
        { path: "targets.2", rule: "target_duplicate" },
      ]);
      // Upper and lower case name the same UUID.
      expect(
        rulesOf(
          terms({
            scope: "variant",
            targets: [
              "AAAAAAAA-0000-4000-8000-000000000001",
              "aaaaaaaa-0000-4000-8000-000000000001",
            ],
          }),
        ),
      ).toEqual(["target_duplicate"]);
    });
  });

  describe("dates, limits and lifecycle", () => {
    it("starts strictly before it ends; either bound may be open", () => {
      const start = new Date("2030-01-01T00:00:00.000Z");
      const end = new Date("2030-02-01T00:00:00.000Z");
      expect(rulesOf(terms({ startsAt: start, endsAt: end }))).toEqual([]);
      expect(rulesOf(terms({ startsAt: start }))).toEqual([]);
      expect(rulesOf(terms({ endsAt: end }))).toEqual([]);
      expect(couponTermsViolations(terms({ startsAt: end, endsAt: start }))).toEqual([
        { path: "endsAt", rule: "dates_order" },
      ]);
      expect(rulesOf(terms({ startsAt: start, endsAt: start }))).toEqual(["dates_order"]);
      expect(couponTermsViolations(terms({ startsAt: new Date(Number.NaN) }))).toEqual([
        { path: "startsAt", rule: "date_invalid" },
      ]);
    });

    it("limits are null or positive integers that fit the column", () => {
      expect(rulesOf(terms({ totalLimit: 1, perCustomerLimit: MAX_COUPON_LIMIT }))).toEqual([]);
      for (const bad of [0, -1, 1.5, MAX_COUPON_LIMIT + 1]) {
        expect(couponTermsViolations(terms({ totalLimit: bad })), String(bad)).toEqual([
          { path: "totalLimit", rule: "limit_range" },
        ]);
        expect(couponTermsViolations(terms({ perCustomerLimit: bad })), String(bad)).toEqual([
          { path: "perCustomerLimit", rule: "limit_range" },
        ]);
      }
    });

    it("a deleted definition is inactive", () => {
      expect(rulesOf(terms({ deleted: true, active: false }))).toEqual([]);
      expect(couponTermsViolations(terms({ deleted: true, active: true }))).toEqual([
        { path: "active", rule: "deleted_active" },
      ]);
    });
  });

  it("reports every violation, in field order", () => {
    expect(
      rulesOf(
        terms({
          code: "x",
          basisPoints: 0,
          targets: [ID(1)],
          totalLimit: 0,
          deleted: true,
          active: true,
        }),
      ),
    ).toEqual([
      "code_format",
      "basis_points_range",
      "targets_forbidden",
      "limit_range",
      "deleted_active",
    ]);
  });
});
