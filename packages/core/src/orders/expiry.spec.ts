import { describe, expect, it } from "vitest";
import { deepFreeze } from "../catalog/test-support.js";
import {
  BACKORDER_HOLD_DAYS,
  GUEST_ACCESS_DAYS,
  ORDER_COD_DISPATCH_TTL_HOURS,
  ORDER_PAYMENT_TTL_MINUTES,
  RESERVATION_GRACE_MINUTES,
  guestAccessExpiresAt,
  isGuestAccessCurrent,
  isGuestAccessValid,
  orderExpiresAt,
  backorderHoldUntil,
  codDispatchDeadline,
  reservationExpiresAt,
} from "./expiry.js";

const at = (iso: string): Date => new Date(iso);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("limits", () => {
  it("are the numbers of the plan", () => {
    expect(ORDER_PAYMENT_TTL_MINUTES).toEqual({ min: 5, max: 1440, default: 30 });
    expect(RESERVATION_GRACE_MINUTES).toBe(10);
    expect(GUEST_ACCESS_DAYS).toEqual({ min: 1, max: 3650, default: 90 });
    expect(Object.isFrozen(ORDER_PAYMENT_TTL_MINUTES)).toBe(true);
    expect(Object.isFrozen(GUEST_ACCESS_DAYS)).toBe(true);
  });
});

describe("orderExpiresAt", () => {
  it("adds the payment time to the placement time", () => {
    expect(orderExpiresAt(at("2026-10-17T12:00:00.000Z"), 30)).toEqual(
      at("2026-10-17T12:30:00.000Z"),
    );
    expect(orderExpiresAt(at("2026-10-17T23:50:00.500Z"), 30)).toEqual(
      at("2026-10-18T00:20:00.500Z"),
    );
  });

  it("is exact in milliseconds, also over a daylight saving change (UTC arithmetic)", () => {
    const placed = at("2026-03-29T00:30:00.000Z");
    expect(orderExpiresAt(placed, 1440).getTime() - placed.getTime()).toBe(DAY);
  });

  it("accepts 5 and 1440 minutes, refuses everything else (RangeError: it is configuration)", () => {
    const placed = at("2026-10-17T12:00:00.000Z");
    expect(orderExpiresAt(placed, 5).getTime() - placed.getTime()).toBe(5 * MINUTE);
    expect(orderExpiresAt(placed, 1440).getTime() - placed.getTime()).toBe(1440 * MINUTE);
    for (const ttl of [
      4,
      1441,
      0,
      -30,
      30.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "30",
      null,
      undefined,
    ]) {
      expect(() => orderExpiresAt(placed, ttl as number), String(ttl)).toThrow(RangeError);
    }
  });

  it("refuses a date that is not a valid Date", () => {
    for (const value of [
      new Date(Number.NaN),
      "2026-10-17",
      1_700_000_000_000,
      null,
      undefined,
      {},
    ]) {
      expect(() => orderExpiresAt(value as Date, 30)).toThrow(RangeError);
    }
  });

  it("refuses a result outside the range of dates instead of returning an invalid date", () => {
    expect(() => orderExpiresAt(new Date(8_640_000_000_000_000), 30)).toThrow(RangeError);
  });

  it("does not change its input and returns a new Date", () => {
    const placed = at("2026-10-17T12:00:00.000Z");
    const before = placed.getTime();
    const result = orderExpiresAt(placed, 30);
    expect(placed.getTime()).toBe(before);
    expect(result).not.toBe(placed);
  });
});

