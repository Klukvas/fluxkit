import type { AdminConfig, AdminSalesInterval, AdminSalesReportOptions } from "@fluxkit/api-client";
import { isCalendarDay, nextDay } from "../../lib/date-range";
import { readEnum, writeQuery } from "../../router/query";

export interface ReportFilters {
  from: string;
  /** Inclusive in both the form and the URL. */
  to: string;
  interval: AdminSalesInterval;
  currency: string;
  timeZone: string;
}

export type ReportConfig = Pick<AdminConfig, "shopCurrency" | "supportedCurrencies">;
export type Preset = "today" | "7" | "30";
const DAY_MS = 86_400_000;

function calendarToday(timeZone: string, now: Date): string {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    // Intl may not know the URL zone. Seed dates only, leaving the zone for the API to check.
    return now.toISOString().slice(0, 10);
  }
  const parts = formatter.formatToParts(now);
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

export function presetDates(preset: Preset, timeZone: string, now: Date) {
  const to = calendarToday(timeZone, now);
  // Work on calendar dates, independently of short or long days in the report zone.
  const daysBack = preset === "today" ? 0 : preset === "7" ? 6 : 29;
  const from = new Date(Date.parse(to) - daysBack * DAY_MS).toISOString().slice(0, 10);
  return { from, to };
}

export function defaultReportFilters(
  config: ReportConfig,
  browserZone: string,
  now: Date,
): ReportFilters {
  return readReportFilters(new URLSearchParams(), config, browserZone, now);
}

export function readReportFilters(
  params: URLSearchParams,
  config: ReportConfig,
  browserZone: string,
  now: Date,
): ReportFilters {
  const timeZone = params.get("timeZone") || (browserZone.includes("/") ? browserZone : "UTC");
  const dates =
    params.has("from") || params.has("to")
      ? { from: params.get("from") ?? "", to: params.get("to") ?? "" }
      : presetDates("30", timeZone, now);
  return {
    ...dates,
    interval: readEnum(params, "interval", ["day", "month"]) ?? "day",
    currency:
      readEnum(
        params,
        "currency",
        config.supportedCurrencies.map(({ code }) => code),
      ) ?? config.shopCurrency,
    timeZone,
  };
}

export function writeReportFilters(filters: ReportFilters): string {
  const { from, to, interval, currency, timeZone } = filters;
  return writeQuery({ from, to, interval, currency, timeZone });
}

export type ReportRequest =
  | { ok: true; options: AdminSalesReportOptions }
  | {
      ok: false;
      field: "from" | "to";
      message: "report.error.date" | "report.error.order" | "report.error.length";
    };

export function reportRequest(filters: ReportFilters): ReportRequest {
  const { from, to } = filters;
  for (const field of ["from", "to"] as const) {
    if (!isCalendarDay(filters[field])) return { ok: false, field, message: "report.error.date" };
  }
  if (from > to) return { ok: false, field: "to", message: "report.error.order" };
  const exclusive = nextDay(to);
  if (Date.parse(exclusive) - Date.parse(from) > 366 * DAY_MS) {
    return { ok: false, field: "to", message: "report.error.length" };
  }
  return { ok: true, options: { ...filters, to: exclusive } };
}

/** Count local calendar buckets in a validated, half-open API range. */
export function reportBucketCount({ from, to, interval }: AdminSalesReportOptions): number {
  if (interval !== "month") return (Date.parse(to) - Date.parse(from)) / DAY_MS;
  const first = new Date(from);
  const last = new Date(Date.parse(to) - DAY_MS);
  return (
    (last.getUTCFullYear() - first.getUTCFullYear()) * 12 +
    last.getUTCMonth() -
    first.getUTCMonth() +
    1
  );
}

export function selectedPreset(filters: ReportFilters, now: Date): Preset | "custom" {
  for (const preset of ["today", "7", "30"] as const) {
    const dates = presetDates(preset, filters.timeZone, now);
    if (dates.from === filters.from && dates.to === filters.to) return preset;
  }
  return "custom";
}
