import { describe, expect, it } from "vitest";
import {
  formatIntegerString,
  formatMoneyString,
  integerStringToDecimal,
  isIntegerString,
} from "./coupon-report-format";

/**
 * The report's counts and amounts are exact base-10 integer STRINGS (`docs/api/features-coupons.md`: sums can pass 2^53).
 * They are formatted from their digits, never through `Number`.
 */
const ABOVE_SAFE = "9100000000000001";

describe("integer strings of the report", () => {
  it("the test value is above the safe integer range, where Number would change it", () => {
    expect(BigInt(ABOVE_SAFE) > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(String(Number(ABOVE_SAFE))).not.toBe(ABOVE_SAFE);
  });

  it("formats a count exactly in the UI language", () => {
    expect(formatIntegerString(ABOVE_SAFE, "en")).toBe("9,100,000,000,000,001");
    expect(formatIntegerString(ABOVE_SAFE, "uk").replace(/\s/gu, " ")).toBe(
      "9 100 000 000 000 001",
    );
    expect(formatIntegerString("0", "en")).toBe("0");
    expect(formatIntegerString("12", "en")).toBe("12");
  });

  it("formats an amount of minor units exactly with the currency's exponent", () => {
    expect(integerStringToDecimal(ABOVE_SAFE, 2)).toBe("91000000000000.01");
    expect(integerStringToDecimal("5", 2)).toBe("0.05");
    expect(integerStringToDecimal("0", 2)).toBe("0.00");
    expect(integerStringToDecimal("1234", 0)).toBe("1234");
    expect(integerStringToDecimal("1234", 3)).toBe("1.234");
    expect(integerStringToDecimal("-5", 2)).toBe("-0.05");
    const spaced = (text: string) => text.replace(/\s/gu, " ");
    expect(spaced(formatMoneyString(ABOVE_SAFE, "UAH", 2, "en"))).toBe("UAH 91,000,000,000,000.01");
    expect(formatMoneyString(ABOVE_SAFE, "USD", 2, "en")).toBe("$91,000,000,000,000.01");
    expect(formatMoneyString("1500", "JPY", 0, "en")).toBe("¥1,500");
    expect(spaced(formatMoneyString("0", "UAH", 2, "en"))).toBe("UAH 0.00");
  });

  it("refuses anything but a base-10 integer string (a broken answer is a bug, never shown as 0)", () => {
    for (const bad of ["", "1.5", "1e3", " 1", "01", "+1", "0x10", "١"]) {
      expect(isIntegerString(bad), bad).toBe(false);
      expect(() => formatIntegerString(bad, "en"), bad).toThrow(RangeError);
      expect(() => formatMoneyString(bad, "UAH", 2, "en"), bad).toThrow(RangeError);
    }
    expect(isIntegerString("-12")).toBe(true);
    expect(() => integerStringToDecimal("1", 21)).toThrow(RangeError);
  });
});