describe("reservationExpiresAt", () => {
  it("is the order expiry plus the grace period, so the order job always runs first", () => {
    const orderExpiry = at("2026-10-17T12:30:00.000Z");
    const reservation = reservationExpiresAt(orderExpiry);
    expect(reservation).toEqual(at("2026-10-17T12:40:00.000Z"));
    expect(reservation.getTime() - orderExpiry.getTime()).toBe(RESERVATION_GRACE_MINUTES * MINUTE);
    expect(reservation.getTime()).toBeGreaterThan(orderExpiry.getTime());
  });

  it("refuses an invalid date and an overflow, and does not change its input", () => {
    expect(() => reservationExpiresAt(new Date(Number.NaN))).toThrow(RangeError);
    expect(() => reservationExpiresAt("2026-10-17" as unknown as Date)).toThrow(RangeError);
    expect(() => reservationExpiresAt(new Date(8_640_000_000_000_000))).toThrow(RangeError);
    const orderExpiry = deepFreeze(at("2026-10-17T12:30:00.000Z"));
    reservationExpiresAt(orderExpiry);
    expect(orderExpiry.getTime()).toBe(at("2026-10-17T12:30:00.000Z").getTime());
  });
});

describe("guestAccessExpiresAt and isGuestAccessValid", () => {
  const created = at("2026-10-17T12:00:00.000Z");

  it("the access ends the given number of days after the order was created", () => {
    expect(guestAccessExpiresAt(created, 90)).toEqual(at("2027-01-15T12:00:00.000Z"));
    expect(guestAccessExpiresAt(created, 1).getTime() - created.getTime()).toBe(DAY);
    expect(guestAccessExpiresAt(created, 3650).getTime() - created.getTime()).toBe(3650 * DAY);
  });

  it("is valid until the expiry instant, which itself is already expired", () => {
    const expiry = guestAccessExpiresAt(created, 90);
    expect(isGuestAccessValid(created, created, 90)).toBe(true);
    expect(isGuestAccessValid(created, new Date(expiry.getTime() - 1), 90)).toBe(true);
    expect(isGuestAccessValid(created, expiry, 90)).toBe(false);
    expect(isGuestAccessValid(created, new Date(expiry.getTime() + 1), 90)).toBe(false);
    expect(isGuestAccessValid(created, at("2030-01-01T00:00:00.000Z"), 90)).toBe(false);
  });

  it("uses the configured number of days", () => {
    const now = new Date(created.getTime() + 2 * DAY);
    expect(isGuestAccessValid(created, now, 1)).toBe(false);
    expect(isGuestAccessValid(created, now, 3)).toBe(true);
  });

  it("is still valid when the clock is slightly behind the creation time (clock skew between servers)", () => {
    expect(isGuestAccessValid(created, new Date(created.getTime() - 5_000), 90)).toBe(true);
  });

  it("accepts 1 and 3650 days, refuses everything else and invalid dates (RangeError)", () => {
    for (const days of [0, 3651, -1, 1.5, Number.NaN, "90", null, undefined]) {
      expect(() => guestAccessExpiresAt(created, days as number), String(days)).toThrow(RangeError);
      expect(() => isGuestAccessValid(created, created, days as number), String(days)).toThrow(
        RangeError,
      );
    }
    expect(() => isGuestAccessValid(new Date(Number.NaN), created, 90)).toThrow(RangeError);
    expect(() => isGuestAccessValid(created, new Date(Number.NaN), 90)).toThrow(RangeError);
    expect(() => isGuestAccessValid(created, "now" as unknown as Date, 90)).toThrow(RangeError);
    expect(() => guestAccessExpiresAt(new Date(8_640_000_000_000_000), 90)).toThrow(RangeError);
  });

  it("does not change its inputs", () => {
    const first = new Date(created.getTime());
    const second = new Date(created.getTime() + DAY);
    isGuestAccessValid(first, second, 90);
    expect(first.getTime()).toBe(created.getTime());
    expect(second.getTime()).toBe(created.getTime() + DAY);
  });
});

