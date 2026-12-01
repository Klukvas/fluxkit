/*
 * The coupon report's numbers (`GET /admin/coupons/report`): every count and minor-unit amount is an exact base-10 integer
 * STRING, because sums can pass 2^53 (discounts plan 9, review F12). They are formatted from their digits: Intl receives a
 * decimal STRING, which it formats exactly; nothing goes through `Number`, so "9100000000000001" stays that number.
 */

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

const countFormatters = new Map<string, Intl.NumberFormat>();
const moneyFormatters = new Map<string, Intl.NumberFormat>();

/** A count (`placements`, `uses`, ...) in the UI language, exact at any size. */
export function formatIntegerString(value: string, locale: string): string {
  assertIntegerString(value);
  let formatter = countFormatters.get(locale);
  if (formatter === undefined) {
    formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
    countFormatters.set(locale, formatter);
  }
  return formatter.format(value as `${number}`);
}

/** An amount of minor units (`grantedSavings`, `refunded`, ...) as money in the UI language, exact at any size. */
export function formatMoneyString(
  value: string,
  currency: string,
  exponent: number,
  locale: string,
): string {
  const decimal = integerStringToDecimal(value, exponent);
  const key = `${locale}|${currency}|${exponent}`;
  let formatter = moneyFormatters.get(key);
  if (formatter === undefined) {
    // Minimum and maximum are both the exponent, so Intl neither rounds nor drops a trailing zero.
    formatter = new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      minimumFractionDigits: exponent,
      maximumFractionDigits: exponent,
    });
    moneyFormatters.set(key, formatter);
  }
  return formatter.format(decimal as `${number}`);
}
