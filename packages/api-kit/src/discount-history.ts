/*
 * The order history of a discount definition (discounts plan 9 "uses" and "report", `docs/contracts/README.md`,
 * "Pricing extension points"): what a feature's admin reads about its definitions' uses from core order history
 * (`order_discount` and its orders and payments). Read-only; no contact data, no email, no customer id leaves the port.
 */

/** `@Inject(DISCOUNT_HISTORY) history: DiscountHistoryReader`. Provided by the API's pricing module (global). */
export const DISCOUNT_HISTORY = Symbol("DISCOUNT_HISTORY");

/** The longest period of one report or use list, in days (plan 9). */
export const DISCOUNT_HISTORY_MAX_DAYS = 366;

/** The largest page of `uses`, and the deepest offset. */
export const DISCOUNT_USES_MAX_LIMIT = 100;
export const DISCOUNT_USES_MAX_OFFSET = 10_000;

/**
 * Where an order with a snapshot stands now (owner answer 1A): `held` awaits payment and holds its use, `released` is an
 * unpaid cancellation or expiry (its use is free again), `paid` was paid (it keeps its use, also when it was cancelled or
 * refunded later). Uses = `held` + `paid`.
 */
export type DiscountUseState = "held" | "released" | "paid";

/** A half-open UTC period `[from, to)`: `from < to`, at most `DISCOUNT_HISTORY_MAX_DAYS` days. */
export interface DiscountHistoryPeriod {
  readonly from: Date;
  readonly to: Date;
}

export interface DiscountUsesQuery {
  readonly source: string;
  readonly definitionId: string;
  /** Snapshots written in this period only; absent: all of them. */
  readonly period?: DiscountHistoryPeriod;
  /** 1 to `DISCOUNT_USES_MAX_LIMIT`. */
  readonly limit: number;
  /** 0 to `DISCOUNT_USES_MAX_OFFSET`. */
  readonly offset: number;
}

/** One order discounted by the definition. Savings in minor units of `currency` (each at most 10^12, safe integers). */
export interface DiscountUseRecord {
  readonly orderId: string;
  readonly orderNumber: string;
  /** ISO 8601, UTC. */
  readonly placedAt: string;
  /** The order's status (`awaiting_payment`, `paid`, `fulfilled`, `cancelled`, `expired`). */
  readonly orderStatus: string;
  readonly state: DiscountUseState;
  /** The definition revision the order was priced with. */
  readonly revision: number;
  readonly currency: string;
  readonly merchandiseSavings: number;
  readonly shippingSavings: number;
  readonly savings: number;
}

export interface DiscountUsesPage {
  readonly items: readonly DiscountUseRecord[];
  readonly total: number;
}

export interface DiscountReportQuery {
  readonly source: string;
  readonly period: DiscountHistoryPeriod;
}

/**
 * One definition in one currency: snapshots written in the period, classified by their order's state at `asOf`.
 * Every count and amount is an exact base-10 integer string (never a JS number: sums can pass 2^53).
 */
export interface DiscountReportRow {
  readonly definitionId: string;
  readonly currency: string;
  readonly placements: string;
  readonly uses: string;
  readonly held: string;
  readonly released: string;
  readonly paid: string;
  /** Savings of the uses (`held` + `paid`); refunds never lower it. */
  readonly grantedSavings: string;
  /** Savings of the `paid` orders. */
  readonly paidSavings: string;
}

/**
 * Money returned on the succeeded payments of the same orders, by definition and currency. NOT attributed to the
 * discount or to any line: a refund is an amount of the payment only (plan 8). `refunded`: our succeeded refunds.
 * `external`: money the provider's stored final amount shows returned outside the shop, beyond our active refunds.
 */
export interface DiscountReportRefunds {
  readonly definitionId: string;
  readonly currency: string;
  readonly refunded: string;
  readonly external: string;
}

export interface DiscountReport {
  /** The moment of the report's one consistent snapshot, ISO 8601 UTC. */
  readonly asOf: string;
  readonly from: string;
  readonly to: string;
  /** Ordered by definition id, then currency; definitions without a snapshot in the period are absent. */
  readonly rows: readonly DiscountReportRow[];
  readonly refunds: readonly DiscountReportRefunds[];
}

/**
 * Both reads run on the API's pool, on a connection of their own. Malformed input (a source outside
 * `^[a-z][a-z0-9_]{0,63}$`, an id that is not a UUID, an invalid or too long period, a limit or offset out of range)
 * rejects with a `RangeError` before any statement.
 */
export interface DiscountHistoryReader {
  /** The definition's orders, newest snapshot first (then id); one statement for the page, one for `total`. */
  uses(query: DiscountUsesQuery): Promise<DiscountUsesPage>;
  /** Every definition of `source`, in ONE consistent snapshot (a read-only REPEATABLE READ transaction). */
  report(query: DiscountReportQuery): Promise<DiscountReport>;
}
