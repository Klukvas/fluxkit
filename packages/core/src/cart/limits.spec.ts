import { describe, expect, it } from "vitest";
import { effectiveLineLimit, exceedsOrderLimit, MAX_LINE_QUANTITY } from "./limits.js";

describe("effectiveLineLimit (ADR 0072)", () => {
  it("is the variant limit when set, else MAX_LINE_QUANTITY", () => {
    expect(effectiveLineLimit(null)).toBe(MAX_LINE_QUANTITY);
    expect(effectiveLineLimit(1)).toBe(1);
    expect(effectiveLineLimit(10)).toBe(10);
    expect(effectiveLineLimit(MAX_LINE_QUANTITY)).toBe(MAX_LINE_QUANTITY);
  });

  it("treats a value outside 1 to 999 or not an integer as corrupt data (RangeError)", () => {
    for (const value of [0, -1, MAX_LINE_QUANTITY + 1, 2.5, Number.NaN, Infinity]) {
      expect(() => effectiveLineLimit(value), String(value)).toThrow(RangeError);
    }
    expect(() => effectiveLineLimit("3" as unknown as number)).toThrow(RangeError);
    expect(() => effectiveLineLimit(undefined as unknown as null)).toThrow(RangeError);
  });
});

describe("exceedsOrderLimit (ADR 0072)", () => {
  it("is true only above the variant limit", () => {
    expect(exceedsOrderLimit(9, 10)).toBe(false);
    expect(exceedsOrderLimit(10, 10)).toBe(false);
    expect(exceedsOrderLimit(11, 10)).toBe(true);
    expect(exceedsOrderLimit(2, 1)).toBe(true);
  });

  it("is false for any stored quantity without a variant limit", () => {
    expect(exceedsOrderLimit(1, null)).toBe(false);
    expect(exceedsOrderLimit(MAX_LINE_QUANTITY, null)).toBe(false);
  });

  it("treats a corrupt limit as a bug (RangeError)", () => {
    expect(() => exceedsOrderLimit(1, 0)).toThrow(RangeError);
    expect(() => exceedsOrderLimit(1, 1000)).toThrow(RangeError);
    expect(() => exceedsOrderLimit(1, 2.5)).toThrow(RangeError);
  });
});
