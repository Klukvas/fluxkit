import { MAX_AMOUNT } from "./limits.js";

export interface DiscountAllocationBase {
  /** Canonical lower-case UUID; also the stable tie-breaker, independent of cart order. */
  readonly variantId: string;
  readonly grossAmount: number;
}

export interface DiscountAllocation {
  readonly variantId: string;
  /** Positive savings; the line itself stays gross. */
  readonly discountAmount: number;
}

const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function validAmount(amount: number): boolean {
  return Number.isInteger(amount) && amount >= 0 && amount <= MAX_AMOUNT;
}

/**
 * Largest-remainder allocation preserves every minor unit without making cart order affect savings. BigInt is needed
 * because even two valid amounts can have a product above 2^53. Capping belongs to the pipeline, so D > B is a caller bug.
 * Returns canonical UUID order, including zero allocations, and never mutates the input.
 */
export function allocateDiscount(
  lines: readonly DiscountAllocationBase[],
  discountAmount: number,
): readonly DiscountAllocation[] {
  if (!validAmount(discountAmount)) {
    throw new RangeError(
      "A discount allocation needs a non-negative amount within the money range",
    );
  }
  const ids = new Set<string>();
  for (const line of lines) {
    if (
      !CANONICAL_UUID.test(line.variantId) ||
      ids.has(line.variantId) ||
      !validAmount(line.grossAmount)
    ) {
      throw new RangeError(
        "Allocation bases need unique canonical variant UUIDs and non-negative money amounts",
      );
    }
    ids.add(line.variantId);
  }
  const total = lines.reduce((sum, line) => sum + BigInt(line.grossAmount), 0n);
  const discount = BigInt(discountAmount);
  if (discount > total) {
    throw new RangeError("A discount must be capped at its eligible base before allocation");
  }
  const shares = lines.map((line) => {
    const product = discount * BigInt(line.grossAmount);
    return {
      variantId: line.variantId,
      amount: total === 0n ? 0n : product / total,
      remainder: total === 0n ? 0n : product % total,
    };
  });
  const remaining = Number(discount - shares.reduce((sum, share) => sum + share.amount, 0n));
  const ranked = [...shares].sort((left, right) =>
    left.remainder === right.remainder
      ? left.variantId < right.variantId
        ? -1
        : left.variantId > right.variantId
          ? 1
          : 0
      : left.remainder > right.remainder
        ? -1
        : 1,
  );
  const extra = new Set(ranked.slice(0, remaining).map((share) => share.variantId));
  return Object.freeze(
    [...shares]
      .sort((left, right) =>
        left.variantId < right.variantId ? -1 : left.variantId > right.variantId ? 1 : 0,
      )
      .map((share) =>
        Object.freeze({
          variantId: share.variantId,
          discountAmount: Number(share.amount) + (extra.has(share.variantId) ? 1 : 0),
        }),
      ),
  );
}
