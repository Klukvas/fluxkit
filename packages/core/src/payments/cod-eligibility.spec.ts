import { describe, expect, it } from "vitest";
import {
  COD_INELIGIBLE_REASONS,
  decideCodEligibility,
  type CodEligibilityInput,
  type CodShippingMethodFacts,
} from "./cod-eligibility.js";
import { isCodPaymentMethod } from "./limits.js";

const method = (overrides: Partial<CodShippingMethodFacts> = {}): CodShippingMethodFacts => ({
  codEnabled: true,
  codMode: "carrier",
  kind: "pickup_point",
  providerAvailable: true,
  providerCodCurrencies: ["UAH"],
  ...overrides,
});

const input = (overrides: Partial<CodEligibilityInput> = {}): CodEligibilityInput => ({
  codEnabled: true,
  maxAmount: 1_000_000,
  total: 125_050,
  currency: "UAH",
  allLinesOnHand: true,
  shippingMethod: method(),
  ...overrides,
});

const ELIGIBLE = { eligible: true };
const refused = (reason: string) => ({ eligible: false, reason });

describe("decideCodEligibility (ADR 0063 §7)", () => {
  it("lists its reasons as a frozen tuple", () => {
    expect([...COD_INELIGIBLE_REASONS]).toEqual([
      "cod_disabled",
      "no_shipping_method",
      "shipping_not_cod",
      "carrier_no_cod",
      "currency_not_supported",
      "store_pickup",
      "backorder_lines",
      "zero_total",
      "cod_amount_limit",
      "cod_profile_missing",
    ]);
    expect(Object.isFrozen(COD_INELIGIBLE_REASONS)).toBe(true);
  });

  it("is eligible for a COD method of a COD carrier in the order currency, total within the cap", () => {
    expect(decideCodEligibility(input())).toEqual(ELIGIBLE);
    expect(decideCodEligibility(input({ shippingMethod: method({ kind: "address" }) }))).toEqual(
      ELIGIBLE,
    );
    expect(Object.isFrozen(decideCodEligibility(input()))).toBe(true);
  });

  describe("manual collection", () => {
    const manual = (overrides: Partial<CodShippingMethodFacts> = {}) =>
      method({
        codMode: "manual",
        providerCodCurrencies: null,
        codRouteSupported: false,
        providerCodMaxAmount: 1,
        bankProfileMissing: true,
        ...overrides,
      });

    it("does not require a COD carrier, supported currency or route, provider cap or profile", () => {
      expect(decideCodEligibility(input({ shippingMethod: manual() }))).toEqual(ELIGIBLE);
      expect(
        decideCodEligibility(
          input({ total: 1_000_000, shippingMethod: manual({ providerCodCurrencies: ["EUR"] }) }),
        ),
      ).toEqual(ELIGIBLE);
    });

    it.each([
      [{ codEnabled: false, maxAmount: null }, "cod_disabled"],
      [{ shippingMethod: null }, "no_shipping_method"],
      [{ shippingMethod: manual({ codEnabled: false }) }, "shipping_not_cod"],
      [{ shippingMethod: manual({ kind: "store_pickup" }) }, "store_pickup"],
      [{ shippingMethod: manual({ providerAvailable: false }) }, "shipping_not_cod"],
      [{ allLinesOnHand: false, total: 0 }, "backorder_lines"],
      [{ total: 0 }, "zero_total"],
      [{ total: 1_000_001 }, "cod_amount_limit"],
    ] as const)("still checks order and shop eligibility for %j", (overrides, reason) => {
      expect(decideCodEligibility(input({ shippingMethod: manual(), ...overrides }))).toEqual(
        refused(reason),
      );
    });
  });

  it("is eligible at exactly the cap and refused one minor unit above it", () => {
    expect(decideCodEligibility(input({ total: 1_000_000 }))).toEqual(ELIGIBLE);
    expect(decideCodEligibility(input({ total: 1_000_001 }))).toEqual(refused("cod_amount_limit"));
    expect(decideCodEligibility(input({ total: 1, maxAmount: 1 }))).toEqual(ELIGIBLE);
  });

  it("checks route and agreement limits before a missing profile", () => {
    const profileFacts = method({ bankProfileMissing: true, providerCodMaxAmount: 50_000 });
    expect(
      decideCodEligibility(input({ total: 1, maxAmount: 50_001, shippingMethod: profileFacts })),
    ).toEqual(refused("cod_amount_limit"));
    expect(
      decideCodEligibility(
        input({ total: 50_000, maxAmount: 50_000, shippingMethod: profileFacts }),
      ),
    ).toEqual(refused("cod_profile_missing"));
    expect(
      decideCodEligibility(
        input({
          total: 1,
          maxAmount: 50_000,
          shippingMethod: { ...profileFacts, codRouteSupported: false },
        }),
      ),
    ).toEqual(refused("shipping_not_cod"));
  });

  it("refuses a free order (nothing to collect)", () => {
    expect(decideCodEligibility(input({ total: 0 }))).toEqual(refused("zero_total"));
  });

  it("refuses everything when COD is switched off for the shop, without needing a cap", () => {
    expect(decideCodEligibility(input({ codEnabled: false, maxAmount: null }))).toEqual(
      refused("cod_disabled"),
    );
    expect(decideCodEligibility(input({ codEnabled: false, total: 0 }))).toEqual(
      refused("cod_disabled"),
    );
  });

  it("refuses an order without a shipping method (digital goods only) and a method without COD", () => {
    expect(decideCodEligibility(input({ shippingMethod: null }))).toEqual(
      refused("no_shipping_method"),
    );
    expect(decideCodEligibility(input({ shippingMethod: method({ codEnabled: false }) }))).toEqual(
      refused("shipping_not_cod"),
    );
  });

  it("refuses store pickup (no carrier collects) even when the method is marked for COD", () => {
    expect(
      decideCodEligibility(input({ shippingMethod: method({ kind: "store_pickup" }) })),
    ).toEqual(refused("store_pickup"));
  });

  it("checks store pickup after the method and carrier reasons, before the order lines (§7 order)", () => {
    const pickup = (overrides: Partial<CodShippingMethodFacts>) =>
      method({ kind: "store_pickup", ...overrides });
    expect(decideCodEligibility(input({ shippingMethod: pickup({ codEnabled: false }) }))).toEqual(
      refused("shipping_not_cod"),
    );
    expect(
      decideCodEligibility(input({ shippingMethod: pickup({ providerCodCurrencies: null }) })),
    ).toEqual(refused("carrier_no_cod"));
    expect(
      decideCodEligibility(input({ shippingMethod: pickup({ providerCodCurrencies: ["EUR"] }) })),
    ).toEqual(refused("currency_not_supported"));
    expect(
      decideCodEligibility(input({ shippingMethod: pickup({}), allLinesOnHand: false, total: 0 })),
    ).toEqual(refused("store_pickup"));
  });

  it("refuses a carrier that does not declare COD, or not for the order currency", () => {
    expect(
      decideCodEligibility(input({ shippingMethod: method({ providerCodCurrencies: null }) })),
    ).toEqual(refused("carrier_no_cod"));
    expect(
      decideCodEligibility(input({ shippingMethod: method({ providerCodCurrencies: ["EUR"] }) })),
    ).toEqual(refused("currency_not_supported"));
    expect(
      decideCodEligibility(input({ shippingMethod: method({ providerCodCurrencies: [] }) })),
    ).toEqual(refused("currency_not_supported"));
    expect(decideCodEligibility(input({ currency: "EUR" }))).toEqual(
      refused("currency_not_supported"),
    );
  });

  it("refuses an order with a backordered line: dispatch must commit every line at once", () => {
    expect(decideCodEligibility(input({ allLinesOnHand: false }))).toEqual(
      refused("backorder_lines"),
    );
  });

  it("answers the first reason in the order of the tuple", () => {
    expect(
      decideCodEligibility(
        input({
          total: 0,
          shippingMethod: method({ codEnabled: false, providerCodCurrencies: null }),
        }),
      ),
    ).toEqual(refused("shipping_not_cod"));
    expect(
      decideCodEligibility(
        input({ total: 9_999_999, shippingMethod: method({ providerCodCurrencies: ["EUR"] }) }),
      ),
    ).toEqual(refused("currency_not_supported"));
    expect(decideCodEligibility(input({ total: 0, allLinesOnHand: false }))).toEqual(
      refused("backorder_lines"),
    );
    expect(decideCodEligibility(input({ total: 1_000_001, allLinesOnHand: false }))).toEqual(
      refused("backorder_lines"),
    );
    expect(decideCodEligibility(input({ total: 0, maxAmount: 1 }))).toEqual(refused("zero_total"));
  });

  it("treats a missing or malformed cap, a malformed total and unknown facts as bugs (RangeError)", () => {
    for (const maxAmount of [null, 0, -1, 1.5, Number.MAX_SAFE_INTEGER, Number.NaN]) {
      expect(() => decideCodEligibility(input({ maxAmount })), String(maxAmount)).toThrow(
        RangeError,
      );
    }
    for (const total of [-1, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => decideCodEligibility(input({ total })), String(total)).toThrow(RangeError);
    }
    expect(() => decideCodEligibility(input({ codEnabled: "yes" as unknown as boolean }))).toThrow(
      RangeError,
    );
    expect(() =>
      decideCodEligibility(input({ allLinesOnHand: undefined as unknown as boolean })),
    ).toThrow(RangeError);
    expect(() =>
      decideCodEligibility(input({ shippingMethod: method({ kind: "drone" as never }) })),
    ).toThrow(RangeError);
    expect(() =>
      decideCodEligibility(
        input({ shippingMethod: method({ providerCodCurrencies: "UAH" as unknown as string[] }) }),
      ),
    ).toThrow(RangeError);
  });
});

describe("isCodPaymentMethod", () => {
  it("is true for the stored method code `cod` only, exactly", () => {
    expect(isCodPaymentMethod("cod")).toBe(true);
    for (const value of ["COD", " cod", "monobank", "", null, undefined, 1]) {
      expect(isCodPaymentMethod(value), String(value)).toBe(false);
    }
  });
});
