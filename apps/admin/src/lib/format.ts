/**
 * Display formatting of money and dates (copied from the storefront's `lib/money.ts` and `lib/date.ts`; apps may not import
 * each other). No floating point value ever holds an amount: the digits are cut out of the integer's decimal text and
 * handed to `Intl.NumberFormat` as a decimal STRING, which Intl formats exactly. The exponent comes from the admin config
 * (`GET /admin/config`: `currencyExponent`, `supportedCurrencies[].exponent`), never from `amount / 100`.
 *
 * `@fluxkit/core` (`toDecimalString`, the currency table) is NOT imported: core has a single entry and no
 * `"sideEffects": false`, so one import pulls zod and the whole core into the bundle (measured in step 4b: 88.6 KB
 * minified for `parseDecimalString` plus `toDecimalString`; see `apps/admin/README.md`).
 */

export interface MoneyValue {
  amount: number;
  currency: string;
}

const MAX_EXPONENT = 20;

/** Decimal text of `amount` minor units with `exponent` fraction digits: `(123456, 2)` is `"1234.56"`. Throws on a bug. */
export function minorUnitsToDecimalString(amount: number, exponent: number): string {
  if (!Number.isSafeInteger(amount)) {
    throw new RangeError("A money amount must be a safe integer count of minor units.");
  }
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > MAX_EXPONENT) {
    throw new RangeError(`The currency exponent must be an integer from 0 to ${MAX_EXPONENT}.`);
  }
  const magnitude = BigInt(amount) < 0n ? -BigInt(amount) : BigInt(amount);
  const sign = amount < 0 ? "-" : "";
  if (exponent === 0) return `${sign}${magnitude}`;
  const digits = magnitude.toString().padStart(exponent + 1, "0");
  return `${sign}${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
}

const formatters = new Map<string, Intl.NumberFormat>();

function formatterFor(locale: string, currency: string, exponent: number): Intl.NumberFormat {
  const key = `${locale}|${currency}|${exponent}`;
  let formatter = formatters.get(key);
  if (formatter === undefined) {
    // Minimum and maximum are both the exponent, so Intl neither rounds an exact amount nor drops a trailing zero.
    formatter = new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      minimumFractionDigits: exponent,
      maximumFractionDigits: exponent,
    });
    formatters.set(key, formatter);
  }
  return formatter;
}

/**
 * How an amount is shown. `signed`: as the API gives it. `reduction`: a positive saving of the API shown as a reduction,
 * printed by the same Intl formatter as a negative amount, so it carries the locale's own minus sign (one form for every
 * negative money text). The sign is display only: the amount is never negated or computed.
 */
export type MoneyDisplay = "signed" | "reduction";

/**
 * `exponent` is the currency's exponent from the admin config. A `reduction` of a negative amount is a bug of the caller
 * and throws; a zero reduction has no sign.
 */
export function formatMoney(
  money: MoneyValue,
  exponent: number,
  locale: string,
  display: MoneyDisplay = "signed",
): string {
  if (display === "reduction" && money.amount < 0) {
    throw new RangeError("A reduction is shown for a non-negative saving only.");
  }
  const decimal = minorUnitsToDecimalString(money.amount, exponent);
  // The saving's digits handed to Intl as a negative decimal string: Intl places and draws the sign, nothing is computed.
  const shown = display === "reduction" && money.amount > 0 ? `-${decimal}` : decimal;
  // Digits, at most one dot and a leading minus by construction, which is what the string-numeric type states.
  return formatterFor(locale, money.currency, exponent).format(shown as `${number}`);
}

export interface DateFormatOptions {
  /** IANA zone. Omitted: the browser's zone (there is no shop time zone setting, plan gap 18). */
  timeZone?: string;
}

function toDate(value: string | Date): Date {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) {
    throw new RangeError("Cannot format an invalid date.");
  }
  return date;
}

function format(
  value: string | Date,
  locale: string,
  options: Intl.DateTimeFormatOptions,
  zone: DateFormatOptions,
): string {
  return new Intl.DateTimeFormat(locale, {
    ...options,
    ...(zone.timeZone === undefined ? {} : { timeZone: zone.timeZone }),
  }).format(toDate(value));
}

/** Calendar date, for example "19 жовтня 2026 р." or "October 19, 2026". An invalid date throws. */
export function formatDate(
  value: string | Date,
  locale: string,
  zone: DateFormatOptions = {},
): string {
  return format(value, locale, { dateStyle: "long" }, zone);
}

/** Date and time, for example the last sign-in. An invalid date throws. */
export function formatDateTime(
  value: string | Date,
  locale: string,
  zone: DateFormatOptions = {},
): string {
  return format(value, locale, { dateStyle: "long", timeStyle: "short" }, zone);
}

/** The first and last name joined, a missing part skipped; `""` when the customer gave neither. */
export function fullName(firstName: string | null, lastName: string | null): string {
  return [firstName, lastName]
    .map((part) => part?.trim() ?? "")
    .filter((part) => part !== "")
    .join(" ");
}
