import { parseDecimalAmount } from "../../lib/money-input";

/*
 * A percentage code's benefit: integer basis points from 1 to 10 000 (discounts plan 3, `docs/api/features-coupons.md`),
 * typed and shown as a percent with at most two decimals. The text is read with the money field's grammar
 * (`parseDecimalAmount` with two fraction digits, BigInt inside), so `12.34` is 1234 exactly and nothing is ever a float.
 */

export const MIN_BASIS_POINTS = 1;
export const MAX_BASIS_POINTS = 10_000;
/** One percent is 100 basis points: the decimals a percent may have. */
const PERCENT_DECIMALS = 2;

export type PercentInputFailure =
  "empty" | "comma_separator" | "invalid_format" | "too_many_decimals" | "out_of_range";

export type PercentInput =
  { ok: true; basisPoints: number } | { ok: false; reason: PercentInputFailure };

/**
 * The basis points of a typed percent. Spaces around it are trimmed; a comma is refused with its own reason (as in a price
 * field, a comma is never guessed to be the decimal separator); a negative, zero or above 100 is out of range.
 */
export function parsePercentInput(text: string): PercentInput {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: false, reason: "empty" };
  if (trimmed.includes(",")) return { ok: false, reason: "comma_separator" };
  const parsed = parseDecimalAmount(trimmed, PERCENT_DECIMALS);
  if (!parsed.ok) {
    if (parsed.reason === "too_many_decimals" || parsed.reason === "invalid_format") {
      return { ok: false, reason: parsed.reason };
    }
    // `negative_zero` and `amount_out_of_range`: no percent a code can have.
    return { ok: false, reason: "out_of_range" };
  }
  if (parsed.amount < MIN_BASIS_POINTS || parsed.amount > MAX_BASIS_POINTS) {
    return { ok: false, reason: "out_of_range" };
  }
  return { ok: true, basisPoints: parsed.amount };
}

function assertBasisPoints(basisPoints: number): void {
  if (
    !Number.isInteger(basisPoints) ||
    basisPoints < MIN_BASIS_POINTS ||
    basisPoints > MAX_BASIS_POINTS
  ) {
    throw new RangeError(
      `Basis points must be an integer from ${MIN_BASIS_POINTS} to ${MAX_BASIS_POINTS}.`,
    );
  }
}

/** The field's text for stored basis points: `1250` is `12.5`, `1000` is `10` (no trailing zeros), cut from the digits. */
export function basisPointsToPercentText(basisPoints: number): string {
  assertBasisPoints(basisPoints);
  const digits = String(basisPoints).padStart(PERCENT_DECIMALS + 1, "0");
  const whole = digits.slice(0, -PERCENT_DECIMALS);
  const fraction = digits.slice(-PERCENT_DECIMALS).replace(/0+$/, "");
  return fraction === "" ? whole : `${whole}.${fraction}`;
}

const formatters = new Map<string, Intl.NumberFormat>();

/**
 * The percent in the UI language (`12.5%`, `12,34 %`). Intl gets the share as a decimal STRING (`0.125`), which it formats
 * exactly; at most two decimals of a percent exist, so nothing is rounded.
 */
export function formatBasisPoints(basisPoints: number, locale: string): string {
  assertBasisPoints(basisPoints);
  let formatter = formatters.get(locale);
  if (formatter === undefined) {
    formatter = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 });
    formatters.set(locale, formatter);
  }
  const digits = String(basisPoints).padStart(5, "0");
  const share = `${digits.slice(0, -4)}.${digits.slice(-4)}`;
  // Digits and one dot by construction, which is what the string-numeric type states.
  return formatter.format(share as `${number}`);
}
