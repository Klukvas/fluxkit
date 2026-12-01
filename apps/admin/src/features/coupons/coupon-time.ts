import {
  isoToLocalInput,
  localInputToIso,
  type LocalTimeNote,
} from "../../areas/banners/banner-time";
import { placedRange } from "../../lib/date-range";

/*
 * Dates of the coupon screens. A coupon's start and end are UTC instants, half-open `[startsAt, endsAt)` (discounts plan 3);
 * the admin types the wall clock of the browser's zone (the shop has no time zone setting) in a `datetime-local` field and
 * sees the UTC instant that is sent, written out from its digits ("2026-12-01 08:00 UTC"). The conversion is the home
 * banners' (`banner-time.ts`: DST gaps move forward, repeated hours take the earlier instant). The report's period is two
 * calendar days in the same zone, both included (the orders filter's `placedRange`), sent as UTC.
 */

export type CouponDateRead =
  | { kind: "none" }
  | { kind: "invalid" }
  | { kind: "instant"; iso: string; preview: string; note: LocalTimeNote | null };

/** "2026-12-01T08:00:00.000Z" as "2026-12-01 08:00 UTC" (the seconds are not shown; the field has none). */
export function utcPreview(iso: string): string {
  const instant = Date.parse(iso);
  if (Number.isNaN(instant)) throw new RangeError("Not an instant.");
  const text = new Date(instant).toISOString();
  return `${text.slice(0, 10)} ${text.slice(11, 16)} UTC`;
}

/** A typed start or end: no bound (empty), not a date and time, or the UTC instant with its preview and DST note. */
export function readCouponDate(text: string, timeZone: string): CouponDateRead {
  const read = localInputToIso(text, timeZone);
  if (!read.ok) return { kind: "invalid" };
  if (read.value === null) return { kind: "none" };
  return { kind: "instant", iso: read.value, preview: utcPreview(read.value), note: read.note };
}

/** The field's text for a stored instant (`""` for none), in the browser's zone. */
export function couponInputFromIso(iso: string | null, timeZone: string): string {
  return isoToLocalInput(iso, timeZone);
}

/** The API's longest report period (`GET /admin/coupons/report`). */
export const MAX_REPORT_DAYS = 366;
const MS_PER_DAY = 86_400_000;

export type ReportPeriodFailure =
  "required" | "invalid_day" | "end_before_start" | "out_of_range" | "too_long";

export type ReportPeriod =
  | { ok: true; from: string; to: string }
  | { ok: false; field: "from" | "to"; reason: ReportPeriodFailure };

/** `from` and `to` of the report for the days `fromDay` to `toDay` (both included), or why the API would refuse them. */
export function reportPeriod(fromDay: string, toDay: string, timeZone: string): ReportPeriod {
  if (fromDay === "") return { ok: false, field: "from", reason: "required" };
  if (toDay === "") return { ok: false, field: "to", reason: "required" };
  const range = placedRange(fromDay, toDay, timeZone);
  if (!range.ok) return range;
  if (range.placedFrom === undefined || range.placedTo === undefined) {
    throw new Error("A range of two days has both bounds.");
  }
  const from = new Date(range.placedFrom).toISOString();
  const to = new Date(range.placedTo).toISOString();
  // Measured in instants, as the API does: a period across a clock change is an hour longer or shorter, so 366 calendar
  // days across a switch back from summer time are refused (accepted in the PR 5 review; the message says "UTC").
  if (Date.parse(to) - Date.parse(from) > MAX_REPORT_DAYS * MS_PER_DAY) {
    return { ok: false, field: "to", reason: "too_long" };
  }
  return { ok: true, from, to };
}
