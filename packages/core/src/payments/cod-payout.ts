import { isSupportedCurrency } from "../pricing/currency.js";
import { MAX_AMOUNT } from "../pricing/limits.js";
import type { Money } from "../pricing/money.js";

/*
 * The cash-on-delivery payout line (ADR 0063 §3, §4): what an admin enters when the carrier pays the collected money out,
 * and whether it settles the order, replays a line already stored, or is refused. Pure: the API locks the order and its
 * shipment, reads the stored line and writes the answer. Amounts are integer minor units. A malformed request is a typed
 * refusal; a corrupt order total or stored line is a bug and throws a RangeError. References never go to logs or events.
 */

/** Longest payout reference, in code points after trimming and NFC. */
export const COD_PAYOUT_REFERENCE_MAX_LENGTH = 128;

/*
 * Characters a reference may not contain: controls, invisible format characters (a zero-width space would make two equal
 * looking references differ), line and paragraph separators and lone surrogates.
 */
const UNSAFE_REFERENCE_CHARACTER = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u;

export type PayoutReferenceResult =
  | { readonly ok: true; readonly reference: string }
  | { readonly ok: false; readonly reason: "invalid_payout_reference" };

const INVALID_REFERENCE: PayoutReferenceResult = Object.freeze({
  ok: false as const,
  reason: "invalid_payout_reference" as const,
});

/**
 * The stored form of a payout reference: trimmed, NFC, 1 to 128 visible characters, case preserved (a bank's reference
 * may be case sensitive). The same reference typed with composed or decomposed letters gives the same text, so the
 * database uniqueness and a replay compare what a person sees.
 */
export function canonicalPayoutReference(raw: unknown): PayoutReferenceResult {
  if (typeof raw !== "string") {
    return INVALID_REFERENCE;
  }
  const reference = raw.trim().normalize("NFC");
  const length = [...reference].length;
  if (
    length === 0 ||
    length > COD_PAYOUT_REFERENCE_MAX_LENGTH ||
    UNSAFE_REFERENCE_CHARACTER.test(reference)
  ) {
    return INVALID_REFERENCE;
  }
  return Object.freeze({ ok: true as const, reference });
}

/** One stored payout line (`cod_payout`), as the decision compares and returns it. */
export interface CodPayoutLine {
  /** Canonical (see `canonicalPayoutReference`). */
  readonly payoutReference: string;
  /** What the carrier collected: always the order total. */
  readonly gross: Money;
  /** What reached the shop after the carrier's fee, when the admin entered it; same currency as the gross. */
  readonly net: Money | null;
}

export interface CodSettlementInput {
  /** The locked `sales_order.total_amount` and currency, the amount the carrier was asked to collect. */
  readonly orderTotal: Money;
  /** As the admin typed it; canonicalised here. */
  readonly payoutReference: string;
  readonly gross: Money;
  readonly net?: Money | null;
  /** The order's stored line, when it already has one. */
  readonly existing?: CodPayoutLine | null;
}

/** The refusals, in the order they are checked. */
export const COD_SETTLEMENT_REFUSALS = Object.freeze([
  "invalid_payout_reference",
  "invalid_amount",
  "currency_mismatch",
  "amount_mismatch",
  "invalid_net_amount",
  "cod_payout_conflict",
] as const);

export type CodSettlementRefusal = (typeof COD_SETTLEMENT_REFUSALS)[number];

/** `replay: true` means the stored line already says exactly this: answer the settled order, write nothing. */
export type CodSettlementDecision =
  | { readonly ok: true; readonly replay: boolean; readonly line: CodPayoutLine }
  | { readonly ok: false; readonly reason: CodSettlementRefusal };

interface MoneyLike {
  readonly amount?: unknown;
  readonly currency?: unknown;
}

function isMinorUnits(value: unknown, minimum: number): value is number {
  return (
    Number.isSafeInteger(value) && (value as number) >= minimum && (value as number) <= MAX_AMOUNT
  );
}

