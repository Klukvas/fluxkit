import {
  evaluateDiscount,
  validateDiscountCandidate,
  type DiscountPricedLine,
  type DiscountShippingFacts,
} from "@fluxkit/core";
import { describe, expect, it } from "vitest";
import { COUPONS_SOURCE, couponEvaluation } from "./candidate.js";
import type { CouponDefinition } from "./definition.js";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NOW = new Date("2031-06-15T12:00:00.000Z");
const DIGITAL: DiscountShippingFacts = { mode: "digital_only" };

function definition(overrides: Partial<CouponDefinition> = {}): CouponDefinition {
  return {
    id: "6f1c1d64-4a8f-4c55-9a43-0c0b6f2f7a11",
    revision: 3,
    code: "SPRING10",
    type: "percentage",
    basisPoints: 1000,
    scope: "order",
    targets: [],
    allowSaleItems: false,
    active: true,
    startsAt: null,
    endsAt: null,
    totalLimit: null,
    perCustomerLimit: null,
    deleted: false,
    currencies: [],
    ...overrides,
  };
}

function line(n: number, overrides: Partial<DiscountPricedLine> = {}): DiscountPricedLine {
  return {
    variantId: ID(100 + n),
    productId: ID(200 + n),
    categoryIds: [],
    quantity: 1,
    unitAmount: 1000,
    currency: "UAH",
    ...overrides,
  };
}

const evaluate = (coupon: CouponDefinition, currency: "UAH" | "EUR" = "UAH") =>
  couponEvaluation(coupon, { now: NOW, currency });

/** The candidate a usable definition gives, or a test failure. */
function candidateOf(coupon: CouponDefinition) {
  const result = evaluate(coupon);
  if (result.kind !== "candidate") throw new Error(`expected a candidate, got ${result.kind}`);
  return result;
}

/** What core's money pipeline decides for the definition and lines (the host's evaluation, without I/O). */
function decide(
  coupon: CouponDefinition,
  lines: readonly DiscountPricedLine[],
  shipping: DiscountShippingFacts = DIGITAL,
) {
  return evaluateDiscount({
    lines,
    currency: "UAH",
    candidate: candidateOf(coupon).candidate,
    shipping,
  });
}

