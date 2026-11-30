import { describe, expect, it } from "vitest";
import { deepFreeze } from "../catalog/test-support.js";
import type { SupportedCurrency } from "../pricing/currency.js";
import { MAX_AMOUNT } from "../pricing/limits.js";
import { quoteShippingCharge, quoteShippingMethod } from "./quote.js";
import type { ShippingQuoteInput } from "./quote.js";
import type { ShippingPricing } from "./pricing.js";

function input(
  subtotal: number,
  pricing: ShippingPricing = { type: "flat", amount: 1 },
  currency: SupportedCurrency = "UAH",
): ShippingQuoteInput {
  return deepFreeze({
    method: {
      kind: "address",
      isActive: true,
      currency,
      countryCodes: ["UA"],
      providerCode: null,
      pricing,
    },
    providerEnabled: true,
    shopCurrency: currency,
    countryCode: "UA",
    subtotal: { amount: subtotal, currency },
  });
}

describe("quoteShippingCharge", () => {
  it("returns the gross charge at MAX_AMOUNT even when the legacy total wrapper refuses", () => {
    const facts = input(MAX_AMOUNT);
    expect(quoteShippingCharge(facts)).toEqual({
      available: true,
      price: { amount: 1, currency: "UAH" },
      payer: "shop_charge",
    });
    expect(quoteShippingMethod(facts)).toEqual({ available: false, reason: "total_out_of_range" });
  });

  it("preserves threshold and tier boundaries in original gross merchandise", () => {
    for (const currency of ["UAH", "JPY", "KWD"] as const) {
      for (const [subtotal, expected] of [
        [99, 7],
        [100, 0],
        [101, 0],
      ] as const) {
        expect(
          quoteShippingCharge(
            input(subtotal, { type: "free_over", amount: 7, freeFrom: 100 }, currency),
          ),
        ).toMatchObject({ available: true, price: { amount: expected, currency } });
      }
      const pricing: ShippingPricing = {
        type: "tiers",
        tiers: [
          { fromSubtotal: 0, amount: 9 },
          { fromSubtotal: 100, amount: 4 },
          { fromSubtotal: 200, amount: 0 },
        ],
      };
      for (const [subtotal, expected] of [
        [99, 9],
        [100, 4],
        [199, 4],
        [200, 0],
      ] as const) {
        expect(quoteShippingCharge(input(subtotal, pricing, currency))).toMatchObject({
          price: { amount: expected, currency },
        });
      }
    }
  });

  it("matches legacy price, payer and total across many valid inputs and refusals", () => {
    const pricings: readonly ShippingPricing[] = [
      { type: "flat", amount: 17 },
      { type: "flat", amount: 0 },
      { type: "free_over", amount: 20, freeFrom: 100 },
      {
        type: "tiers",
        tiers: [
          { fromSubtotal: 0, amount: 9 },
          { fromSubtotal: 100, amount: 2 },
        ],
      },
      { type: "carrier_on_delivery" },
    ];
    for (let subtotal = 0; subtotal < 500; subtotal += 7) {
      for (const pricing of pricings) {
        const facts = input(subtotal, pricing);
        const charge = quoteShippingCharge(facts);
        const legacy = quoteShippingMethod(facts);
        if (!charge.available || !legacy.available) throw new Error("Expected available quotes");
        expect(legacy).toEqual({
          ...charge,
          total: { amount: subtotal + charge.price.amount, currency: "UAH" },
        });
        expect(Object.isFrozen(charge)).toBe(true);
        expect(Object.isFrozen(charge.price)).toBe(true);
      }
    }
    const facts = input(100);
    for (const changed of [
      { ...facts, method: { ...facts.method, isActive: false } },
      { ...facts, method: { ...facts.method, currency: "USD" } },
      {
        ...facts,
        method: { ...facts.method, kind: "pickup_point" as const },
        providerEnabled: false,
      },
      { ...facts, countryCode: undefined },
      { ...facts, countryCode: "PL" },
      { ...facts, method: { ...facts.method, pricing: { type: "flat", amount: -1 } } },
    ]) {
      expect(quoteShippingCharge(deepFreeze(changed))).toEqual(quoteShippingMethod(changed));
    }
  });
});
