import { describe, expect, it } from "vitest";
import {
  MAX_REPORT_DAYS,
  couponInputFromIso,
  readCouponDate,
  reportPeriod,
  utcPreview,
} from "./coupon-time";

/**
 * A coupon's start and end are UTC instants (`[startsAt, endsAt)`, discounts plan 3); the admin types the wall clock of the
 * browser's zone and sees the UTC instant that will be sent. Zones are parameters, so offsets and DST are covered here.
 */
const KYIV = "Europe/Kyiv";
const NEW_YORK = "America/New_York";

describe("a typed start or end", () => {
  it("is sent as the UTC instant of the wall clock in the browser's zone, with an explicit UTC preview", () => {
    expect(readCouponDate("2026-12-01T10:00", KYIV)).toEqual({
      kind: "instant",
      iso: "2026-12-01T08:00:00.000Z",
      preview: "2026-12-01 08:00 UTC",
      note: null,
    });
    // Summer time in Kyiv is UTC+3.
    expect(readCouponDate("2026-07-01T00:30", KYIV)).toMatchObject({
      iso: "2026-06-30T21:30:00.000Z",
      preview: "2026-06-30 21:30 UTC",
    });
    expect(readCouponDate("2026-12-01T10:00", "UTC")).toMatchObject({
      iso: "2026-12-01T10:00:00.000Z",
    });
    expect(readCouponDate("2026-12-01T10:00", NEW_YORK)).toMatchObject({
      iso: "2026-12-01T15:00:00.000Z",
      preview: "2026-12-01 15:00 UTC",
    });
  });

  it("is no bound when empty, and invalid when it is not a date and time", () => {
    expect(readCouponDate("", KYIV)).toEqual({ kind: "none" });
    expect(readCouponDate("2026-02-30T10:00", KYIV)).toEqual({ kind: "invalid" });
    expect(readCouponDate("tomorrow", KYIV)).toEqual({ kind: "invalid" });
  });

  it("names a wall clock the zone skips or repeats (daylight-saving changes)", () => {
    // Kyiv: 2026-03-29 03:00 -> 04:00 (skipped), 2026-10-25 04:00 -> 03:00 (repeated).
    expect(readCouponDate("2026-03-29T03:30", KYIV)).toMatchObject({ note: "gap" });
    expect(readCouponDate("2026-10-25T03:30", KYIV)).toMatchObject({
      note: "ambiguous",
      // The earlier of the two readings (still summer time, UTC+3).
      iso: "2026-10-25T00:30:00.000Z",
    });
  });

  it("shows a stored instant as the field's wall clock and round-trips it", () => {
    expect(couponInputFromIso("2026-12-01T08:00:00.000Z", KYIV)).toBe("2026-12-01T10:00");
    expect(couponInputFromIso(null, KYIV)).toBe("");
    const typed = "2027-01-15T23:45";
    const read = readCouponDate(typed, NEW_YORK);
    if (read.kind !== "instant") throw new Error("expected an instant");
    expect(couponInputFromIso(read.iso, NEW_YORK)).toBe(typed);
  });

  it("previews an API instant in UTC from its own digits", () => {
    expect(utcPreview("2026-12-01T08:00:00.000Z")).toBe("2026-12-01 08:00 UTC");
    expect(utcPreview("2026-12-01T08:00:59.999Z")).toBe("2026-12-01 08:00 UTC");
    expect(() => utcPreview("not a date")).toThrow(RangeError);
  });
});

describe("the report's period", () => {
  it("is the calendar days from and to (both included) in the browser's zone, sent as UTC instants", () => {
    expect(reportPeriod("2026-11-01", "2026-11-30", KYIV)).toEqual({
      ok: true,
      from: "2026-10-31T22:00:00.000Z",
      to: "2026-11-30T22:00:00.000Z",
    });
    expect(reportPeriod("2026-11-01", "2026-11-01", "UTC")).toEqual({
      ok: true,
      from: "2026-11-01T00:00:00.000Z",
      to: "2026-11-02T00:00:00.000Z",
    });
  });

  it("refuses what the API would: missing or invalid days, an end before the start, more than 366 days", () => {
    expect(reportPeriod("", "2026-11-30", KYIV)).toEqual({
      ok: false,
      field: "from",
      reason: "required",
    });
    expect(reportPeriod("2026-11-01", "", KYIV)).toEqual({
      ok: false,
      field: "to",
      reason: "required",
    });
    expect(reportPeriod("2026-13-01", "2026-11-30", KYIV)).toMatchObject({
      ok: false,
      field: "from",
      reason: "invalid_day",
    });
    expect(reportPeriod("2026-11-30", "2026-11-01", KYIV)).toMatchObject({
      ok: false,
      field: "to",
      reason: "end_before_start",
    });
    expect(MAX_REPORT_DAYS).toBe(366);
    expect(reportPeriod("2026-01-01", "2027-01-01", "UTC")).toMatchObject({ ok: true });
    expect(reportPeriod("2026-01-01", "2027-01-02", "UTC")).toEqual({
      ok: false,
      field: "to",
      reason: "too_long",
    });
  });

  it("counts 366 days of 24 hours in UTC, as the API does: across a switch back from summer time one day less fits", () => {
    // Accepted behaviour (PR 5 review): 2029-03-26 to 2030-03-26 in Kyiv is 366 calendar days with the October switch
    // back and no spring switch (2030's is on 31 March), so 366 days and 1 hour; the message says the days are UTC.
    expect(reportPeriod("2029-03-26", "2030-03-26", KYIV)).toEqual({
      ok: false,
      field: "to",
      reason: "too_long",
    });
    expect(reportPeriod("2029-03-27", "2030-03-26", KYIV)).toMatchObject({ ok: true });
    // A leap year of the zone has both switches: 366 calendar days are exactly 366 * 24 hours.
    expect(reportPeriod("2028-01-01", "2028-12-31", KYIV)).toMatchObject({ ok: true });
  });
});
