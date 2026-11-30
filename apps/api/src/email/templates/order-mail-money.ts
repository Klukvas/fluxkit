import { createMoney, toDecimalString } from "@fluxkit/core";

/**
 * `plain`: the amount as it is. `reduction`: a saving shown as a reduction, with the formatter's minus sign (the same
 * U+002D the storefront and the admin print before a negative amount), never written by a message. A zero saving has no
 * sign. The sign is display only: the amount is never negated or computed.
 */
export type OrderMoneyDisplay = "plain" | "reduction";

const MINUS_SIGN = "-";

/**
 * An amount of an order mail as text, at RENDER time: the exact decimal of the currency's exponent (core
 * `toDecimalString`, integers only, no float) and the ISO code, e.g. `1234.56 UAH`, `1500 JPY`, `12.345 KWD`. No symbol
 * is hardcoded (symbols and grouping are a design choice of a client's template override). The frozen variables hold
 * minor units and the code, never text, so a mail renders the same on every attempt. A negative amount, a fraction or an
 * unsupported currency is a bug of the writer (RangeError): the mail then fails `render_failed`, never prints a guess.
 */
export function formatOrderMoney(
  amount: number,
  currency: string,
  display: OrderMoneyDisplay = "plain",
): string {
  const money = createMoney(amount, currency);
  if (!money.ok || money.money.amount < 0) {
    throw new RangeError(
      "An order mail amount must be a non-negative amount in a supported currency",
    );
  }
  const sign = display === "reduction" && money.money.amount > 0 ? MINUS_SIGN : "";
  return `${sign}${toDecimalString(money.money)} ${money.money.currency}`;
}
