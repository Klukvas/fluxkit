import { describe, expect, it } from "vitest";
import {
  createReportFormat,
  formatIntegerString,
  formatMoneyString,
  formatsDecimalStringsExactly,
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

/**
 * `Intl.NumberFormat` formats a decimal STRING exactly only in NumberFormat v3 engines; an older engine turns it into a
 * Number first and silently rounds "9007199254740993" to ...992. The slice detects that once per locale and then groups
 * the digits itself, with the locale's digits, group separator, grouping sizes, sign and currency placement taken from
 * `formatToParts` of small (exact) numbers.
 */
describe("engines that round decimal strings (before NumberFormat v3)", () => {
  /** An old engine: every value goes through Number, as engines without NumberFormat v3 do with a string. */
  function roundingEngine(locale: string) {
    const real = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
    return {
      format: (value: string) => real.format(Number(value)),
      formatToParts: (value: number | string) => real.formatToParts(Number(value)),
    };
  }

  it("the detector finds this engine exact (any digits) and an engine that goes through Number not", () => {
    for (const locale of ["en", "uk", "ar-EG", "en-IN"]) {
      const exact = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
      expect(formatsDecimalStringsExactly(exact), locale).toBe(true);
      expect(formatsDecimalStringsExactly(roundingEngine(locale)), locale).toBe(false);
    }
  });

  it("detects once per locale", () => {
    const asked: string[] = [];
    const report = createReportFormat((locale) => {
      asked.push(locale);
      return true;
    });
    report.formatIntegerString("1", "en");
    report.formatIntegerString(ABOVE_SAFE, "en");
    report.formatMoneyString(ABOVE_SAFE, "UAH", 2, "en");
    report.formatIntegerString("1", "uk");
    expect(asked).toEqual(["en", "uk"]);
  });

  const native = createReportFormat(() => true);
  const byHand = createReportFormat(() => false);

  it("groups a count by hand exactly as the locale does", () => {
    expect(byHand.formatIntegerString(ABOVE_SAFE, "en")).toBe("9,100,000,000,000,001");
    expect(byHand.formatIntegerString("9007199254740993", "en")).toBe("9,007,199,254,740,993");
    expect(byHand.formatIntegerString(ABOVE_SAFE, "uk").replace(/\s/gu, " ")).toBe(
      "9 100 000 000 000 001",
    );
    const counts = ["0", "7", "12", "999", "1000", "1234", "12345", "-1234567", ABOVE_SAFE];
    for (const locale of ["en", "uk", "pl", "en-IN", "ar-EG", "de-CH"]) {
      for (const value of counts) {
        expect(byHand.formatIntegerString(value, locale), `${locale} ${value}`).toBe(
          native.formatIntegerString(value, locale),
        );
      }
    }
  });

  it("places the currency, the sign and the fraction by hand exactly as the locale does", () => {
    expect(byHand.formatMoneyString(ABOVE_SAFE, "USD", 2, "en")).toBe("$91,000,000,000,000.01");
    expect(byHand.formatMoneyString("1500", "JPY", 0, "en")).toBe("¥1,500");
    const amounts = ["0", "5", "-5", "1234", "123456789", "-9007199254740993", ABOVE_SAFE];
    const currencies: [string, number][] = [
      ["UAH", 2],
      ["USD", 2],
      ["EUR", 2],
      ["JPY", 0],
      ["KWD", 3],
    ];
    for (const locale of ["en", "uk", "pl", "en-IN", "ar-EG", "de-CH"]) {
      for (const [currency, exponent] of currencies) {
        for (const value of amounts) {
          expect(
            byHand.formatMoneyString(value, currency, exponent, locale),
            `${locale} ${currency} ${value}`,
          ).toBe(native.formatMoneyString(value, currency, exponent, locale));
        }
      }
    }
  });

  it("still refuses anything but a base-10 integer string", () => {
    expect(() => byHand.formatIntegerString("1.5", "en")).toThrow(RangeError);
    expect(() => byHand.formatMoneyString("1e3", "UAH", 2, "en")).toThrow(RangeError);
  });
});
