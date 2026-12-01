import { describe, expect, it } from "vitest";
import {
  couponCreateBody,
  couponFormFrom,
  couponPatchBody,
  emptyCouponForm,
  parseCouponForm,
  withScope,
  withType,
  type CouponFormContext,
  type CouponFormValues,
} from "./coupon-form";
import { couponFixture } from "./test-fixtures";

const KYIV: CouponFormContext = {
  timeZone: "Europe/Kyiv",
  exponentOf: (currency) => (currency === "JPY" ? 0 : 2),
};

function form(overrides: Partial<CouponFormValues> = {}): CouponFormValues {
  return { ...emptyCouponForm(), code: "spring-10", percent: "10", ...overrides };
}

function terms(values: CouponFormValues) {
  const parsed = parseCouponForm(values, KYIV);
  if (!parsed.ok) throw new Error(`unexpected issues: ${JSON.stringify(parsed.issues)}`);
  return parsed.terms;
}

function issues(values: CouponFormValues) {
  const parsed = parseCouponForm(values, KYIV);
  if (parsed.ok) throw new Error("expected issues");
  return Object.fromEntries(
    Object.entries(parsed.issues).map(([path, descriptor]) => [path, descriptor?.key]),
  );
}

describe("a new coupon", () => {
  it("starts as a whole-order percentage code without limits, dates or currencies", () => {
    expect(emptyCouponForm()).toEqual({
      code: "",
      type: "percentage",
      percent: "",
      scope: "order",
      targets: [],
      allowSaleItems: false,
      startsAt: "",
      endsAt: "",
      totalLimit: "",
      perCustomerLimit: "",
      currencies: [],
    });
  });

  it("is sent with exact basis points and UTC dates (never `active`: a coupon is created inactive)", () => {
    const values = form({
      percent: "12.5",
      startsAt: "2026-12-01T10:00",
      endsAt: "2027-01-01T00:00",
      totalLimit: "500",
      perCustomerLimit: "1",
      currencies: [{ currency: "UAH", fixedAmount: "", minimumSubtotal: "1000.50" }],
    });
    expect(couponCreateBody(values, terms(values))).toEqual({
      code: "spring-10",
      type: "percentage",
      basisPoints: 1250,
      scope: "order",
      targets: [],
      allowSaleItems: false,
      startsAt: "2026-12-01T08:00:00.000Z",
      endsAt: "2026-12-31T22:00:00.000Z",
      totalLimit: 500,
      perCustomerLimit: 1,
      currencies: [{ currency: "UAH", fixedAmount: null, minimumSubtotal: 100_050 }],
    });
  });

  it("sends a fixed code's amount in minor units per currency, by each currency's exponent", () => {
    const values = form({
      type: "fixed",
      percent: "",
      currencies: [
        { currency: "UAH", fixedAmount: "150.25", minimumSubtotal: "" },
        { currency: "JPY", fixedAmount: "1500", minimumSubtotal: "0" },
      ],
    });
    const body = couponCreateBody(values, terms(values));
    expect(body.basisPoints).toBeNull();
    expect(body.currencies).toEqual([
      { currency: "UAH", fixedAmount: 15_025, minimumSubtotal: null },
      { currency: "JPY", fixedAmount: 1500, minimumSubtotal: 0 },
    ]);
  });

  it("free shipping is always whole-order", () => {
    const picked = withScope(form(), "product");
    expect(withType({ ...picked, targets: ["a"] }, "free_shipping", "UAH")).toMatchObject({
      type: "free_shipping",
      scope: "order",
      targets: [],
    });
    const values = withType(form(), "free_shipping", "UAH");
    expect(couponCreateBody(values, terms(values))).toMatchObject({
      type: "free_shipping",
      basisPoints: null,
      scope: "order",
    });
  });

  it("switching to a fixed code adds the shop currency when no currency is listed; a scope change clears the targets", () => {
    expect(withType(form(), "fixed", "UAH").currencies).toEqual([
      { currency: "UAH", fixedAmount: "", minimumSubtotal: "" },
    ]);
    const listed = form({
      currencies: [{ currency: "EUR", fixedAmount: "", minimumSubtotal: "5" }],
    });
    expect(withType(listed, "fixed", "UAH").currencies).toEqual(listed.currencies);
    expect(withScope(form({ scope: "product", targets: ["a", "b"] }), "variant")).toMatchObject({
      scope: "variant",
      targets: [],
    });
  });
});

