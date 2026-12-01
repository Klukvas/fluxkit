import {
  GUEST_ACCESS_DAYS,
  GUEST_ACCESS_TOKEN_SECRET_MIN_LENGTH,
  MAX_AMOUNT,
  ORDER_COD_DISPATCH_TTL_HOURS,
  ORDER_PAYMENT_TTL_MINUTES,
} from "@fluxkit/core";
import {
  COD_MAX_AMOUNT_LIMIT,
  loadEnv,
  ORDER_COD_DISPATCH_TTL_HOURS_RANGE,
  ORDER_TOKEN_SECRET_MIN_LENGTH,
} from "@fluxkit/config";
import { describe, expect, it } from "vitest";
import { DEFAULT_ORDERS_CONFIG } from "./orders-config.js";

describe("orders config", () => {
  it("the defaults of the config package equal the core defaults (the package repeats them on purpose)", () => {
    expect(DEFAULT_ORDERS_CONFIG).toEqual({
      paymentTtlMinutes: ORDER_PAYMENT_TTL_MINUTES.default,
      codDispatchTtlHours: ORDER_COD_DISPATCH_TTL_HOURS.default,
      guestAccessDays: GUEST_ACCESS_DAYS.default,
      // Not a core rule: the owner's default (ADR 0024).
      maxOpenOrders: 3,
    });
  });

  it("the shortest ORDER_TOKEN_SECRET of the config package is the shortest secret core accepts", () => {
    expect(ORDER_TOKEN_SECRET_MIN_LENGTH).toBe(GUEST_ACCESS_TOKEN_SECRET_MIN_LENGTH);
    const base = { DATABASE_URL: "postgres://x" };
    const shortest = "s".repeat(GUEST_ACCESS_TOKEN_SECRET_MIN_LENGTH);
    expect(loadEnv({ ...base, ORDER_TOKEN_SECRET: shortest }).orderTokenSecret).toBe(shortest);
    expect(() => loadEnv({ ...base, ORDER_TOKEN_SECRET: shortest.slice(1) })).toThrow(
      /ORDER_TOKEN_SECRET/,
    );
  });

  it("the bounds of the environment variables are the bounds core enforces", () => {
    const base = { DATABASE_URL: "postgres://x" };
    expect(
      loadEnv({ ...base, ORDER_PAYMENT_TTL_MINUTES: String(ORDER_PAYMENT_TTL_MINUTES.min) })
        .orderPaymentTtlMinutes,
    ).toBe(ORDER_PAYMENT_TTL_MINUTES.min);
    expect(
      loadEnv({ ...base, ORDER_PAYMENT_TTL_MINUTES: String(ORDER_PAYMENT_TTL_MINUTES.max) })
        .orderPaymentTtlMinutes,
    ).toBe(ORDER_PAYMENT_TTL_MINUTES.max);
    expect(() =>
      loadEnv({ ...base, ORDER_PAYMENT_TTL_MINUTES: String(ORDER_PAYMENT_TTL_MINUTES.min - 1) }),
    ).toThrow(/ORDER_PAYMENT_TTL_MINUTES/);
    expect(() =>
      loadEnv({ ...base, ORDER_PAYMENT_TTL_MINUTES: String(ORDER_PAYMENT_TTL_MINUTES.max + 1) }),
    ).toThrow(/ORDER_PAYMENT_TTL_MINUTES/);
    expect(
      loadEnv({ ...base, ORDER_GUEST_ACCESS_DAYS: String(GUEST_ACCESS_DAYS.min) })
        .orderGuestAccessDays,
    ).toBe(GUEST_ACCESS_DAYS.min);
    expect(
      loadEnv({ ...base, ORDER_GUEST_ACCESS_DAYS: String(GUEST_ACCESS_DAYS.max) })
        .orderGuestAccessDays,
    ).toBe(GUEST_ACCESS_DAYS.max);
    expect(() =>
      loadEnv({ ...base, ORDER_GUEST_ACCESS_DAYS: String(GUEST_ACCESS_DAYS.max + 1) }),
    ).toThrow(/ORDER_GUEST_ACCESS_DAYS/);
  });

  it("the cash-on-delivery bounds of the config package are the bounds core enforces (ADR 0063 §5, §7)", () => {
    expect(ORDER_COD_DISPATCH_TTL_HOURS_RANGE).toEqual({
      min: ORDER_COD_DISPATCH_TTL_HOURS.min,
      max: ORDER_COD_DISPATCH_TTL_HOURS.max,
    });
    expect(COD_MAX_AMOUNT_LIMIT).toBe(MAX_AMOUNT);
    expect(loadEnv({ DATABASE_URL: "postgres://x" }).orderCodDispatchTtlHours).toBe(
      ORDER_COD_DISPATCH_TTL_HOURS.default,
    );
  });
});
