import { drizzle } from "drizzle-orm/node-postgres";
import { sql, type SQL } from "drizzle-orm";
import {
  DISCOUNT_HISTORY_MAX_DAYS,
  DISCOUNT_USES_MAX_LIMIT,
  DISCOUNT_USES_MAX_OFFSET,
  type DiscountHistoryPeriod,
  type DiscountHistoryReader,
  type DiscountReport,
  type DiscountReportQuery,
  type DiscountReportRefunds,
  type DiscountReportRow,
  type DiscountUseRecord,
  type DiscountUseState,
  type DiscountUsesPage,
  type DiscountUsesQuery,
} from "@fluxkit/api-kit";
import { REFUND_ACTIVE_STATUSES } from "@fluxkit/core";
import type pg from "pg";
import type { DbExecutor } from "../common/transaction.js";
import * as schema from "../database/schema/index.js";
import { checkDefinition } from "./discount-usage.port.js";

const DAY_MS = 86_400_000;
const SOURCE = /^[a-z][a-z0-9_]{0,63}$/;
const USE_STATES: readonly DiscountUseState[] = Object.freeze(["held", "released", "paid"]);
const ISO_UTC = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

/** A half-open period of real instants, `from < to`, at most `DISCOUNT_HISTORY_MAX_DAYS` days; else a RangeError. */
export function checkHistoryPeriod(period: DiscountHistoryPeriod): void {
  const { from, to } = period;
  if (!(from instanceof Date) || !(to instanceof Date)) {
    throw new RangeError("A discount history period needs from and to as dates");
  }
  const start = from.getTime();
  const end = to.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
    throw new RangeError("A discount history period needs valid instants with from before to");
  }
  if (end - start > DISCOUNT_HISTORY_MAX_DAYS * DAY_MS) {
    throw new RangeError(
      `A discount history period is at most ${String(DISCOUNT_HISTORY_MAX_DAYS)} days`,
    );
  }
}

function checkSource(source: string): void {
  if (typeof source !== "string" || !SOURCE.test(source)) {
    throw new RangeError("A discount source must match ^[a-z][a-z0-9_]{0,63}$");
  }
}

function checkPage(limit: number, offset: number): void {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > DISCOUNT_USES_MAX_LIMIT) {
    throw new RangeError(`A discount use page holds 1 to ${String(DISCOUNT_USES_MAX_LIMIT)} rows`);
  }
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > DISCOUNT_USES_MAX_OFFSET) {
    throw new RangeError(`A discount use offset is 0 to ${String(DISCOUNT_USES_MAX_OFFSET)}`);
  }
}

/**
 * Where the order of a snapshot stands now (owner answer 1A): paid (it keeps its use, also cancelled or refunded later),
 * released (an unpaid cancellation or expiry) or held (awaiting payment). The same split as the host's use count.
 */
const USE_STATE = sql`case when o.paid_at is not null then 'paid'
  when o.status in ('cancelled', 'expired') then 'released' else 'held' end`;

function snapshotsOf(source: string, extra: SQL | undefined, period?: DiscountHistoryPeriod): SQL {
  const window =
    period === undefined
      ? sql``
      : sql` and od.created_at >= ${period.from.toISOString()}::timestamptz and od.created_at < ${period.to.toISOString()}::timestamptz`;
  return sql`od.source = ${source}${extra ?? sql``}${window}`;
}

const integerText = (value: unknown): string => {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new Error("A discount history aggregate is not a non-negative integer");
  }
  return value;
};

const safeInteger = (value: unknown): number => {
  const parsed = Number(integerText(value));
  if (!Number.isSafeInteger(parsed)) {
    throw new Error("A discount history amount is out of the safe integer range");
  }
  return parsed;
};

function useState(value: unknown): DiscountUseState {
  if (!(USE_STATES as readonly unknown[]).includes(value)) {
    throw new Error("A discount use has an unknown state");
  }
  return value as DiscountUseState;
}

type UseRow = {
  order_id: string;
  number: string;
  placed_at: string;
  status: string;
  state: string;
  revision: number;
  currency: string;
  merchandise_amount: string;
  shipping_amount: string;
};

function useRecord(row: UseRow): DiscountUseRecord {
  const merchandise = safeInteger(row.merchandise_amount);
  const shipping = safeInteger(row.shipping_amount);
  return Object.freeze({
    orderId: row.order_id,
    orderNumber: row.number,
    placedAt: row.placed_at,
    orderStatus: row.status,
    state: useState(row.state),
    revision: Number(row.revision),
    currency: row.currency,
    merchandiseSavings: merchandise,
    shippingSavings: shipping,
    savings: merchandise + shipping,
  });
}

/** One definition's orders, newest snapshot first; ids, numbers, states and amounts only (no contact, no customer). */
export async function discountUsesOf(
  db: DbExecutor,
  query: DiscountUsesQuery,
): Promise<DiscountUsesPage> {
  checkSource(query.source);
  checkDefinition(query.source, query.definitionId);
  checkPage(query.limit, query.offset);
  if (query.period !== undefined) checkHistoryPeriod(query.period);
  const where = snapshotsOf(
    query.source,
    sql` and od.source_id = ${query.definitionId.toLowerCase()}::uuid`,
    query.period,
  );
  const page = await db.execute<UseRow>(sql`
    select o.id::text as order_id, o.number,
           to_char(o.placed_at at time zone 'UTC', ${sql.raw(ISO_UTC)}) as placed_at,
           o.status, ${USE_STATE} as state, od.revision, od.currency,
           od.merchandise_amount::text as merchandise_amount, od.shipping_amount::text as shipping_amount
      from order_discount od inner join sales_order o on o.id = od.order_id
     where ${where}
     order by od.created_at desc, od.id desc
     limit ${query.limit} offset ${query.offset}`);
  const total = await db.execute<{ total: string }>(sql`
    select count(*)::text as total from order_discount od where ${where}`);
  return Object.freeze({
    items: Object.freeze(page.rows.map(useRecord)),
    total: safeInteger(total.rows[0]?.total),
  });
}

