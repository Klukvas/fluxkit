import { describe, expect, it } from "vitest";
import { deepFreeze } from "../catalog/test-support.js";
import { allocateDiscount } from "./allocation.js";
import type { DiscountAllocation, DiscountAllocationBase } from "./allocation.js";
import { MAX_AMOUNT } from "./limits.js";

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const base = (n: number, amount: number) => ({ variantId: id(n), grossAmount: amount });

// Independent oracle: start in UUID order and select each leftover winner without sorting remainders.
function allocationOracle(
  lines: readonly DiscountAllocationBase[],
  discount: number,
): readonly DiscountAllocation[] {
  const total = lines.reduce((sum, line) => sum + BigInt(line.grossAmount), 0n);
  const quotas = [...lines]
    .sort((left, right) => (left.variantId < right.variantId ? -1 : 1))
    .map((line) => {
      const numerator = BigInt(discount) * BigInt(line.grossAmount);
      return {
        variantId: line.variantId,
        floor: total === 0n ? 0n : numerator / total,
        remainder: total === 0n ? 0n : numerator % total,
      };
    });
  const awarded = new Set<string>();
  const leftover = BigInt(discount) - quotas.reduce((sum, quota) => sum + quota.floor, 0n);
  for (let unit = 0n; unit < leftover; unit += 1n) {
    const winner = quotas.reduce<(typeof quotas)[number] | undefined>((best, quota) => {
      if (awarded.has(quota.variantId)) return best;
      return best === undefined || quota.remainder > best.remainder ? quota : best;
    }, undefined);
    if (winner === undefined) throw new Error("No oracle remainder winner");
    awarded.add(winner.variantId);
  }
  return quotas.map((quota) => ({
    variantId: quota.variantId,
    discountAmount: Number(quota.floor) + (awarded.has(quota.variantId) ? 1 : 0),
  }));
}

describe("allocateDiscount", () => {
  it("gives a tied minor unit to the lowest canonical variant UUID, regardless of input order", () => {
    const lines = deepFreeze([base(2, 100), base(1, 100)]);
    const expected = [
      { variantId: id(1), discountAmount: 1 },
      { variantId: id(2), discountAmount: 0 },
    ];
    expect(allocateDiscount(lines, 1)).toEqual(expected);
    expect(allocateDiscount([...lines].reverse(), 1)).toEqual(expected);
  });

  it("breaks three-way ties, allocates one line and never gives savings to a zero base", () => {
    expect(allocateDiscount([base(3, 1), base(2, 1), base(1, 1)], 2)).toEqual([
      { variantId: id(1), discountAmount: 1 },
      { variantId: id(2), discountAmount: 1 },
      { variantId: id(3), discountAmount: 0 },
    ]);
    expect(allocateDiscount([base(1, MAX_AMOUNT)], MAX_AMOUNT)).toEqual([
      { variantId: id(1), discountAmount: MAX_AMOUNT },
    ]);
    expect(allocateDiscount([base(1, 0), base(2, 3)], 3)).toEqual([
      { variantId: id(1), discountAmount: 0 },
      { variantId: id(2), discountAmount: 3 },
    ]);
    expect(allocateDiscount([base(1, 0)], 0)).toEqual([{ variantId: id(1), discountAmount: 0 }]);
    expect(allocateDiscount([], 0)).toEqual([]);
  });

  it("ranks fractional remainders before UUIDs", () => {
    expect(allocateDiscount([base(1, 1), base(2, 2), base(3, 3)], 2)).toEqual([
      { variantId: id(1), discountAmount: 0 },
      { variantId: id(2), discountAmount: 1 },
      { variantId: id(3), discountAmount: 1 },
    ]);
  });

  it("allocates the exact near-limit vector despite products exceeding Number precision", () => {
    const lines = [base(1, 1_000_000_000_000), base(2, 999_999_999_999), base(3, 999_999_999_983)];
    const expected = [
      { variantId: id(1), discountAmount: 333_333_333_335 },
      { variantId: id(2), discountAmount: 333_333_333_334 },
      { variantId: id(3), discountAmount: 333_333_333_329 },
    ];
    expect(allocationOracle(lines, 999_999_999_998)).toEqual(expected);
    expect(allocateDiscount(lines, 999_999_999_998)).toEqual(expected);
    expect(allocateDiscount([...lines].reverse(), 999_999_999_998)).toEqual(expected);
  });

  it("matches the BigInt oracle, conserves savings and respects bounds in 2000 seeded cases", () => {
    let state = 271828;
    const next = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
    for (let run = 0; run < 2000; run += 1) {
      const lines = Array.from({ length: 1 + Math.floor(next() * 8) }, (_, index) =>
        base(
          index + 1,
          run % 3 === 0 ? MAX_AMOUNT - Math.floor(next() * 10) : Math.floor(next() * MAX_AMOUNT),
        ),
      );
      const total = lines.reduce((sum, line) => sum + BigInt(line.grossAmount), 0n);
      const cap = total > BigInt(MAX_AMOUNT) ? MAX_AMOUNT : Number(total);
      const discount = run % 5 === 0 ? cap : Math.floor(next() * cap);
      const result = allocateDiscount(deepFreeze(lines), discount);
      expect(result).toEqual(allocationOracle(lines, discount));
      expect(result.reduce((sum, line) => sum + BigInt(line.discountAmount), 0n)).toBe(
        BigInt(discount),
      );
      for (const line of result) {
        const original = lines.find((entry) => entry.variantId === line.variantId);
        if (original === undefined) throw new Error("Unknown allocated variant");
        expect(Number.isInteger(line.discountAmount)).toBe(true);
        expect(line.discountAmount).toBeGreaterThanOrEqual(0);
        expect(line.discountAmount).toBeLessThanOrEqual(original.grossAmount);
        expect(Object.isFrozen(line)).toBe(true);
      }
      expect(Object.isFrozen(result)).toBe(true);
      expect(allocateDiscount([...lines].reverse(), discount)).toEqual(result);
    }
  });

  it("refuses caller bugs before allocating", () => {
    for (const amount of [-1, 0.1, NaN, Infinity, MAX_AMOUNT + 1]) {
      expect(() => allocateDiscount([base(1, 2)], amount)).toThrow(RangeError);
      expect(() => allocateDiscount([base(1, amount)], 0)).toThrow(RangeError);
    }
    expect(() => allocateDiscount([base(1, 1)], 2)).toThrow(RangeError);
    expect(() => allocateDiscount([], 1)).toThrow(RangeError);
    expect(() => allocateDiscount([base(1, 1), base(1, 2)], 1)).toThrow(RangeError);
    expect(() => allocateDiscount([{ variantId: "INVALID", grossAmount: 1 }], 1)).toThrow(
      RangeError,
    );
  });
});
