import { describe, expect, it } from "vitest";
import { averageOrderAmount } from "./sales-report.reader.js";
import { salesQuerySchema } from "./sales-report.schemas.js";

const query = { from: "2024-01-01", to: "2025-01-01", currency: "UAH", timeZone: "UTC" };
describe("sales report calendar", () => {
  it("accepts 366 dates across leap day and defaults to daily", () => {
    expect(salesQuerySchema.parse(query)).toEqual({ ...query, interval: "day" });
    expect(
      salesQuerySchema.parse({ ...query, from: "2024-02-29", interval: "month" }).interval,
    ).toBe("month");
  });
  it.each([
    "UTC",
    "Europe/Kyiv",
    "Europe/Kiev",
    "America/New_York",
    "America/Argentina/Buenos_Aires",
    "Etc/GMT+3",
  ])("accepts %s", (timeZone) => {
    expect(salesQuerySchema.parse({ ...query, timeZone }).timeZone).toBe(timeZone);
  });
  it.each(["CET", "EST", "EST5EDT", "GMT", "Zulu", "utc"])("rejects bare name %s", (timeZone) => {
    expect(salesQuerySchema.safeParse({ ...query, timeZone }).success).toBe(false);
  });
  it.each(Object.keys(query))("requires %s", (name) => {
    expect(salesQuerySchema.safeParse({ ...query, [name]: undefined }).success).toBe(false);
  });
  it.each([
    { extra: "1" },
    { currency: ["UAH", "UAH"] },
    { timeZone: "Mars/Base" },
    { timeZone: "" },
    { timeZone: "+02:00" },
    { timeZone: "Europe/Kyiv " },
    { timeZone: "x".repeat(65) },
    { interval: "week" },
    { currency: "ZZZ" },
    { currency: "uah" },
    { from: "2023-02-29" },
    { from: "2024-2-01" },
    { to: "2024-04-31" },
    { to: "2024-01-01" },
    { to: "2023-12-31" },
    { to: "2025-01-02" },
    { from: "1999-12-31", to: "2000-01-01" },
    { from: "2200-01-01", to: "2200-01-02" },
  ])("rejects %j", (patch) => {
    expect(salesQuerySchema.safeParse({ ...query, ...patch }).success).toBe(false);
  });
});
describe("overall average in minor units", () => {
  it.each([
    ["0", "0", null],
    ["0", "1", "0"],
    ["9", "4", "2"],
    ["10", "4", "3"],
    ["11", "4", "3"],
    ["9007199254740993", "2", "4503599627370497"],
  ] as const)("rounds %s / %s", (gross, paid, expected) => {
    expect(averageOrderAmount(gross, paid)).toBe(expected);
  });
});
