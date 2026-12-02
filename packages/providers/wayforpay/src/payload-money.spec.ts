import { describe, expect, it } from "vitest";
import { majorAmountOf, minorAmountOf } from "./payload-money.js";

describe("exact integer money (synthetic values)", () => {
  it.each([
    [0, "0.00"],
    [1, "0.01"],
    [99, "0.99"],
    [100, "1.00"],
    [Number.MAX_SAFE_INTEGER, "90071992547409.91"],
  ] as const)("round-trips %s", (minor, major) => {
    expect(majorAmountOf(minor)).toBe(major);
    expect(minorAmountOf(major)).toBe(minor);
  });
  it.each(["-1", "1e2", "1E2", "1.001", ".1", "1.", " 1", "01", "90071992547409.92"])(
    "refuses %s",
    (value) => {
      expect(minorAmountOf(value)).toBeUndefined();
    },
  );
  it.each([-1, 1.1, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])(
    "refuses invalid outbound %s",
    (value) => {
      expect(() => majorAmountOf(value)).toThrow(RangeError);
    },
  );
});
