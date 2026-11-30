import { describe, expect, it } from "vitest";
import { DOMAIN_EVENT_TYPE_PATTERN } from "../orders/events.js";
import { buildDiscountEventPayload, DISCOUNT_EVENT_TYPES } from "./events.js";

const ORDER = "8f14e45f-ceea-467a-9575-1f2b2c3d4e5f";
const SNAPSHOT = "0b9c2d4e-1a2b-4c3d-8e9f-a0b1c2d3e4f5";
const DEFINITION = "c4ca4238-a0b9-4382-8dcc-509a6f75849b";

describe("discount events (discounts plan 9)", () => {
  it("names the two transactional discount events in the outbox name shape", () => {
    expect(DISCOUNT_EVENT_TYPES).toEqual(["discount.redeemed", "discount.released"]);
    for (const type of DISCOUNT_EVENT_TYPES) {
      expect(type).toMatch(DOMAIN_EVENT_TYPE_PATTERN);
    }
  });

  it("builds the payload from the three ids and the feature source only, field by field", () => {
    const payload = buildDiscountEventPayload({
      orderId: ORDER,
      discountSnapshotId: SNAPSHOT,
      discountId: DEFINITION,
      source: "coupons",
      // Anything else a caller passes never reaches the outbox (a code, an amount, an email).
      ...({ code: "SPRING10", amount: 100, email: "a@example.test" } as object),
    });
    expect(payload).toEqual({
      orderId: ORDER,
      discountSnapshotId: SNAPSHOT,
      discountId: DEFINITION,
      source: "coupons",
    });
    expect(Object.isFrozen(payload)).toBe(true);
  });

  it("refuses a missing or malformed id (a bug, RangeError)", () => {
    const valid = {
      orderId: ORDER,
      discountSnapshotId: SNAPSHOT,
      discountId: DEFINITION,
      source: "coupons",
    };
    for (const key of ["orderId", "discountSnapshotId", "discountId"] as const) {
      expect(() => buildDiscountEventPayload({ ...valid, [key]: "SPRING10" })).toThrow(RangeError);
      expect(() =>
        buildDiscountEventPayload({ ...valid, [key]: undefined as unknown as string }),
      ).toThrow(RangeError);
    }
  });

  it("refuses a missing or malformed source (the feature's code, ^[a-z][a-z0-9_]{0,63}$)", () => {
    const valid = { orderId: ORDER, discountSnapshotId: SNAPSHOT, discountId: DEFINITION };
    for (const source of [undefined, "", "Coupons", "1coupons", "coupons-x", "a".repeat(65)]) {
      expect(() =>
        buildDiscountEventPayload({ ...valid, source: source as unknown as string }),
      ).toThrow(RangeError);
    }
  });
});