function asMoneyLike(value: unknown): MoneyLike {
  return typeof value === "object" && value !== null ? (value as MoneyLike) : {};
}

function isMoney(value: unknown, minimum: number): value is Money {
  const money = asMoneyLike(value);
  return isMinorUnits(money.amount, minimum) && isSupportedCurrency(money.currency);
}

function refuse(reason: CodSettlementRefusal): CodSettlementDecision {
  return Object.freeze({ ok: false as const, reason });
}

function freezeMoney(money: Money): Money {
  return Object.freeze({ amount: money.amount, currency: money.currency });
}

function assertStoredLine(line: CodPayoutLine): void {
  const canonical = canonicalPayoutReference(line.payoutReference);
  const net = line.net;
  const isValid =
    canonical.ok &&
    canonical.reference === line.payoutReference &&
    isMoney(line.gross, 1) &&
    (net === null ||
      (isMoney(net, 0) && net.currency === line.gross.currency && net.amount <= line.gross.amount));
  if (!isValid) {
    throw new RangeError("The stored cash-on-delivery payout line is corrupt");
  }
}

function sameMoney(left: Money | null, right: Money | null): boolean {
  if (left === null || right === null) return left === right;
  return left.amount === right.amount && left.currency === right.currency;
}

function sameLine(left: CodPayoutLine, right: CodPayoutLine): boolean {
  return (
    left.payoutReference === right.payoutReference &&
    sameMoney(left.gross, right.gross) &&
    sameMoney(left.net, right.net)
  );
}

/** The net the request carries (`null` when omitted), or the reason it is not acceptable. */
function requestedNet(net: unknown, gross: Money): Money | null | CodSettlementRefusal {
  if (net === undefined || net === null) return null;
  const candidate = asMoneyLike(net);
  if (candidate.currency === undefined) return "invalid_net_amount";
  if (candidate.currency !== gross.currency) return "currency_mismatch";
  if (!isMinorUnits(candidate.amount, 0) || candidate.amount > gross.amount) {
    return "invalid_net_amount";
  }
  return freezeMoney({ amount: candidate.amount, currency: gross.currency });
}

/** The line the request describes, or the first reason it is not acceptable on its own. */
function requestedLine(input: CodSettlementInput): CodPayoutLine | CodSettlementRefusal {
  const reference = canonicalPayoutReference(input.payoutReference);
  if (!reference.ok) return "invalid_payout_reference";
  const gross = asMoneyLike(input.gross);
  if (!isMinorUnits(gross.amount, 1)) return "invalid_amount";
  if (gross.currency !== input.orderTotal.currency) return "currency_mismatch";
  if (gross.amount !== input.orderTotal.amount) return "amount_mismatch";
  const grossMoney = freezeMoney(input.orderTotal);
  const net = requestedNet(input.net, grossMoney);
  if (typeof net === "string") return net;
  return Object.freeze({ payoutReference: reference.reference, gross: grossMoney, net });
}

/**
 * Whether a payout settles a dispatched COD order (ADR 0063 §3, §4). The gross must equal the order total exactly in the
 * order currency (partial collection is not settlement); the optional net is from 0 to the gross in the same currency, so
 * a carrier fee never makes a fully collected order look underpaid. The request is checked on its own first; then a
 * stored line with the same canonical reference, gross and net is a replay (an omitted net equals a stored `null`), and
 * any difference is `cod_payout_conflict`.
 */
export function decideCodSettlement(input: CodSettlementInput): CodSettlementDecision {
  if (!isMoney(input.orderTotal, 1)) {
    throw new RangeError("A cash-on-delivery order total must be a positive amount in minor units");
  }
  const existing = input.existing ?? null;
  if (existing !== null) {
    assertStoredLine(existing);
  }
  const line = requestedLine(input);
  if (typeof line === "string") {
    return refuse(line);
  }
  if (existing === null) {
    return Object.freeze({ ok: true as const, replay: false, line });
  }
  return sameLine(existing, line)
    ? Object.freeze({ ok: true as const, replay: true, line })
    : refuse("cod_payout_conflict");
}
