import { describe, expect, it } from "vitest";
import { reportNumbers } from "./report-format";

describe("sales report numbers", () => {
  it("keeps every digit of counts and minor units beyond safe integers", () => {
    const { count, money } = reportNumbers("en", "USD", 2);
    expect(count("9007199254740993")).toBe("9,007,199,254,740,993");
    expect(money("900719925474099312345")).toBe("$9,007,199,254,740,993,123.45");
    expect(money("900719925474099301")).toBe("$9,007,199,254,740,993.01");
  });

  it("uses the supplied exponent, including zero, and keeps leading and trailing zeros", () => {
    expect(reportNumbers("en", "JPY", 0).money("12345")).toBe("¥12,345");
    const { money } = reportNumbers("en", "USD", 3);
    expect(money("5")).toBe("$0.005");
    expect(money("1200")).toBe("$1.200");
    expect(money("0")).toBe("$0.000");
    expect(money("-1")).toBe("-$0.001");
  });

  it("uses the Ukrainian grouping, decimal mark and currency placement", () => {
    const { money } = reportNumbers("uk", "UAH", 2);
    expect(money("900719925474099301")).toMatch(/^9\s007\s199\s254\s740\s993,01\s(?:₴|грн)$/);
  });
});