type ReportRow = {
  definition_id: string;
  currency: string;
  placements: string;
  uses: string;
  held: string;
  released: string;
  paid: string;
  granted_savings: string;
  paid_savings: string;
};

type RefundRow = {
  definition_id: string;
  currency: string;
  refunded: string;
  external: string;
};

const ACTIVE_REFUNDS = sql.raw(REFUND_ACTIVE_STATUSES.map((status) => `'${status}'`).join(", "));

/**
 * The report's three statements on `db` (call it inside ONE read-only REPEATABLE READ transaction: the first statement
 * takes the snapshot, so `asOf` is that snapshot's time and the other two read the same data). Every aggregate is cast to
 * text in SQL: `count` is a bigint and `sum` of bigints a numeric, both exact, never a JS number.
 */
export async function discountReportOf(
  db: DbExecutor,
  query: DiscountReportQuery,
): Promise<DiscountReport> {
  checkSource(query.source);
  checkHistoryPeriod(query.period);
  const where = snapshotsOf(query.source, undefined, query.period);
  const asOf = await db.execute<{ as_of: string }>(
    sql`select to_char(statement_timestamp() at time zone 'UTC', ${sql.raw(ISO_UTC)}) as as_of`,
  );
  const rows = await db.execute<ReportRow>(sql`
    with snapshot as (
      select od.source_id, od.currency, od.merchandise_amount + od.shipping_amount as savings, ${USE_STATE} as state
        from order_discount od inner join sales_order o on o.id = od.order_id
       where ${where}
    )
    select source_id::text as definition_id, currency,
           count(*)::text as placements,
           count(*) filter (where state <> 'released')::text as uses,
           count(*) filter (where state = 'held')::text as held,
           count(*) filter (where state = 'released')::text as released,
           count(*) filter (where state = 'paid')::text as paid,
           coalesce(sum(savings) filter (where state <> 'released'), 0)::text as granted_savings,
           coalesce(sum(savings) filter (where state = 'paid'), 0)::text as paid_savings
      from snapshot
     group by source_id, currency
     order by source_id, currency`);
  const refunds = await db.execute<RefundRow>(sql`
    with discounted as (
      select od.source_id, od.currency, od.order_id from order_discount od where ${where}
    ),
    paid_payment as (
      select d.source_id, d.currency, p.amount, p.final_amount, p.refunded_amount,
             (select coalesce(sum(r.amount), 0) from payment_refund r
               where r.payment_id = p.id and r.status in (${ACTIVE_REFUNDS})) as ours_active
        from discounted d inner join payment p on p.order_id = d.order_id
       where p.status = 'succeeded'
    )
    select source_id::text as definition_id, currency,
           coalesce(sum(refunded_amount), 0)::text as refunded,
           coalesce(sum(greatest(0, amount - final_amount - ours_active)) filter (where final_amount is not null), 0)::text as external
      from paid_payment
     group by source_id, currency
     order by source_id, currency`);
  const asOfText = asOf.rows[0]?.as_of;
  if (asOfText === undefined) {
    throw new Error("The discount report read no snapshot time");
  }
  return Object.freeze({
    asOf: asOfText,
    from: query.period.from.toISOString(),
    to: query.period.to.toISOString(),
    rows: Object.freeze(
      rows.rows.map((row): DiscountReportRow =>
        Object.freeze({
          definitionId: row.definition_id,
          currency: row.currency,
          placements: integerText(row.placements),
          uses: integerText(row.uses),
          held: integerText(row.held),
          released: integerText(row.released),
          paid: integerText(row.paid),
          grantedSavings: integerText(row.granted_savings),
          paidSavings: integerText(row.paid_savings),
        }),
      ),
    ),
    refunds: Object.freeze(
      refunds.rows.map((row): DiscountReportRefunds =>
        Object.freeze({
          definitionId: row.definition_id,
          currency: row.currency,
          refunded: integerText(row.refunded),
          external: integerText(row.external),
        }),
      ),
    ),
  });
}

/** `work` on a connection of its own in ONE read-only REPEATABLE READ transaction: every statement reads one snapshot. */
async function inReadSnapshot<T>(
  pool: pg.Pool,
  work: (transaction: DbExecutor) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    return await drizzle(client, { schema }).transaction(work, {
      isolationLevel: "repeatable read",
      accessMode: "read only",
    });
  } finally {
    client.release();
  }
}

/**
 * The `DISCOUNT_HISTORY` reader of the API kit (discounts plan 9): a feature's admin use list and report from core order
 * history. Each call runs on a connection of its own in ONE read-only REPEATABLE READ transaction, so a use page and its
 * total, and the report's counts, savings and refunds, each come from one consistent snapshot. Malformed queries are
 * refused before any connection is taken. Read-only; no contact, email or customer id is read.
 */
export function createDiscountHistoryReader(pool: pg.Pool): DiscountHistoryReader {
  return Object.freeze({
    async uses(query: DiscountUsesQuery): Promise<DiscountUsesPage> {
      checkSource(query.source);
      checkDefinition(query.source, query.definitionId);
      return inReadSnapshot(pool, (transaction) => discountUsesOf(transaction, query));
    },
    async report(query: DiscountReportQuery): Promise<DiscountReport> {
      checkSource(query.source);
      checkHistoryPeriod(query.period);
      return inReadSnapshot(pool, (transaction) => discountReportOf(transaction, query));
    },
  });
}
