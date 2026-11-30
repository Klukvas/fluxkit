import { describe, expect, it } from "vitest";
import { deepFreeze } from "../catalog/test-support.js";
import { validateDiscountCandidate } from "./adjusters.js";
import { MAX_AMOUNT } from "./limits.js";

const candidate = {
  source: "fixture",
  definitionId: "00000000-0000-4000-8000-000000000001",
  revision: 1,
  code: "DEMO",
  benefit: { type: "percentage", basisPoints: 1000 },
  scope: { type: "order" },
  allowSaleItems: false,
};

describe("validateDiscountCandidate", () => {
  it("refuses malformed feature definitions with invalid_candidate instead of throwing", () => {
    for (const input of [
      null,
      [],
      1,
      {},
      { ...candidate, revision: 0 },
      { ...candidate, revision: 1.5 },
      { ...candidate, allowSaleItems: "false" },
      { ...candidate, scope: { type: "unknown" } },
    ]) {
      expect(validateDiscountCandidate(input)).toEqual({ ok: false, reason: "invalid_candidate" });
    }
    for (const basisPoints of [0, -1, 0.5, 10001, Infinity, NaN]) {
      expect(
        validateDiscountCandidate({ ...candidate, benefit: { type: "percentage", basisPoints } }),
      ).toEqual({ ok: false, reason: "invalid_candidate" });
    }
    for (const amount of [0, -1, 0.5, MAX_AMOUNT + 1, Infinity, NaN]) {
      expect(
        validateDiscountCandidate({
          ...candidate,
          benefit: { type: "fixed", amounts: { UAH: amount } },
        }),
      ).toEqual({ ok: false, reason: "invalid_candidate" });
    }
    for (const minimums of [{ UAH: -1 }, { UAH: 0.5 }, { UAH: MAX_AMOUNT + 1 }, { XXX: 1 }, {}]) {
      expect(validateDiscountCandidate({ ...candidate, minimums })).toEqual({
        ok: false,
        reason: "invalid_candidate",
      });
    }
    expect(
      validateDiscountCandidate({ ...candidate, benefit: { type: "fixed", amounts: {} } }),
    ).toEqual({ ok: false, reason: "invalid_candidate" });
  });

  it.each(["categories", "products", "variants"])("refuses holes in %s target IDs", (type) => {
    for (const ids of [
      new Array<string>(1),
      new Array<string>(1).concat([candidate.definitionId]),
      [candidate.definitionId].concat(new Array<string>(1), [candidate.definitionId]),
      [candidate.definitionId].concat(new Array<string>(1)),
    ]) {
      expect(validateDiscountCandidate({ ...candidate, scope: { type, ids } })).toEqual({
        ok: false,
        reason: "invalid_candidate",
      });
    }
  });

  it("refuses sparse arrays and undefined entries in both currency maps", () => {
    for (const amounts of [
      new Array<number>(1),
      Object.assign(new Array<number>(1), { UAH: 1 }),
      { UAH: undefined },
      { JPY: 1, UAH: undefined },
    ]) {
      expect(
        validateDiscountCandidate({ ...candidate, benefit: { type: "fixed", amounts } }),
      ).toEqual({ ok: false, reason: "invalid_candidate" });
      expect(validateDiscountCandidate({ ...candidate, minimums: amounts })).toEqual({
        ok: false,
        reason: "invalid_candidate",
      });
    }
  });

  it("copies and freezes valid definitions, keeping currency maps and target sets immutable", () => {
    const input = deepFreeze({
      ...candidate,
      benefit: { type: "fixed", amounts: { UAH: MAX_AMOUNT, JPY: 1, KWD: 2 } },
      minimums: { UAH: 0 },
      scope: { type: "variants", ids: [candidate.definitionId] },
    });
    const result = validateDiscountCandidate(input);
    if (!result.ok) throw new Error("Expected valid candidate");
    expect(result.candidate).toEqual(input);
    expect(result.candidate).not.toBe(input);
    for (const value of [
      result,
      result.candidate,
      result.candidate.benefit,
      result.candidate.scope,
      result.candidate.minimums,
    ])
      expect(Object.isFrozen(value)).toBe(true);
    if (result.candidate.benefit.type === "fixed")
      expect(Object.isFrozen(result.candidate.benefit.amounts)).toBe(true);
    if (result.candidate.scope.type !== "order")
      expect(Object.isFrozen(result.candidate.scope.ids)).toBe(true);
  });
});
