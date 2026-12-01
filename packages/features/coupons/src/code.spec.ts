import { DISCOUNT_CODE_PATTERN, normalizeDiscountCode } from "@fluxkit/core";
import { describe, expect, it } from "vitest";
import { COUPON_CODE_PATTERN, isCouponCode, normalizeCouponCode } from "./code.js";

/* Discounts plan 7 (`coupon.code`) and 10 (normalization): ASCII trim and upper case, then the coupon pattern. */
describe("coupon codes", () => {
  it("trims ASCII whitespace and upper-cases ASCII letters", () => {
    expect(normalizeCouponCode("  spring-10\t")).toBe("SPRING-10");
    expect(normalizeCouponCode("\nab_c\r")).toBe("AB_C");
    expect(normalizeCouponCode("ABC")).toBe("ABC");
  });

  it("accepts 3 to 32 characters, starting with a letter or digit", () => {
    expect(normalizeCouponCode("a1b")).toBe("A1B");
    expect(normalizeCouponCode("9".repeat(32))).toBe("9".repeat(32));
    expect(normalizeCouponCode("ab")).toBeNull();
    expect(normalizeCouponCode("A".repeat(33))).toBeNull();
    expect(normalizeCouponCode("-ABC")).toBeNull();
    expect(normalizeCouponCode("_ABC")).toBeNull();
  });

  it("refuses inner spaces, punctuation and an empty code", () => {
    for (const raw of ["", "   ", "AB C", "AB.C", "AB/C", "A+BC", "ab%c"]) {
      expect(normalizeCouponCode(raw), raw).toBeNull();
    }
  });

  it("refuses non-ASCII letters, confusables, Unicode spaces and control characters instead of mapping them", () => {
    for (const raw of [
      "ÄBC",
      "straße",
      "АВС", // Cyrillic look-alikes
      "ABC ",
      " ABC",
      "AB\u0000C",
      "ABC​",
      "ＡＢＣ", // full-width
    ]) {
      expect(normalizeCouponCode(raw), JSON.stringify(raw)).toBeNull();
    }
  });

  it("refuses anything that is not a string", () => {
    for (const raw of [undefined, null, 123, ["ABC"], { code: "ABC" }]) {
      expect(normalizeCouponCode(raw)).toBeNull();
    }
  });

  it("is stricter than the core pattern and never accepts what core refuses", () => {
    expect(DISCOUNT_CODE_PATTERN.test("AB")).toBe(true);
    expect(isCouponCode("AB")).toBe(false);
    expect(DISCOUNT_CODE_PATTERN.test("A".repeat(64))).toBe(true);
    expect(isCouponCode("A".repeat(64))).toBe(false);
    for (const code of ["ABC", "A-B_C", "1".repeat(32)]) {
      expect(isCouponCode(code)).toBe(true);
      expect(normalizeDiscountCode(code)).toBe(code);
    }
    expect(COUPON_CODE_PATTERN.source).toBe("^[A-Z0-9][A-Z0-9_-]{2,31}$");
  });

  it("isCouponCode takes normalized codes only", () => {
    expect(isCouponCode("abc")).toBe(false);
    expect(isCouponCode(" ABC")).toBe(false);
    expect(isCouponCode(42)).toBe(false);
  });
});
