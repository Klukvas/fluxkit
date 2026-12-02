import { describe, expect, it } from "vitest";
import { MAX_AMOUNT } from "../pricing/limits.js";
import type { Money } from "../pricing/money.js";
import {
  confirmCodEcho,
  isCashOnDeliveryCapability,
  MAX_CASH_ON_DELIVERY_CURRENCIES,
  offersCashOnDelivery,
} from "./cash-on-delivery.js";

describe("the cash-on-delivery capability (ADR 0063 §8)", () => {
  it("accepts an absent capability (a carrier without COD) and a list of supported currencies", () => {
    expect(isCashOnDeliveryCapability(undefined)).toBe(true);
    expect(isCashOnDeliveryCapability({ currencies: ["UAH"] })).toBe(true);
    expect(isCashOnDeliveryCapability({ currencies: ["UAH", "EUR"] })).toBe(true);
  });

  it("accepts a carrier that declares a bank profile requirement", () => {
    expect(isCashOnDeliveryCapability({ currencies: ["UAH"], requiresBankProfile: true })).toBe(
      true,
    );
  });

  it.each([
    ["a false profile requirement", { currencies: ["UAH"], requiresBankProfile: false }],
    ["a null profile requirement", { currencies: ["UAH"], requiresBankProfile: null }],
    ["a text profile requirement", { currencies: ["UAH"], requiresBankProfile: "true" }],
    ["null", null],
    ["a boolean", true],
    ["no currencies", {}],
    ["an empty list", { currencies: [] }],
    ["a lower-case code", { currencies: ["uah"] }],
    ["an unsupported code", { currencies: ["XYZ"] }],
    ["a duplicate", { currencies: ["UAH", "UAH"] }],
    ["a number", { currencies: [980] }],
    [
      "too many",
      { currencies: Array.from({ length: MAX_CASH_ON_DELIVERY_CURRENCIES + 1 }, () => "UAH") },
    ],
  ])("refuses %s", (_name, value) => {
    expect(isCashOnDeliveryCapability(value)).toBe(false);
  });

  it("offers COD only for a declared currency", () => {
    expect(offersCashOnDelivery({ cashOnDelivery: { currencies: ["UAH"] } }, "UAH")).toBe(true);
    expect(offersCashOnDelivery({ cashOnDelivery: { currencies: ["UAH"] } }, "EUR")).toBe(false);
    expect(offersCashOnDelivery({}, "UAH")).toBe(false);
    expect(offersCashOnDelivery({ cashOnDelivery: undefined }, "UAH")).toBe(false);
  });
});

describe("confirmCodEcho: what the carrier said it collects", () => {
  const requested: Money = { amount: 125_000, currency: "UAH" };

  it("an identical echo is confirmed", () => {
    expect(confirmCodEcho(requested, { amount: 125_000, currency: "UAH" })).toEqual({
      confirmed: { amount: 125_000, currency: "UAH" },
      matches: true,
    });
  });

  it.each([
    ["absent", undefined],
    ["null", null],
  ])("an %s echo confirms nothing", (_name, echo) => {
    expect(confirmCodEcho(requested, echo)).toEqual({ confirmed: null, matches: false });
  });

  it("a well-formed but different echo is kept as the carrier's word and does not match", () => {
    expect(confirmCodEcho(requested, { amount: 120_000, currency: "UAH" })).toEqual({
      confirmed: { amount: 120_000, currency: "UAH" },
      matches: false,
    });
    expect(confirmCodEcho(requested, { amount: 125_000, currency: "EUR" })).toEqual({
      confirmed: { amount: 125_000, currency: "EUR" },
      matches: false,
    });
  });

  it.each([
    ["zero", { amount: 0, currency: "UAH" }],
    ["negative", { amount: -1, currency: "UAH" }],
    ["fractional", { amount: 1.5, currency: "UAH" }],
    ["too large", { amount: MAX_AMOUNT + 1, currency: "UAH" }],
    ["a text amount", { amount: "125000", currency: "UAH" }],
    ["an unsupported currency", { amount: 125_000, currency: "XYZ" }],
    ["not an object", "125000 UAH"],
  ])("an echo that breaks the port (%s) confirms nothing", (_name, echo) => {
    expect(confirmCodEcho(requested, echo)).toEqual({ confirmed: null, matches: false });
  });
});
