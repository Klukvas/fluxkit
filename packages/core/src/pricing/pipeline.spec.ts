import { describe, expect, it } from "vitest";
import { deepFreeze } from "../catalog/test-support.js";
import { computeOrderTotals } from "../orders/totals.js";
import { quoteShippingCharge } from "../shipping/quote.js";
import type { DiscountCandidate, DiscountPricedLine, DiscountShippingFacts } from "./adjusters.js";
import type { SupportedCurrency } from "./currency.js";
import { MAX_AMOUNT, MAX_QUANTITY } from "./limits.js";
import { evaluateDiscount } from "./pipeline.js";

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const money = (amount: number, currency: SupportedCurrency = "UAH") => ({ amount, currency });
const line = (
  unitAmount: number,
  overrides: Partial<DiscountPricedLine> = {},
): DiscountPricedLine => ({
  variantId: id(1),
  productId: id(11),
  categoryIds: [id(21), id(22)],
  quantity: 1,
  unitAmount,
  currency: "UAH",
  ...overrides,
});
const candidate = (overrides: Partial<DiscountCandidate> = {}): DiscountCandidate => ({
  source: "fixture",
  definitionId: id(31),
  revision: 1,
  code: "DEMO10",
  benefit: { type: "percentage", basisPoints: 1000 },
  scope: { type: "order" },
  allowSaleItems: false,
  ...overrides,
});
const shipping: DiscountShippingFacts = { mode: "digital_only" };
const evaluate = (
  lines: readonly DiscountPricedLine[],
  discount: DiscountCandidate | undefined = candidate(),
  delivery: DiscountShippingFacts = shipping,
  currency: SupportedCurrency = "UAH",
) =>
  evaluateDiscount({
    lines: deepFreeze(lines),
    currency,
    candidate: discount,
    shipping: deepFreeze(delivery),
  });