/* Discounts plan 5.1, 5.2 and 7: a coupon row set as the core candidate the host prices; lifecycle refusals as unavailable. */
describe("a coupon definition as a price adjuster result", () => {
  describe("the candidate and its limits", () => {
    it("percentage, whole order: core accepts the candidate unchanged", () => {
      const result = candidateOf(
        definition({ totalLimit: 50, perCustomerLimit: 2, allowSaleItems: true }),
      );
      expect(result).toEqual({
        kind: "candidate",
        candidate: {
          source: "coupons",
          definitionId: "6f1c1d64-4a8f-4c55-9a43-0c0b6f2f7a11",
          revision: 3,
          code: "SPRING10",
          benefit: { type: "percentage", basisPoints: 1000 },
          scope: { type: "order" },
          allowSaleItems: true,
        },
        limits: { totalUses: 50, usesPerCustomer: 2 },
      });
      expect(validateDiscountCandidate(result.candidate)).toEqual({
        ok: true,
        candidate: result.candidate,
      });
      expect(COUPONS_SOURCE).toBe("coupons");
    });

    it("fixed: one amount per currency row, minimums only when configured", () => {
      const result = candidateOf(
        definition({
          type: "fixed",
          basisPoints: null,
          currencies: [
            { currency: "EUR", fixedAmount: 300, minimumSubtotal: 2000 },
            { currency: "UAH", fixedAmount: 5000, minimumSubtotal: 0 },
          ],
        }),
      );
      expect(result.candidate.benefit).toEqual({
        type: "fixed",
        amounts: { EUR: 300, UAH: 5000 },
      });
      expect(result.candidate.minimums).toEqual({ EUR: 2000, UAH: 0 });
      expect(validateDiscountCandidate(result.candidate).ok).toBe(true);

      const noMinimum = candidateOf(
        definition({
          type: "fixed",
          basisPoints: null,
          currencies: [{ currency: "UAH", fixedAmount: 5000, minimumSubtotal: null }],
        }),
      );
      expect(noMinimum.candidate).not.toHaveProperty("minimums");
    });

    it("free shipping and the target scopes map to core's shape", () => {
      expect(
        candidateOf(definition({ type: "free_shipping", basisPoints: null })).candidate.benefit,
      ).toEqual({ type: "free_shipping" });
      for (const [scope, core] of [
        ["category", "categories"],
        ["product", "products"],
        ["variant", "variants"],
      ] as const) {
        const result = candidateOf(definition({ scope, targets: [ID(1), ID(2)] }));
        expect(result.candidate.scope, scope).toEqual({ type: core, ids: [ID(1), ID(2)] });
        expect(validateDiscountCandidate(result.candidate).ok).toBe(true);
      }
    });

    it("returns lower-case target ids, as the catalog stores them", () => {
      const upper = "AAAAAAAA-0000-4000-8000-000000000001";
      expect(
        candidateOf(definition({ scope: "variant", targets: [upper] })).candidate.scope,
      ).toEqual({ type: "variants", ids: [upper.toLowerCase()] });
    });
  });

  describe("unavailable (one generic answer to the shopper)", () => {
    it("a deleted, inactive, not yet started or expired definition, with a half-open [start, end)", () => {
      expect(evaluate(definition({ deleted: true, active: false }))).toEqual({
        kind: "unavailable",
      });
      expect(evaluate(definition({ active: false }))).toEqual({ kind: "unavailable" });
      expect(evaluate(definition({ startsAt: new Date(NOW.getTime() + 1) }))).toEqual({
        kind: "unavailable",
      });
      expect(evaluate(definition({ startsAt: NOW })).kind).toBe("candidate");
      expect(evaluate(definition({ endsAt: NOW }))).toEqual({ kind: "unavailable" });
      expect(evaluate(definition({ endsAt: new Date(NOW.getTime() + 1) })).kind).toBe("candidate");
    });

    it("a currency the definition does not offer", () => {
      const fixedUah = definition({
        type: "fixed",
        basisPoints: null,
        currencies: [{ currency: "UAH", fixedAmount: 500, minimumSubtotal: null }],
      });
      expect(evaluate(fixedUah, "UAH").kind).toBe("candidate");
      expect(evaluate(fixedUah, "EUR")).toEqual({ kind: "unavailable" });
      const minimumUah = definition({
        currencies: [{ currency: "UAH", fixedAmount: null, minimumSubtotal: 0 }],
      });
      expect(evaluate(minimumUah, "EUR")).toEqual({ kind: "unavailable" });
      // No rows: a percentage or free-shipping code is offered in every currency.
      expect(evaluate(definition(), "EUR").kind).toBe("candidate");
    });

    it("a stored definition that breaks a rule (rows written around the service) is never applied", () => {
      expect(evaluate(definition({ type: "fixed", basisPoints: null, currencies: [] }))).toEqual({
        kind: "unavailable",
      });
      expect(evaluate(definition({ scope: "product", targets: [] }))).toEqual({
        kind: "unavailable",
      });
      expect(evaluate(definition({ code: "ab" }))).toEqual({ kind: "unavailable" });
    });
  });

  describe("eligibility through core's money pipeline (TDD for money-related rules)", () => {
    it("category scope matches a line in a descendant category (the host gives categories with ancestors)", () => {
      const parent = ID(900);
      const coupon = definition({ scope: "category", targets: [parent] });
      const inChild = line(1, { categoryIds: [ID(901), parent] });
      const elsewhere = line(2, { categoryIds: [ID(902)] });
      expect(decide(coupon, [inChild, elsewhere])).toMatchObject({
        ok: true,
        status: "applied",
        merchandiseDiscount: { amount: 100 },
        allocations: [{ variantId: inChild.variantId, discountAmount: 100 }],
      });
    });

    it("product and variant scopes match only their targets", () => {
      const first = line(1);
      const second = line(2, { unitAmount: 3000 });
      expect(
        decide(definition({ scope: "product", targets: [second.productId] }), [first, second]),
      ).toMatchObject({ merchandiseDiscount: { amount: 300 } });
      expect(
        decide(definition({ scope: "variant", targets: [first.variantId] }), [first, second]),
      ).toMatchObject({ merchandiseDiscount: { amount: 100 } });
    });

    it("a removed target never matches and never broadens the scope", () => {
      const removed = ID(999);
      for (const scope of ["category", "product", "variant"] as const) {
        expect(
          decide(definition({ scope, targets: [removed] }), [line(1), line(2)]),
          scope,
        ).toEqual({ ok: false, reason: "no_eligible_lines", needsUsageCheck: false });
      }
    });

    it("sale items (compare-at above the price) are excluded unless the code allows them", () => {
      const sale = line(1, { unitAmount: 800, compareAtAmount: 1000 });
      const regular = line(2, { unitAmount: 2000 });
      expect(decide(definition(), [sale, regular])).toMatchObject({
        merchandiseDiscount: { amount: 200 },
      });
      expect(decide(definition({ allowSaleItems: true }), [sale, regular])).toMatchObject({
        merchandiseDiscount: { amount: 280 },
      });
      expect(decide(definition(), [sale])).toMatchObject({
        ok: false,
        reason: "no_eligible_lines",
      });
    });

    it("the minimum is checked on the eligible lines before the discount", () => {
      const coupon = definition({
        currencies: [{ currency: "UAH", fixedAmount: null, minimumSubtotal: 2000 }],
      });
      expect(decide(coupon, [line(1, { unitAmount: 1999 })])).toMatchObject({
        ok: false,
        reason: "below_minimum",
      });
      expect(decide(coupon, [line(1, { unitAmount: 2000 })])).toMatchObject({
        merchandiseDiscount: { amount: 200 },
      });
      // A sale line does not count toward the minimum of a code that excludes it.
      expect(
        decide(coupon, [
          line(1, { unitAmount: 1500 }),
          line(2, { unitAmount: 1000, compareAtAmount: 1200 }),
        ]),
      ).toMatchObject({ ok: false, reason: "below_minimum" });
    });

    it("fixed: capped at the eligible lines, never spilling over", () => {
      const coupon = definition({
        type: "fixed",
        basisPoints: null,
        scope: "variant",
        targets: [ID(101)],
        currencies: [{ currency: "UAH", fixedAmount: 5000, minimumSubtotal: null }],
      });
      expect(decide(coupon, [line(1, { unitAmount: 303 }), line(2)])).toMatchObject({
        merchandiseDiscount: { amount: 303 },
      });
    });

    it("free shipping waives a positive shop charge only, whatever the targets and sale flags", () => {
      const coupon = definition({ type: "free_shipping", basisPoints: null });
      const charge: DiscountShippingFacts = {
        mode: "method",
        payer: "shop_charge",
        price: { amount: 70, currency: "UAH" },
      };
      expect(
        decide(coupon, [line(1, { unitAmount: 800, compareAtAmount: 1000 })], charge),
      ).toMatchObject({ status: "applied", shippingDiscount: { amount: 70 } });
      expect(decide(coupon, [line(1)], DIGITAL)).toMatchObject({ status: "no_benefit" });
    });
  });
});
