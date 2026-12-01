import type { ProblemDetails } from "@fluxkit/api-client";
import { describe, expect, it } from "vitest";
import type { WriteOutcome } from "../../lib/run-write";
import { stateAfterOutcome } from "../../areas/catalog-dictionaries/submit-errors";
import type { AdminCoupon } from "./coupon-api";
import { couponFieldNames, couponProblemMapper, saveStateAfter } from "./coupon-save";
import { couponFixture } from "./test-fixtures";

function problem(overrides: Partial<ProblemDetails>): WriteOutcome<AdminCoupon> {
  return {
    kind: "problem",
    status: overrides.status ?? 409,
    retryAfter: null,
    problem: {
      type: "about:blank",
      title: "Conflict",
      status: 409,
      code: "rule_violation",
      detail: "The API's English detail, never shown.",
      ...overrides,
    },
  };
}

const stale = problem({ rule: "coupon_revision_stale" });
const fields = couponFieldNames(2);

describe("the editor's save state: a revision conflict", () => {
  it("a stale revision becomes the conflict state (the input stays; reloading is the admin's choice)", () => {
    expect(saveStateAfter({ conflict: false, deleted: false }, stale)).toEqual({
      conflict: true,
      deleted: false,
    });
  });

  it("the conflict stays through other refusals and lost answers, and ends with a save or the chosen reload", () => {
    const conflict = { conflict: true, deleted: false };
    expect(saveStateAfter(conflict, problem({ code: "validation_failed", status: 400 }))).toEqual(
      conflict,
    );
    expect(saveStateAfter(conflict, { kind: "unknown", failure: { kind: "network" } })).toEqual(
      conflict,
    );
    expect(saveStateAfter(conflict, { kind: "ok", status: 200, data: couponFixture() })).toEqual({
      conflict: false,
      deleted: false,
    });
    expect(saveStateAfter(conflict, "reloaded")).toEqual({ conflict: false, deleted: false });
  });

  it("a coupon deleted meanwhile becomes read-only", () => {
    expect(
      saveStateAfter({ conflict: false, deleted: false }, problem({ rule: "coupon_deleted" })),
    ).toEqual({ conflict: false, deleted: true });
  });

  it("the conflict is explained in the summary, never with the API's detail", () => {
    const shown = stateAfterOutcome(stale, fields, couponProblemMapper());
    expect(shown.summary).toEqual([{ key: "features.coupons.reason.coupon_revision_stale" }]);
    expect(JSON.stringify(shown)).not.toContain("English detail");
  });
});

describe("a refused save on the fields", () => {
  it("puts coupon_limit_below_uses at the limit fields it names", () => {
    const below = problem({
      rule: "coupon_limit_below_uses",
      errors: [
        { path: "totalLimit", code: "below_uses", message: "Uses so far: 4." },
        { path: "perCustomerLimit", code: "below_uses", message: "Most uses by one customer: 2." },
      ],
    });
    const shown = stateAfterOutcome(below, fields, couponProblemMapper());
    expect(shown.fieldErrors).toEqual({
      totalLimit: { key: "features.coupons.reason.below_uses_total" },
      perCustomerLimit: { key: "features.coupons.reason.below_uses_per_customer" },
    });
    expect(shown.summary).toEqual([
      { key: "dict.form.checkFields" },
      { key: "features.coupons.reason.coupon_limit_below_uses" },
    ]);
  });

  it("puts a taken code on the code field, and the definition errors on their fields", () => {
    const taken = problem({ code: "conflict", field: "code", constraint: "coupon_code_key" });
    expect(stateAfterOutcome(taken, fields, couponProblemMapper()).fieldErrors).toEqual({
      code: { key: "features.coupons.reason.code_taken" },
    });
    const invalid = problem({
      status: 400,
      code: "validation_failed",
      errors: [
        { path: "targets.3", code: "target_not_found", message: "" },
        { path: "currencies.1.fixedAmount", code: "fixed_amount_range", message: "" },
        { path: "basisPoints", code: "basis_points_range", message: "" },
        { path: "endsAt", code: "something_new", message: "" },
      ],
    });
    expect(stateAfterOutcome(invalid, fields, couponProblemMapper()).fieldErrors).toEqual({
      targets: { key: "features.coupons.reason.target_not_found" },
      "currencies.1.fixedAmount": { key: "features.coupons.reason.fixed_amount_range" },
      basisPoints: { key: "features.coupons.reason.basis_points_range" },
      endsAt: { key: "errors.generic", code: "something_new" },
    });
  });

  it("names the form's fields as the API's paths, per currency row", () => {
    expect(couponFieldNames(1)).toEqual([
      "code",
      "type",
      "basisPoints",
      "scope",
      "targets",
      "allowSaleItems",
      "startsAt",
      "endsAt",
      "totalLimit",
      "perCustomerLimit",
      "currencies",
      "currencies.0.currency",
      "currencies.0.fixedAmount",
      "currencies.0.minimumSubtotal",
    ]);
  });
});