describe("evaluateDiscount", () => {
  it("rounds percentage once on the eligible gross base, half away from zero", () => {
    expect(evaluate([line(5)])).toMatchObject({
      ok: true,
      status: "applied",
      merchandiseDiscount: money(1),
      shippingDiscount: money(0),
      discountAmount: money(1),
      needsUsageCheck: true,
      allocations: [{ variantId: id(1), discountAmount: 1 }],
      adjustment: { kind: "discount", includedInPrice: false, amount: money(-1) },
    });
  });

  it("rounds the aggregate, supports full percentage and caps fixed savings", () => {
    expect(evaluate([line(3), line(2, { variantId: id(2) })])).toMatchObject({
      discountAmount: money(1),
    });
    expect(
      evaluate([line(303)], candidate({ benefit: { type: "fixed", amounts: { UAH: 999 } } })),
    ).toMatchObject({ discountAmount: money(303) });
    expect(
      evaluate([line(303)], candidate({ benefit: { type: "percentage", basisPoints: 10000 } })),
    ).toMatchObject({ discountAmount: money(303) });
    expect(
      evaluate([line(4)], candidate({ benefit: { type: "percentage", basisPoints: 1 } })),
    ).toMatchObject({ ok: false, reason: "zero_benefit", needsUsageCheck: false });
  });

  it("never converts currencies, and requires a configured minimum in this currency", () => {
    expect(
      evaluate([line(100)], candidate({ benefit: { type: "fixed", amounts: { USD: 1 } } })),
    ).toMatchObject({ ok: false, reason: "currency_not_offered" });
    expect(evaluate([line(100)], candidate({ minimums: { USD: 0 } }))).toMatchObject({
      ok: false,
      reason: "currency_not_offered",
    });
    for (const currency of ["JPY", "KWD"] as const) {
      expect(evaluate([line(5, { currency })], candidate(), shipping, currency)).toMatchObject({
        discountAmount: money(1, currency),
      });
    }
  });

  it("checks the minimum on eligible gross merchandise, including equality", () => {
    const discount = candidate({ minimums: { UAH: 100 } });
    expect(evaluate([line(100)], discount)).toMatchObject({ ok: true });
    expect(evaluate([line(99)], discount)).toMatchObject({ ok: false, reason: "below_minimum" });
    expect(evaluate([line(100)], candidate({ minimums: { UAH: 0 } }))).toMatchObject({ ok: true });
    expect(
      evaluate([line(99), line(100, { variantId: id(2), compareAtAmount: 200 })], discount),
    ).toMatchObject({ ok: false, reason: "below_minimum" });
  });

  it("excludes sale items unless opted in and uses the current price", () => {
    const sale = line(100, { compareAtAmount: 200 });
    expect(evaluate([sale])).toMatchObject({ ok: false, reason: "no_eligible_lines" });
    expect(evaluate([sale], candidate({ allowSaleItems: true }))).toMatchObject({
      discountAmount: money(10),
    });
    for (const compareAtAmount of [null, undefined, 100, 99]) {
      expect(evaluate([line(100, { compareAtAmount })])).toMatchObject({
        discountAmount: money(10),
      });
    }
  });

  it("matches category ancestors, products and variants; missing or empty targets never broaden scope", () => {
    const lines = [
      line(100),
      line(200, { variantId: id(2), productId: id(12), categoryIds: [] }),
      line(300, { variantId: id(3) }),
    ];
    for (const scope of [
      { type: "categories", ids: [id(22)] },
      { type: "products", ids: [id(11)] },
    ] as const) {
      expect(evaluate(lines, candidate({ scope }))).toMatchObject({
        discountAmount: money(40),
        allocations: [
          { variantId: id(1), discountAmount: 10 },
          { variantId: id(3), discountAmount: 30 },
        ],
      });
    }
    expect(evaluate(lines, candidate({ scope: { type: "variants", ids: [id(2)] } }))).toMatchObject(
      { discountAmount: money(20), allocations: [{ variantId: id(2), discountAmount: 20 }] },
    );
    for (const type of ["categories", "products", "variants"] as const) {
      for (const ids of [[], [id(99)]]) {
        expect(evaluate(lines, candidate({ scope: { type, ids } }))).toMatchObject({
          ok: false,
          reason: "no_eligible_lines",
        });
      }
    }
    expect(evaluate([line(0)])).toMatchObject({ ok: false, reason: "no_eligible_lines" });
  });

  it("has exactly the six shipping waiver outcomes and gates usage on a positive shop charge", () => {
    const discount = candidate({ benefit: { type: "free_shipping" } });
    const cases: readonly [DiscountShippingFacts, string, number][] = [
      [{ mode: "shipping_method_required" }, "pending_shipping", 0],
      [{ mode: "no_method" }, "no_benefit", 0],
      [{ mode: "digital_only" }, "no_benefit", 0],
      [{ mode: "method", payer: "recipient_on_delivery", price: money(0) }, "no_benefit", 0],
      [{ mode: "method", payer: "shop_charge", price: money(0) }, "no_benefit", 0],
      [{ mode: "method", payer: "shop_charge", price: money(731) }, "applied", 731],
    ];
    for (const [delivery, status, saving] of cases) {
      expect(evaluate([line(100)], discount, delivery)).toMatchObject({
        ok: true,
        status,
        shippingDiscount: money(saving),
        merchandiseDiscount: money(0),
        discountAmount: money(saving),
        allocations: [],
        needsUsageCheck: saving > 0,
        adjustment:
          saving === 0
            ? null
            : { kind: "discount", includedInPrice: false, amount: money(-saving) },
      });
    }
  });

  it("shipping ignores merchandise scope and sale exclusions, but checks all-merchandise minimum", () => {
    const discount = candidate({
      benefit: { type: "free_shipping" },
      scope: { type: "variants", ids: [id(99)] },
      minimums: { UAH: 200 },
    });
    const delivery: DiscountShippingFacts = {
      mode: "method",
      payer: "shop_charge",
      price: money(MAX_AMOUNT),
    };
    expect(
      evaluate([line(100, { compareAtAmount: 200, quantity: 2 })], discount, delivery),
    ).toMatchObject({
      status: "applied",
      discountAmount: money(MAX_AMOUNT),
      merchandiseDiscount: money(0),
    });
    expect(evaluate([line(199)], discount, delivery)).toMatchObject({
      ok: false,
      reason: "below_minimum",
    });
    expect(evaluate([line(199)], discount, shipping)).toMatchObject({
      ok: false,
      reason: "below_minimum",
    });
  });

  it("identity has no adjustment; a positive benefit enters totals once while lines and shipping stay gross", () => {
    expect(evaluateDiscount({ lines: [line(100)], currency: "UAH", shipping })).toMatchObject({
      ok: true,
      status: "identity",
      discountAmount: money(0),
      adjustment: null,
      needsUsageCheck: false,
    });
    for (const benefit of [
      { type: "percentage", basisPoints: 1000 },
      { type: "free_shipping" },
    ] as const) {
      const result = evaluate([line(100, { quantity: 2 })], candidate({ benefit }), {
        mode: "method",
        payer: "shop_charge",
        price: money(50),
      });
      if (!result.ok || result.adjustment === null) throw new Error("Expected applied discount");
      const totals = computeOrderTotals(
        [{ lineTotal: money(200) }],
        [{ kind: "shipping", amount: money(50), includedInPrice: false }, result.adjustment],
      );
      expect(totals).toMatchObject({
        ok: true,
        totals: {
          subtotal: money(200),
          shippingTotal: money(50),
          total: money(benefit.type === "percentage" ? 230 : 200),
          discountTotal: money(benefit.type === "percentage" ? -20 : -50),
        },
      });
    }
  });

  it("validates overflow and currencies before capping, even for excluded lines", () => {
    expect(evaluate([line(MAX_AMOUNT, { quantity: 2 })])).toMatchObject({
      ok: false,
      reason: "line_total_out_of_range",
    });
    expect(evaluate([line(MAX_AMOUNT, { quantity: MAX_QUANTITY })])).toMatchObject({
      ok: false,
      reason: "line_total_out_of_range",
    });
    expect(
      evaluate([line(MAX_AMOUNT), line(1, { variantId: id(2), compareAtAmount: 2 })]),
    ).toMatchObject({ ok: false, reason: "subtotal_out_of_range" });
    expect(evaluate([line(1, { currency: "USD" })])).toMatchObject({
      ok: false,
      reason: "currency_mismatch",
    });
    expect(
      evaluate(
        [line(MAX_AMOUNT)],
        candidate({ benefit: { type: "percentage", basisPoints: 9999 } }),
      ),
    ).toMatchObject({ discountAmount: money(999900000000) });
  });

  it("propagates invalid feature candidates as frozen refusals without requesting usage", () => {
    const result = evaluate(
      [line(100)],
      candidate({ benefit: { type: "percentage", basisPoints: 0 } }),
    );
    expect(result).toEqual({ ok: false, reason: "invalid_candidate", needsUsageCheck: false });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it("composes the gross quote seam with totals at MAX_AMOUNT after either kind of saving", () => {
    const quote = quoteShippingCharge(
      deepFreeze({
        method: {
          kind: "address",
          isActive: true,
          currency: "UAH",
          countryCodes: ["UA"],
          providerCode: null,
          pricing: { type: "flat", amount: 1 },
        },
        providerEnabled: true,
        shopCurrency: "UAH",
        countryCode: "UA",
        subtotal: money(MAX_AMOUNT),
      }),
    );
    if (!quote.available) throw new Error("Expected gross shipping quote at MAX_AMOUNT");
    for (const benefit of [
      { type: "fixed", amounts: { UAH: 1 } },
      { type: "free_shipping" },
    ] as const) {
      const result = evaluate([line(MAX_AMOUNT)], candidate({ benefit }), {
        mode: "method",
        payer: "shop_charge",
        price: quote.price,
      });
      if (!result.ok || result.adjustment === null) throw new Error("Expected positive savings");
      expect(
        computeOrderTotals(
          [{ lineTotal: money(MAX_AMOUNT) }],
          [{ kind: "shipping", amount: quote.price, includedInPrice: false }, result.adjustment],
        ),
      ).toMatchObject({ ok: true, totals: { total: money(MAX_AMOUNT), discountTotal: money(-1) } });
    }
  });

  it("throws only for corrupt caller facts", () => {
    for (const quantity of [0, -1, 0.1, MAX_QUANTITY + 1]) {
      expect(() => evaluate([line(1, { quantity })])).toThrow(RangeError);
    }
    for (const unitAmount of [-1, 0.1, Infinity, MAX_AMOUNT + 1]) {
      expect(() => evaluate([line(unitAmount)])).toThrow(RangeError);
    }
    expect(() => evaluate([line(1), line(2)])).toThrow(RangeError);
    expect(() => evaluate([line(1, { compareAtAmount: -1 })])).toThrow(RangeError);
    expect(() =>
      evaluate([line(1)], candidate(), { mode: "method", payer: "shop_charge", price: money(-1) }),
    ).toThrow(RangeError);
  });

  it("does not mutate facts or candidates, and deeply freezes decisions including refusals", () => {
    const discount = deepFreeze(candidate());
    const lines = deepFreeze([line(100)]);
    const before = JSON.stringify({ discount, lines });
    for (const result of [
      evaluate(lines, discount),
      evaluate([line(1)], candidate({ minimums: { UAH: 2 } })),
    ]) {
      expect(Object.isFrozen(result)).toBe(true);
      if (result.ok) {
        for (const value of [
          result.merchandiseDiscount,
          result.shippingDiscount,
          result.discountAmount,
          result.allocations,
          result.adjustment,
          ...result.allocations,
        ]) {
          expect(Object.isFrozen(value)).toBe(true);
        }
        expect(Object.isFrozen(result.adjustment?.amount)).toBe(true);
      }
    }
    expect(JSON.stringify({ discount, lines })).toBe(before);
  });
});
