/*
 * The coupon report's numbers (`GET /admin/coupons/report`): every count and minor-unit amount is an exact base-10 integer
 * STRING, because sums can pass 2^53 (discounts plan 9, review F12). They are formatted from their digits: Intl receives a
 * decimal STRING, which a NumberFormat v3 engine formats exactly; nothing goes through `Number`, so "9100000000000001"
 * stays that number. An older engine rounds such a string silently: that is detected once per locale, and the digits are
 * then grouped by hand (`coupon-digit-grouping.ts`, review m1).
 */

import {
  formatDecimalByHand,
  formatsDecimalStringsExactly,
  type PartsFormatter,
} from "./coupon-digit-grouping";

export { formatsDecimalStringsExactly };

const INTEGER_STRING = /^-?(0|[1-9][0-9]*)$/;
const MAX_EXPONENT = 20;

export function isIntegerString(value: string): boolean {
  return INTEGER_STRING.test(value);
}

function assertIntegerString(value: string): void {
  // The API promises the format; anything else is a bug to fail loudly on, never a number to guess.
  if (!isIntegerString(value)) throw new RangeError("Not a base-10 integer string.");
}

/** `"9100000000000001"` with the currency's exponent 2 is `"91000000000000.01"`: the digits cut, never divided. */
export function integerStringToDecimal(value: string, exponent: number): string {
  assertIntegerString(value);
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > MAX_EXPONENT) {
    throw new RangeError(`The currency exponent must be an integer from 0 to ${MAX_EXPONENT}.`);
  }
  const negative = value.startsWith("-");
  const magnitude = negative ? value.slice(1) : value;
  if (exponent === 0) return value;
  const digits = magnitude.padStart(exponent + 1, "0");
  const sign = negative ? "-" : "";
  return `${sign}${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
}

/** Whether the engine formats a decimal string exactly in this locale (asked once per locale). */
export type ExactnessDetector = (locale: string) => boolean;

export interface ReportFormat {
  /** A count (`placements`, `uses`, ...) in the UI language, exact at any size. */
  formatIntegerString(value: string, locale: string): string;
  /** An amount of minor units (`grantedSavings`, `refunded`, ...) as money in the UI language, exact at any size. */
  formatMoneyString(value: string, currency: string, exponent: number, locale: string): string;
}

function countFormatter(locale: string): Intl.NumberFormat {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
}

function moneyFormatter(locale: string, currency: string, exponent: number): Intl.NumberFormat {
  // Minimum and maximum are both the exponent, so Intl neither rounds nor drops a trailing zero.
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  });
}

function memo<T>(cache: Map<string, T>, key: string, make: () => T): T {
  const found = cache.get(key);
  if (found !== undefined) return found;
  const made = make();
  cache.set(key, made);
  return made;
}

/** The formatting with `detect` deciding, once per locale, between Intl's own string formatting and grouping by hand. */
export function createReportFormat(
  detect: ExactnessDetector = (locale) => formatsDecimalStringsExactly(countFormatter(locale)),
): ReportFormat {
  const exact = new Map<string, boolean>();
  const counts = new Map<string, Intl.NumberFormat>();
  const money = new Map<string, Intl.NumberFormat>();
  const format = (decimal: string, formatter: PartsFormatter, locale: string): string =>
    memo(exact, locale, () => detect(locale))
      ? formatter.format(decimal as `${number}`)
      : formatDecimalByHand(decimal, formatter);
  return {
    formatIntegerString(value, locale) {
      assertIntegerString(value);
      return format(
        value,
        memo(counts, locale, () => countFormatter(locale)),
        locale,
      );
    },
    formatMoneyString(value, currency, exponent, locale) {
      const decimal = integerStringToDecimal(value, exponent);
      const formatter = memo(money, `${locale}|${currency}|${String(exponent)}`, () =>
        moneyFormatter(locale, currency, exponent),
      );
      return format(decimal, formatter, locale);
    },
  };
}

const reportFormat = createReportFormat();

/** A count in the UI language, exact at any size (this engine's detection). */
export function formatIntegerString(value: string, locale: string): string {
  return reportFormat.formatIntegerString(value, locale);
}

/** An amount of minor units as money in the UI language, exact at any size (this engine's detection). */
export function formatMoneyString(
  value: string,
  currency: string,
  exponent: number,
  locale: string,
): string {
  return reportFormat.formatMoneyString(value, currency, exponent, locale);
}