describe("local checks before a save (the API checks again)", () => {
  it("needs a code of the API's pattern after trimming and upper-casing", () => {
    expect(issues(form({ code: "" }))).toMatchObject({
      code: "features.coupons.form.codeRequired",
    });
    expect(issues(form({ code: "ab" }))).toMatchObject({
      code: "features.coupons.reason.code_format",
    });
    expect(issues(form({ code: "знижка" }))).toMatchObject({
      code: "features.coupons.reason.code_format",
    });
    expect(parseCouponForm(form({ code: "  winter_sale-2026 " }), KYIV).ok).toBe(true);
  });

  it("explains a percent it cannot read", () => {
    expect(issues(form({ percent: "" }))).toEqual({
      basisPoints: "features.coupons.percent.empty",
    });
    expect(issues(form({ percent: "12,5" }))).toEqual({
      basisPoints: "features.coupons.percent.comma_separator",
    });
    expect(issues(form({ percent: "150" }))).toEqual({
      basisPoints: "features.coupons.percent.out_of_range",
    });
  });

  it("needs 1 to 100 targets outside the whole-order scope", () => {
    expect(issues(form({ scope: "category" }))).toEqual({
      targets: "features.coupons.reason.targets_required",
    });
    const many = Array.from({ length: 101 }, (_, index) => `id-${String(index)}`);
    expect(issues(form({ scope: "product", targets: many }))).toEqual({
      targets: "features.coupons.reason.targets_too_many",
    });
    expect(parseCouponForm(form({ scope: "variant", targets: many.slice(0, 100) }), KYIV).ok).toBe(
      true,
    );
  });

  it("checks the dates: readable, and the end after the start", () => {
    expect(issues(form({ startsAt: "2026-02-30T10:00" }))).toEqual({
      startsAt: "features.coupons.form.dateInvalid",
    });
    expect(issues(form({ startsAt: "2026-12-01T10:00", endsAt: "2026-12-01T10:00" }))).toEqual({
      endsAt: "features.coupons.reason.dates_order",
    });
    expect(parseCouponForm(form({ endsAt: "2026-12-01T10:00" }), KYIV).ok).toBe(true);
  });

  it("limits are whole numbers from 1 to 2 147 483 647, or empty for none", () => {
    for (const bad of ["0", "-1", "1.5", "2147483648", "1e3", "99999999999999999999"]) {
      expect(issues(form({ totalLimit: bad })), bad).toEqual({
        totalLimit: "features.coupons.reason.limit_range",
      });
    }
    expect(terms(form({ totalLimit: " 2147483647 ", perCustomerLimit: "" }))).toMatchObject({
      totalLimit: 2_147_483_647,
      perCustomerLimit: null,
    });
  });

  it("checks each currency row: amounts by the currency's exponent, no duplicate, a fixed code's amount", () => {
    const fixed = form({ type: "fixed", percent: "" });
    expect(issues(fixed)).toEqual({
      currencies: "features.coupons.reason.fixed_currency_required",
    });
    expect(
      issues({
        ...fixed,
        currencies: [
          { currency: "UAH", fixedAmount: "", minimumSubtotal: "" },
          { currency: "UAH", fixedAmount: "0", minimumSubtotal: "1.234" },
          { currency: "JPY", fixedAmount: "10.5", minimumSubtotal: "-1" },
        ],
      }),
    ).toEqual({
      "currencies.0.fixedAmount": "features.coupons.reason.fixed_amount_required",
      "currencies.1.currency": "features.coupons.reason.currency_duplicate",
      "currencies.1.fixedAmount": "features.coupons.reason.fixed_amount_range",
      "currencies.1.minimumSubtotal": "features.coupons.money.too_many_decimals",
      "currencies.2.fixedAmount": "features.coupons.money.too_many_decimals",
      "currencies.2.minimumSubtotal": "features.coupons.money.negative_amount",
    });
    // A percentage code's row restricts the currencies; it needs a minimum (0 for none).
    expect(
      issues(form({ currencies: [{ currency: "UAH", fixedAmount: "", minimumSubtotal: "" }] })),
    ).toEqual({
      "currencies.0.minimumSubtotal": "features.coupons.reason.currency_terms_empty",
    });
  });
});

