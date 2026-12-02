import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Nova Post README", () => {
  it("documents Recipient as the fixed fixture commission payer and defers configuration", () => {
    const source = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    expect(source).toContain("The stub fixture fixes `commissionPayer` to `Recipient`.");
    expect(source).toContain(
      "The payer is not configurable and changing that needs the owner's approval.",
    );
  });
});
