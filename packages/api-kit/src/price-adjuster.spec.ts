import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { PriceAdjuster } from "./index.js";
import {
  PRICE_ADJUSTER_METADATA,
  PRICE_ADJUSTER_STEPS,
  priceAdjusterMetadata,
} from "./internal.js";

const VALID = { id: "coupons_code", source: "coupons", step: "discount", order: 10 } as const;

describe("price adjuster metadata (discounts plan 4.1)", () => {
  it("keeps the metadata key and the one step the API's registry reads", () => {
    expect(PRICE_ADJUSTER_METADATA).toBe("fluxkit:price-adjuster");
    expect(PRICE_ADJUSTER_STEPS).toEqual(["discount"]);
  });

  it("writes frozen, validated metadata on the class", () => {
    @PriceAdjuster(VALID)
    class CodeAdjuster {}
    const stored: unknown = Reflect.getMetadata(PRICE_ADJUSTER_METADATA, CodeAdjuster);
    expect(stored).toEqual(VALID);
    expect(Object.isFrozen(stored)).toBe(true);
  });

  it("refuses malformed metadata when the class is defined", () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ ...VALID, id: "Coupons" }, /id must match/],
      [{ ...VALID, id: "" }, /id must match/],
      [{ ...VALID, source: "gift-cards" }, /source must match/],
      [{ ...VALID, source: 7 }, /source must match/],
      [{ ...VALID, step: "tax" }, /step must be one of discount/],
      [{ ...VALID, order: 1.5 }, /order must be a safe integer/],
      [{ ...VALID, order: Number.MAX_SAFE_INTEGER + 1 }, /order must be a safe integer/],
    ];
    for (const [metadata, message] of cases) {
      expect(() => PriceAdjuster(metadata as never), JSON.stringify(metadata)).toThrow(message);
    }
    expect(() => priceAdjusterMetadata(null)).toThrow(/must be an object/);
  });
});
