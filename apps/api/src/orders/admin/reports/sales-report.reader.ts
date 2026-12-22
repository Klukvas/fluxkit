import { Inject, Injectable } from "@nestjs/common";
import { resolveTextWithFallback } from "@fluxkit/core";
import { sql } from "drizzle-orm";
import { LOCALE_CONFIG, type LocaleConfig } from "../../../common/locale.js";
import { validationFailed } from "../../../common/problem.js";
import type { Transaction } from "../../../common/transaction.js";
import { DRIZZLE, type Database } from "../../../database/database.module.js";
import type { SalesQuery, SalesReport } from "./sales-report.schemas.js";

export function averageOrderAmount(gross: string, paid: string): string | null {
  const count = BigInt(paid);
  // Stored order totals are non-negative. Add half the divisor before integer division.
  return count === 0n ? null : ((BigInt(gross) + count / 2n) / count).toString();
}

type PeriodRow = {
  start_date: string;
  end_date: string;
  placed: string;
  paid: string;
  gross: string;
  cancelled: string;
  cancelled_amount: string;
};
type SkuRow = {
  sku: string;
  units: string;
  locale: string;
  product_title: Record<string, string>;
  variant_title: Record<string, string> | null;
};

export async function salesReportOf(
  db: Transaction,
  query: SalesQuery,
  defaultLocale: string,
): Promise<SalesReport> {
  const { from, to, currency, timeZone, interval } = query;
  // Check exact spelling before AT TIME ZONE. Node and PostgreSQL can ship different tzdata.
  // The first statement establishes the repeatable-read snapshot.
  const snapshot = await db.execute<{ supported: boolean; as_of: string }>(sql`
    select set_config('statement_timeout', '5s', true),
           to_char(statement_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as as_of,
           exists (select 1 from pg_timezone_names where name = ${timeZone}) as supported
  `);
  const [context] = snapshot.rows;
  if (!context?.supported) {
    throw validationFailed([
      { path: "timeZone", code: "invalid", message: "Unsupported time zone" },
    ]);
  }
  const unit = interval === "day" ? "day" : "month";
  // PostgreSQL can resolve a repeated midnight to its later occurrence. Pad the indexed
  // scan for offset changes, then use the same local clock as the buckets for membership.
  const cohort = sql`o.currency = ${currency}
    and o.placed_at >= (${from}::date::timestamp at time zone ${timeZone}) - interval '24 hours'
    and o.placed_at < (${to}::date::timestamp at time zone ${timeZone}) + interval '24 hours'
    and (o.placed_at at time zone ${timeZone}) >= ${from}::date::timestamp
    and (o.placed_at at time zone ${timeZone}) < ${to}::date::timestamp`;

  // Generate local midnights without a time zone so a DST day still advances by one date.
  const periods = await db.execute<PeriodRow>(sql`
    with bounds as (
     select ${from}::date::timestamp as lo, ${to}::date::timestamp as hi,
            ${unit === "day" ? "1 day" : "1 month"}::interval as step
    ), metrics as (
     select date_trunc(${unit}, o.placed_at at time zone ${timeZone}) as bucket,
            count(*)::text as placed, count(o.paid_at)::text as paid,
            sum(o.total_amount) filter (where o.paid_at is not null)::text as gross,
            count(o.paid_at) filter (where o.status = 'cancelled')::text as cancelled,
            sum(o.total_amount) filter (where o.status = 'cancelled' and o.paid_at is not null)::text as cancelled_amount
     from sales_order o where ${cohort}
     group by 1
    )
    select to_char(greatest(lo, d), 'YYYY-MM-DD') as start_date,
           to_char(least(hi, d + step), 'YYYY-MM-DD') as end_date,
           coalesce(placed, '0') as placed, coalesce(paid, '0') as paid, coalesce(gross, '0') as gross,
           coalesce(cancelled, '0') as cancelled, coalesce(cancelled_amount, '0') as cancelled_amount
    from bounds cross join lateral generate_series(date_trunc(${unit}, lo), hi - interval '1 day', step) as dates(d)
    left join metrics on bucket = d order by d
  `);
  if (!periods.rows.length)
    throw new Error("A validated sales period must contain at least one bucket");

  // The window sees every paid line before DISTINCT ON picks one coherent pair of titles.
  const leaders = await db.execute<SkuRow>(sql`
    select sku, locale, product_title, variant_title, quantity::text as units from (
     select distinct on (i.sku) i.sku, o.locale, i.product_title, i.variant_title,
            sum(i.quantity) over (partition by i.sku) as quantity
     from sales_order o join order_item i on i.order_id = o.id
     where ${cohort} and o.paid_at is not null
     order by i.sku, o.placed_at desc, i.created_at desc, i.position desc, i.id desc
    ) ranked order by quantity desc, sku asc limit 10
  `);

  function total(field: "placed" | "paid" | "gross" | "cancelled" | "cancelled_amount") {
    return periods.rows.reduce((sum, row) => sum + BigInt(row[field]), 0n).toString();
  }
  const paidOrders = total("paid");
  const grossPaidAmount = total("gross");
  return {
    asOf: context.as_of,
    from,
    to,
    currency,
    timeZone,
    interval,
    totals: {
      placedOrders: total("placed"),
      paidOrders,
      grossPaidAmount,
      averageOrderAmount: averageOrderAmount(grossPaidAmount, paidOrders),
      cancelledAfterPayment: total("cancelled"),
      cancelledAfterPaymentAmount: total("cancelled_amount"),
    },
    buckets: periods.rows.map((row) => ({
      from: row.start_date,
      to: row.end_date,
      placedOrders: row.placed,
      paidOrders: row.paid,
      grossPaidAmount: row.gross,
    })),
    topVariants: leaders.rows.map((row) => ({
      sku: row.sku,
      units: row.units,
      productTitle: resolveTextWithFallback(row.product_title, row.locale, defaultLocale) ?? "",
      variantTitle: resolveTextWithFallback(row.variant_title, row.locale, defaultLocale) ?? null,
    })),
  };
}

@Injectable()
export class SalesReportReader {
  constructor(
    @Inject(DRIZZLE) private readonly database: Database,
    @Inject(LOCALE_CONFIG) private readonly locale: LocaleConfig,
  ) {}

  read(query: SalesQuery): Promise<SalesReport> {
    return this.database.transaction((db) => salesReportOf(db, query, this.locale.defaultLocale), {
      isolationLevel: "repeatable read",
      accessMode: "read only",
    });
  }
}
