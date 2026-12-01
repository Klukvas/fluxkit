import { describe, expect, it } from "vitest";
import {
  limitErrors,
  lowersALimit,
  missingTargetErrors,
  termsErrors,
  termsOfCreate,
  termsOfUpdate,
  updateShapeErrors,
} from "./admin-terms.js";
import type { CouponDefinition } from "./definition.js";

const STORED: CouponDefinition = {
  id: "00000000-0000-4000-8000-000000000001",
  revision: 3,
  code: "SPRING10",
  type: "percentage",
  basisPoints: 1000,
  scope: "product",
  targets: ["00000000-0000-4000-8000-0000000000a1"],
  allowSaleItems: false,
  active: true,
  startsAt: null,
  endsAt: null,
  totalLimit: 10,
  perCustomerLimit: 2,
  deleted: false,
  currencies: [{ currency: "UAH", fixedAmount: null, minimumSubtotal: 5000 }],
};

/* Discounts plan 6.2 (limits cannot go below counted uses) and 7 (the definition rules on every admin write). TDD. */
describe("limitErrors (plan 6.2)", () => {
  const fourByFour = { totalUses: 4, maxUsesByOneCustomer: 1 };
  const fourByOne = { totalUses: 4, maxUsesByOneCustomer: 4 };

  it("four uses by four customers: total limit 4 is fine, 3 is below; a per-customer limit of 1 is fine", () => {
    expect(limitErrors({ totalLimit: 4, perCustomerLimit: 1 }, fourByFour)).toEqual([]);
    expect(limitErrors({ totalLimit: 3, perCustomerLimit: 1 }, fourByFour)).toEqual([
      { path: "totalLimit", code: "below_uses", message: "Uses so far: 4." },
    ]);
  });

  it("four uses by one customer: a per-customer limit below 4 is refused, 4 is fine", () => {
    expect(limitErrors({ totalLimit: null, perCustomerLimit: 4 }, fourByOne)).toEqual([]);
    expect(limitErrors({ totalLimit: null, perCustomerLimit: 3 }, fourByOne)).toEqual([
      {
        path: "perCustomerLimit",
        code: "below_uses",
        message: "Most uses by one customer so far: 4.",
      },
    ]);
    // The same per-customer limit is fine for four different customers.
    expect(limitErrors({ totalLimit: null, perCustomerLimit: 3 }, fourByFour)).toEqual([]);
  });

  it("both limits below at once: both errors; no limit (null) is never below", () => {
    expect(
      limitErrors({ totalLimit: 1, perCustomerLimit: 1 }, fourByOne).map((error) => error.path),
    ).toEqual(["totalLimit", "perCustomerLimit"]);
    expect(limitErrors({ totalLimit: null, perCustomerLimit: null }, fourByOne)).toEqual([]);
  });

  it("no uses: any positive limit is fine", () => {
    expect(
      limitErrors(
        { totalLimit: 1, perCustomerLimit: 1 },
        { totalUses: 0, maxUsesByOneCustomer: 0 },
      ),
    ).toEqual([]);
  });
});

describe("lowersALimit (when the use facts are read)", () => {
  it("is true for a limit set where there was none, or lowered; false for raised, kept or removed", () => {
    const stored = { totalLimit: 10, perCustomerLimit: null };
    expect(lowersALimit(stored, { totalLimit: 9, perCustomerLimit: null })).toBe(true);
    expect(lowersALimit(stored, { totalLimit: 10, perCustomerLimit: 1 })).toBe(true);
    expect(lowersALimit(stored, { totalLimit: 11, perCustomerLimit: null })).toBe(false);
    expect(lowersALimit(stored, { totalLimit: 10, perCustomerLimit: null })).toBe(false);
    expect(lowersALimit(stored, { totalLimit: null, perCustomerLimit: null })).toBe(false);
    expect(lowersALimit({ totalLimit: null, perCustomerLimit: null }, stored)).toBe(true);
  });
});

describe("terms of the admin writes", () => {
  it("a create is inactive and not deleted, targets lower-cased, absent fields empty", () => {
    const terms = termsOfCreate(
      {
        code: " spring10 ",
        type: "percentage",
        basisPoints: 1500,
        scope: "variant",
        targets: ["00000000-0000-4000-8000-0000000000AB"],
      },
      "SPRING10",
    );
    expect(terms).toEqual({
      code: "SPRING10",
      type: "percentage",
      basisPoints: 1500,
      scope: "variant",
      targets: ["00000000-0000-4000-8000-0000000000ab"],
      allowSaleItems: false,
      active: false,
      startsAt: null,
      endsAt: null,
      totalLimit: null,
      perCustomerLimit: null,
      deleted: false,
      currencies: [],
    });
    expect(termsErrors(terms)).toEqual([]);
  });

  it("a PATCH replaces sent fields, keeps the others, and null clears", () => {
    const next = termsOfUpdate(STORED, {
      revision: 3,
      active: false,
      totalLimit: null,
      currencies: [{ currency: "EUR", minimumSubtotal: 100 }],
    });
    expect(next).toMatchObject({
      code: "SPRING10",
      type: "percentage",
      basisPoints: 1000,
      scope: "product",
      targets: STORED.targets,
      active: false,
      totalLimit: null,
      perCustomerLimit: 2,
      currencies: [{ currency: "EUR", fixedAmount: null, minimumSubtotal: 100 }],
    });
  });

  it("a scope change needs the new scope's targets", () => {
    expect(updateShapeErrors(STORED, { revision: 3, scope: "category" })).toEqual([
      expect.objectContaining({ path: "targets", code: "required" }),
    ]);
    expect(updateShapeErrors(STORED, { revision: 3, scope: "order", targets: [] })).toEqual([]);
    expect(updateShapeErrors(STORED, { revision: 3, scope: "product" })).toEqual([]);
  });

  it("the definition rules' violations become field errors named by rule", () => {
    const terms = termsOfUpdate(STORED, {
      revision: 3,
      basisPoints: 0,
      endsAt: new Date(0),
      startsAt: new Date(1),
    });
    expect(termsErrors(terms)).toEqual([
      { path: "basisPoints", code: "basis_points_range" },
      { path: "endsAt", code: "dates_order" },
    ]);
  });

  it("missing targets are reported by index, case-insensitively", () => {
    const targets = [
      "00000000-0000-4000-8000-0000000000AA",
      "00000000-0000-4000-8000-0000000000bb",
    ];
    expect(missingTargetErrors(targets, ["00000000-0000-4000-8000-0000000000aa"])).toEqual([
      expect.objectContaining({ path: "targets.1", code: "target_not_found" }),
    ]);
  });
});
