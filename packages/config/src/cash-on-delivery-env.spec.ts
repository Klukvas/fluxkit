import { describe, expect, it } from "vitest";
import {
  COD_MAX_AMOUNT_LIMIT,
  DEFAULT_ORDER_COD_DISPATCH_TTL_HOURS,
  loadEnv,
  ORDER_COD_DISPATCH_TTL_HOURS_RANGE,
} from "./index.js";

const base = { DATABASE_URL: "postgres://x" };

function messageOf(source: Record<string, string | undefined>): string {
  try {
    loadEnv(source);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("loadEnv did not throw");
}

describe("PAYMENT_COD_ENABLED (ADR 0063 §1)", () => {
  it("is off by default, with no cap", () => {
    expect(loadEnv(base).cashOnDelivery).toEqual({ enabled: false, maxAmount: null });
  });

  it("accepts exactly true or false", () => {
    expect(
      loadEnv({ ...base, PAYMENT_COD_ENABLED: "true", PAYMENT_COD_MAX_AMOUNT: "500000" })
        .cashOnDelivery,
    ).toEqual({ enabled: true, maxAmount: 500_000 });
    expect(loadEnv({ ...base, PAYMENT_COD_ENABLED: "false" }).cashOnDelivery.enabled).toBe(false);
  });

  it.each(["TRUE", "1", "yes", "", " true"])("refuses %j", (value) => {
    expect(messageOf({ ...base, PAYMENT_COD_ENABLED: value, PAYMENT_COD_MAX_AMOUNT: "1" })).toMatch(
      /PAYMENT_COD_ENABLED/,
    );
  });

  it("is independent of the online payment providers", () => {
    const env = loadEnv({
      ...base,
      PAYMENT_PROVIDERS_ENABLED: "",
      PAYMENT_COD_ENABLED: "true",
      PAYMENT_COD_MAX_AMOUNT: "1000",
    });
    expect(env.enabledPaymentProviders).toEqual([]);
    expect(env.cashOnDelivery).toEqual({ enabled: true, maxAmount: 1000 });
  });
});

describe("PAYMENT_COD_MAX_AMOUNT (ADR 0063 §7)", () => {
  it("is required when COD is enabled, and has no default", () => {
    expect(messageOf({ ...base, PAYMENT_COD_ENABLED: "true" })).toMatch(
      /PAYMENT_COD_MAX_AMOUNT: is required when PAYMENT_COD_ENABLED is true/,
    );
    expect(messageOf({ ...base, PAYMENT_COD_ENABLED: "true", PAYMENT_COD_MAX_AMOUNT: "" })).toMatch(
      /PAYMENT_COD_MAX_AMOUNT: is required/,
    );
  });

  it("blank means unset while COD is off", () => {
    expect(loadEnv({ ...base, PAYMENT_COD_MAX_AMOUNT: "" }).cashOnDelivery).toEqual({
      enabled: false,
      maxAmount: null,
    });
  });

  it("accepts whole minor units from 1 to the core money limit", () => {
    const cap = (value: string) =>
      loadEnv({ ...base, PAYMENT_COD_ENABLED: "true", PAYMENT_COD_MAX_AMOUNT: value })
        .cashOnDelivery.maxAmount;
    expect(cap("1")).toBe(1);
    expect(cap(String(COD_MAX_AMOUNT_LIMIT))).toBe(COD_MAX_AMOUNT_LIMIT);
    expect(COD_MAX_AMOUNT_LIMIT).toBe(1_000_000_000_000);
  });

  it.each(["0", "-1", "1.5", "1e3", "01", " 5", "abc", String(COD_MAX_AMOUNT_LIMIT + 1)])(
    "refuses %j, also while COD is off (a typo fails loudly)",
    (value) => {
      const message = messageOf({ ...base, PAYMENT_COD_MAX_AMOUNT: value });
      expect(message).toMatch(/PAYMENT_COD_MAX_AMOUNT/);
    },
  );
});

describe("ORDER_COD_DISPATCH_TTL_HOURS (ADR 0063 §5)", () => {
  it("defaults to 72 hours", () => {
    expect(DEFAULT_ORDER_COD_DISPATCH_TTL_HOURS).toBe(72);
    expect(loadEnv(base).orderCodDispatchTtlHours).toBe(72);
  });

  it("accepts whole hours from 1 to 720", () => {
    expect(ORDER_COD_DISPATCH_TTL_HOURS_RANGE).toEqual({ min: 1, max: 720 });
    expect(loadEnv({ ...base, ORDER_COD_DISPATCH_TTL_HOURS: "1" }).orderCodDispatchTtlHours).toBe(
      1,
    );
    expect(loadEnv({ ...base, ORDER_COD_DISPATCH_TTL_HOURS: "720" }).orderCodDispatchTtlHours).toBe(
      720,
    );
  });

  it.each(["0", "721", "1.5", "-1", "", "72h"])("refuses %j", (value) => {
    expect(messageOf({ ...base, ORDER_COD_DISPATCH_TTL_HOURS: value })).toMatch(
      /ORDER_COD_DISPATCH_TTL_HOURS/,
    );
  });

  it("is read whether or not COD is enabled (existing COD orders keep draining)", () => {
    expect(
      loadEnv({ ...base, PAYMENT_COD_ENABLED: "false", ORDER_COD_DISPATCH_TTL_HOURS: "24" })
        .orderCodDispatchTtlHours,
    ).toBe(24);
  });
});
