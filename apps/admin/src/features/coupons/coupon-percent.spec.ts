import { describe, expect, it } from "vitest";
import {
  MAX_BASIS_POINTS,
  MIN_BASIS_POINTS,
  basisPointsToPercentText,
  formatBasisPoints,
  parsePercentInput,
} from "./coupon-percent";

/**
 * A percentage code stores integer basis points (1 to 10 000, discounts plan 3); the admin types a percent with at most two
 * decimals. No floating point value ever holds the number: `12.34` is 1234 exactly, never 1233.9999.
 */
describe("percent text to basis points", () => {
  it("reads whole and decimal percents exactly", () => {
    expect(parsePercentInput("10")).toEqual({ ok: true, basisPoints: 1000 });
    expect(parsePercentInput("12.5")).toEqual({ ok: true, basisPoints: 1250 });
    expect(parsePercentInput("12.34")).toEqual({ ok: true, basisPoints: 1234 });
    expect(parsePercentInput("0.01")).toEqual({ ok: true, basisPoints: 1 });
    expect(parsePercentInput("100")).toEqual({ ok: true, basisPoints: 10_000 });
    expect(parsePercentInput(" 7 ")).toEqual({ ok: true, basisPoints: 700 });
    // Values a float would get wrong: 0.29 * 100 = 28.999999999999996, 1.005 has too many decimals.
    expect(parsePercentInput("0.29")).toEqual({ ok: true, basisPoints: 29 });
    expect(parsePercentInput("4.35")).toEqual({ ok: true, basisPoints: 435 });
    expect(parsePercentInput("1.10")).toEqual({ ok: true, basisPoints: 110 });
  });

  it("refuses what is not a percent from 0.01 to 100, with a reason per mistake", () => {
    expect(parsePercentInput("")).toEqual({ ok: false, reason: "empty" });
    expect(parsePercentInput("   ")).toEqual({ ok: false, reason: "empty" });
    expect(parsePercentInput("12,5")).toEqual({ ok: false, reason: "comma_separator" });
    expect(parsePercentInput("1.005")).toEqual({ ok: false, reason: "too_many_decimals" });
    expect(parsePercentInput("0")).toEqual({ ok: false, reason: "out_of_range" });
    expect(parsePercentInput("0.00")).toEqual({ ok: false, reason: "out_of_range" });
    expect(parsePercentInput("100.01")).toEqual({ ok: false, reason: "out_of_range" });
    expect(parsePercentInput("-5")).toEqual({ ok: false, reason: "out_of_range" });
    expect(parsePercentInput("99999999999999999999")).toEqual({
      ok: false,
      reason: "out_of_range",
    });
    for (const text of ["1e2", "12%", ".5", "5.", "+5", "1 0", "٣"]) {
      expect(parsePercentInput(text), text).toEqual({ ok: false, reason: "invalid_format" });
    }
  });

  it("keeps the API's bounds", () => {
    expect(MIN_BASIS_POINTS).toBe(1);
    expect(MAX_BASIS_POINTS).toBe(10_000);
  });
});

describe("basis points to the percent an admin reads", () => {
  it("writes the input text without trailing zeros, and every value round-trips", () => {
    expect(basisPointsToPercentText(1000)).toBe("10");
    expect(basisPointsToPercentText(1250)).toBe("12.5");
    expect(basisPointsToPercentText(1234)).toBe("12.34");
    expect(basisPointsToPercentText(1)).toBe("0.01");
    expect(basisPointsToPercentText(10_000)).toBe("100");
    for (let points = MIN_BASIS_POINTS; points <= MAX_BASIS_POINTS; points += 1) {
      expect(parsePercentInput(basisPointsToPercentText(points))).toEqual({
        ok: true,
        basisPoints: points,
      });
    }
  });

  it("formats for display in the UI language, exactly", () => {
    expect(formatBasisPoints(1250, "en")).toBe("12.5%");
    expect(formatBasisPoints(1, "en")).toBe("0.01%");
    expect(formatBasisPoints(10_000, "en")).toBe("100%");
    expect(formatBasisPoints(1234, "uk")).toBe("12,34%");
  });

  it("refuses a value outside the integer range (a bug of the caller)", () => {
    expect(() => basisPointsToPercentText(12.5)).toThrow(RangeError);
    expect(() => basisPointsToPercentText(0)).toThrow(RangeError);
    expect(() => basisPointsToPercentText(10_001)).toThrow(RangeError);
  });
});
