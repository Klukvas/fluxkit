/*
 * Expiry and access times (plan 2026-10-17, Reservation TTL and order expiry; Guest access). Pure date arithmetic in
 * UTC milliseconds: `now` is always a parameter, nothing here reads the clock. The lengths come from configuration
 * (`ORDER_PAYMENT_TTL_MINUTES`, `ORDER_COD_DISPATCH_TTL_HOURS`, `ORDER_GUEST_ACCESS_DAYS`), so a value outside its range is a
 * misconfiguration and throws a RangeError, as does an invalid Date.
 */

/** Minutes an order waits for payment. The default is 30. */
export const ORDER_PAYMENT_TTL_MINUTES = Object.freeze({ min: 5, max: 1440, default: 30 });

/**
 * Hours a cash-on-delivery order waits for dispatch (ADR 0063 §5, quiz answer 7). The default is 72. It is a dispatch
 * deadline, not a payment deadline: the online payment time, invoice margin and expiry deferral never apply to it.
 */
export const ORDER_COD_DISPATCH_TTL_HOURS = Object.freeze({ min: 1, max: 720, default: 72 });

/**
 * A reservation outlives its order by this long, so the order job always expires the order and releases its
 * reservations before the generic reservation sweep could touch them; the sweep only cleans orphans.
 */
export const RESERVATION_GRACE_MINUTES = 10;

/**
 * How long a paid order holds the reservations of its backordered lines while the stock is on the way (owner quiz
 * 2026-10-17, ADR 0017): `markPaid` commits what is on hand and extends the rest by this much; fulfilment commits them.
 */
export const BACKORDER_HOLD_DAYS = 365;

/** Days a guest may open an order with its access token. The default is 90. */
export const GUEST_ACCESS_DAYS = Object.freeze({ min: 1, max: 3650, default: 90 });

const MILLISECONDS_PER_MINUTE = 60_000;
const MILLISECONDS_PER_HOUR = 60 * MILLISECONDS_PER_MINUTE;
const MILLISECONDS_PER_DAY = 24 * MILLISECONDS_PER_HOUR;

function assertDate(value: unknown, name: string): asserts value is Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new RangeError(`${name} must be a valid Date`);
  }
}

function assertInRange(value: unknown, name: string, range: { min: number; max: number }): void {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < range.min ||
    value > range.max
  ) {
    throw new RangeError(
      `${name} must be an integer from ${String(range.min)} to ${String(range.max)}`,
    );
  }
}

function shifted(from: Date, milliseconds: number): Date {
  const result = new Date(from.getTime() + milliseconds);
  if (!Number.isFinite(result.getTime())) {
    throw new RangeError("The date is outside the range JavaScript can represent");
  }
  return result;
}

/** The moment an order placed at `placedAt` expires (`expires_at <= now` means expired). */
export function orderExpiresAt(placedAt: Date, ttlMinutes: number): Date {
  assertDate(placedAt, "placedAt");
  assertInRange(ttlMinutes, "ttlMinutes", ORDER_PAYMENT_TTL_MINUTES);
  return shifted(placedAt, ttlMinutes * MILLISECONDS_PER_MINUTE);
}

/**
 * The `expires_at` of a cash-on-delivery order placed at `placedAt`: the moment it expires unless it was dispatched or a
 * waybill holds it (ADR 0063 §5). Its reservations take `reservationExpiresAt` of this, as for any order.
 */
export function codDispatchDeadline(placedAt: Date, hours: number): Date {
  assertDate(placedAt, "placedAt");
  assertInRange(hours, "hours", ORDER_COD_DISPATCH_TTL_HOURS);
  return shifted(placedAt, hours * MILLISECONDS_PER_HOUR);
}

/** The expiry of the reservations of an order that expires at `orderExpiry`: always later than the order. */
export function reservationExpiresAt(orderExpiry: Date): Date {
  assertDate(orderExpiry, "orderExpiry");
  return shifted(orderExpiry, RESERVATION_GRACE_MINUTES * MILLISECONDS_PER_MINUTE);
}

/** The new expiry of the still-active reservations of an order paid at `now` (see `BACKORDER_HOLD_DAYS`). */
export function backorderHoldUntil(now: Date): Date {
  assertDate(now, "now");
  return shifted(now, BACKORDER_HOLD_DAYS * MILLISECONDS_PER_DAY);
}

/** The value of `access_expires_at` of a guest order created at `createdAt`. */
export function guestAccessExpiresAt(createdAt: Date, days: number): Date {
  assertDate(createdAt, "createdAt");
  assertInRange(days, "days", GUEST_ACCESS_DAYS);
  return shifted(createdAt, days * MILLISECONDS_PER_DAY);
}

/**
 * True before the access expires; the expiry instant itself is already expired. A `now` slightly before `createdAt`
 * (clock skew between servers) is still valid.
 */
export function isGuestAccessValid(createdAt: Date, now: Date, days: number): boolean {
  return isGuestAccessCurrent(guestAccessExpiresAt(createdAt, days), now);
}

/**
 * The same rule for an expiry that was stored (`access_expires_at`, set by `guestAccessExpiresAt`, also after a token
 * rotation): true before `accessExpiresAt`, false at that instant and after it. The one place the boundary is decided.
 */
export function isGuestAccessCurrent(accessExpiresAt: Date, now: Date): boolean {
  assertDate(accessExpiresAt, "accessExpiresAt");
  assertDate(now, "now");
  return now.getTime() < accessExpiresAt.getTime();
}
