import { describe, expect, it } from "vitest";
import {
  DISCOUNT_CODE_MAX_LENGTH,
  DISCOUNT_CODE_PATTERN,
  DISCOUNT_CODE_RAW_MAX_LENGTH,
  isDiscountCode,
  normalizeDiscountCode,
} from "./discount-code.js";

describe("normalizeDiscountCode", () => {
  it("trims ASCII whitespace and upper-cases ASCII letters", () => {
    expect(normalizeDiscountCode("  spring-10_a \t\r\n")).toBe("SPRING-10_A");
    expect(normalizeDiscountCode("DEMO10")).toBe("DEMO10");
  });

  it("refuses non-ASCII characters instead of folding them (no confusable or Unicode case mapping)", () => {
    // "ß".toUpperCase() is "SS" and Cyrillic "А" looks like Latin "A": neither may become a different code.
    expect(normalizeDiscountCode("straße")).toBeNull();
    expect(normalizeDiscountCode("АBC")).toBeNull();
    expect(normalizeDiscountCode("ABC ")).toBeNull();
    expect(normalizeDiscountCode("ＡＢＣ")).toBeNull();
  });

  it("refuses control characters, inner spaces and other punctuation", () => {
    for (const raw of ["AB\u0000C", "AB C", "AB.C", "AB/C", "A+B", "'; drop", "AB\u007f"]) {
      expect(normalizeDiscountCode(raw), raw).toBeNull();
    }
  });

  it("refuses an empty code and a code starting with - or _", () => {
    for (const raw of ["", "   ", "-ABC", "_ABC"]) {
      expect(normalizeDiscountCode(raw), JSON.stringify(raw)).toBeNull();
    }
  });

  it("bounds the code and the raw input", () => {
    expect(normalizeDiscountCode("A".repeat(DISCOUNT_CODE_MAX_LENGTH))).toBe(
      "A".repeat(DISCOUNT_CODE_MAX_LENGTH),
    );
    expect(normalizeDiscountCode("A".repeat(DISCOUNT_CODE_MAX_LENGTH + 1))).toBeNull();
    // Whitespace around a valid code is fine up to the raw bound, never beyond it.
    const padded = ` ${"A".repeat(10)}`.padEnd(DISCOUNT_CODE_RAW_MAX_LENGTH, " ");
    expect(normalizeDiscountCode(padded)).toBe("A".repeat(10));
    expect(normalizeDiscountCode(`${padded} `)).toBeNull();
  });

  it("refuses values that are not strings", () => {
    for (const value of [undefined, null, 10, {}, ["A"]] as unknown[]) {
      expect(normalizeDiscountCode(value)).toBeNull();
    }
  });
});

describe("isDiscountCode", () => {
  it("accepts only normalized codes", () => {
    expect(isDiscountCode("A")).toBe(true);
    expect(isDiscountCode("0-A_B")).toBe(true);
    expect(isDiscountCode("a")).toBe(false);
    expect(isDiscountCode(" A")).toBe(false);
    expect(isDiscountCode(7)).toBe(false);
  });

  it("matches the pattern the database CHECKs mirror", () => {
    expect(DISCOUNT_CODE_PATTERN.source).toBe("^[A-Z0-9][A-Z0-9_-]{0,63}$");
    expect(DISCOUNT_CODE_MAX_LENGTH).toBe(64);
  });
});