describe("an edit", () => {
  const stored = couponFixture({
    basisPoints: 1250,
    scope: "product",
    targets: [
      { id: "11111111-1111-4111-8111-111111111111", removed: false },
      { id: "22222222-2222-4222-8222-222222222222", removed: true },
    ],
    startsAt: "2026-12-01T08:00:30.000Z",
    endsAt: null,
    totalLimit: 10,
    currencies: [{ currency: "UAH", fixedAmount: null, minimumSubtotal: 100_050 }],
    revision: 4,
  });

  it("shows the stored coupon in the fields (percent, wall clock, amounts as typed text)", () => {
    expect(couponFormFrom(stored, KYIV)).toEqual({
      code: "SPRING10",
      type: "percentage",
      percent: "12.5",
      scope: "product",
      targets: ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"],
      allowSaleItems: false,
      startsAt: "2026-12-01T10:00",
      endsAt: "",
      totalLimit: "10",
      perCustomerLimit: "",
      currencies: [{ currency: "UAH", fixedAmount: "", minimumSubtotal: "1000.50" }],
    });
  });

  it("sends only what changed, always with the revision it read; untouched dates are never re-sent", () => {
    const initial = couponFormFrom(stored, KYIV);
    // The stored start has seconds the field cannot show: unchanged text sends nothing.
    expect(couponPatchBody(initial, initial, KYIV, 4)).toEqual({ revision: 4 });
    const edited = { ...initial, totalLimit: "", percent: "15", allowSaleItems: true };
    expect(couponPatchBody(initial, edited, KYIV, 4)).toEqual({
      revision: 4,
      basisPoints: 1500,
      allowSaleItems: true,
      totalLimit: null,
    });
    expect(couponPatchBody(initial, { ...initial, startsAt: "2026-12-02T10:00" }, KYIV, 4)).toEqual(
      { revision: 4, startsAt: "2026-12-02T08:00:00.000Z" },
    );
  });

  it("sends the whole target set when the targets or the scope change (removed targets stay unless taken out)", () => {
    const initial = couponFormFrom(stored, KYIV);
    const fewer = { ...initial, targets: ["11111111-1111-4111-8111-111111111111"] };
    expect(couponPatchBody(initial, fewer, KYIV, 4)).toEqual({
      revision: 4,
      targets: ["11111111-1111-4111-8111-111111111111"],
    });
    const wholeOrder = withScope(initial, "order");
    expect(couponPatchBody(initial, wholeOrder, KYIV, 4)).toEqual({
      revision: 4,
      scope: "order",
      targets: [],
    });
  });

  it("sends the whole currency set when a row changes", () => {
    const initial = couponFormFrom(stored, KYIV);
    const edited = {
      ...initial,
      currencies: [
        ...initial.currencies,
        { currency: "EUR", fixedAmount: "", minimumSubtotal: "0" },
      ],
    };
    expect(couponPatchBody(initial, edited, KYIV, 4)).toEqual({
      revision: 4,
      currencies: [
        { currency: "UAH", fixedAmount: null, minimumSubtotal: 100_050 },
        { currency: "EUR", fixedAmount: null, minimumSubtotal: 0 },
      ],
    });
  });
});