describe("isGuestAccessCurrent", () => {
  const expiry = at("2027-01-15T12:00:00.000Z");

  it("is true before the stored expiry and false at it and after it", () => {
    expect(isGuestAccessCurrent(expiry, new Date(expiry.getTime() - 1))).toBe(true);
    expect(isGuestAccessCurrent(expiry, expiry)).toBe(false);
    expect(isGuestAccessCurrent(expiry, new Date(expiry.getTime() + 1))).toBe(false);
  });

  it("agrees with isGuestAccessValid for an expiry made by guestAccessExpiresAt", () => {
    const created = at("2026-10-17T12:00:00.000Z");
    const stored = guestAccessExpiresAt(created, 90);
    for (const offset of [-DAY, 0, 89 * DAY, 90 * DAY - 1, 90 * DAY, 91 * DAY]) {
      const now = new Date(created.getTime() + offset);
      expect(isGuestAccessCurrent(stored, now), String(offset)).toBe(
        isGuestAccessValid(created, now, 90),
      );
    }
  });

  it("refuses invalid dates (RangeError)", () => {
    expect(() => isGuestAccessCurrent(new Date(Number.NaN), expiry)).toThrow(RangeError);
    expect(() => isGuestAccessCurrent(expiry, "2027-01-01" as unknown as Date)).toThrow(RangeError);
    expect(() => isGuestAccessCurrent(null as unknown as Date, expiry)).toThrow(RangeError);
  });
});

describe("backorderHoldUntil", () => {
  it("holds the backordered lines of a paid order for 365 days from now (owner quiz 2026-10-17)", () => {
    expect(BACKORDER_HOLD_DAYS).toBe(365);
    const now = at("2026-10-17T12:00:00.500Z");
    expect(backorderHoldUntil(now)).toEqual(at("2027-10-17T12:00:00.500Z"));
    expect(backorderHoldUntil(now).getTime() - now.getTime()).toBe(365 * DAY);
  });

  it("refuses an invalid date and an overflow, and does not change its input", () => {
    expect(() => backorderHoldUntil(new Date(Number.NaN))).toThrow(RangeError);
    expect(() => backorderHoldUntil("2026-10-17" as unknown as Date)).toThrow(RangeError);
    expect(() => backorderHoldUntil(new Date(8_640_000_000_000_000))).toThrow(RangeError);
    const now = deepFreeze(at("2026-10-17T12:00:00.000Z"));
    backorderHoldUntil(now);
    expect(now.getTime()).toBe(at("2026-10-17T12:00:00.000Z").getTime());
  });
});

describe("codDispatchDeadline (ADR 0063 §5)", () => {
  const placed = at("2026-11-30T12:00:00.000Z");

  it("has the range and default of the ADR (quiz answer 7)", () => {
    expect(ORDER_COD_DISPATCH_TTL_HOURS).toEqual({ min: 1, max: 720, default: 72 });
    expect(Object.isFrozen(ORDER_COD_DISPATCH_TTL_HOURS)).toBe(true);
  });

  it("adds the dispatch time in whole hours to the placement time", () => {
    expect(codDispatchDeadline(placed, 72)).toEqual(at("2026-12-03T12:00:00.000Z"));
  });

  it("accepts 1 and 720 hours, refuses 0, 721 and everything else (RangeError: it is configuration)", () => {
    expect(codDispatchDeadline(placed, 1).getTime() - placed.getTime()).toBe(HOUR);
    expect(codDispatchDeadline(placed, 720).getTime() - placed.getTime()).toBe(720 * HOUR);
    for (const hours of [0, 721, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "72", null]) {
      expect(() => codDispatchDeadline(placed, hours as number), String(hours)).toThrow(RangeError);
    }
  });

  it("refuses an invalid date and an overflow, and does not change its input", () => {
    expect(() => codDispatchDeadline(new Date(Number.NaN), 72)).toThrow(RangeError);
    expect(() => codDispatchDeadline("2026-11-30" as unknown as Date, 72)).toThrow(RangeError);
    expect(() => codDispatchDeadline(new Date(8_640_000_000_000_000), 1)).toThrow(RangeError);
    const before = placed.getTime();
    const result = codDispatchDeadline(placed, 72);
    expect(placed.getTime()).toBe(before);
    expect(result).not.toBe(placed);
  });

  it("is a deadline the reservations outlive by the usual grace", () => {
    const deadline = codDispatchDeadline(placed, 72);
    expect(reservationExpiresAt(deadline).getTime() - deadline.getTime()).toBe(
      RESERVATION_GRACE_MINUTES * MINUTE,
    );
  });
});
