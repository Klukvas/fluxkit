import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, expectTypeOf, it } from "vitest";
// The API's own rules, read from the feature package's source in this spec only (the bundle never carries them).
import { COUPON_RULES as API_RULES } from "../../../../../packages/features/coupons/src/admin-problems";
import {
  COUPON_CODE_PATTERN as API_CODE_PATTERN,
  normalizeCouponCode,
} from "../../../../../packages/features/coupons/src/code";
import {
  COUPON_SCOPES as API_SCOPES,
  COUPON_TYPES as API_TYPES,
  MAX_COUPON_LIMIT as API_MAX_LIMIT,
  MAX_COUPON_TARGETS as API_MAX_TARGETS,
  type CouponRule,
} from "../../../../../packages/features/coupons/src/definition";
import { COUPON_SCOPES, COUPON_TYPES, COUPON_USE_STATES } from "./coupon-api";
import {
  COUPON_CODE_PATTERN,
  MAX_COUPON_LIMIT,
  MAX_COUPON_TARGETS,
  normalizeCode,
} from "./coupon-rules";
import { COUPON_REASONS, COUPON_RULES } from "./coupon-save";

/** The copies the editor uses for early feedback are the API's values (the blog's and banners' parity pattern). */
describe("the coupon rules the editor repeats", () => {
  it("has the API's code pattern, types, scopes and bounds", () => {
    expect(COUPON_CODE_PATTERN.source).toBe(API_CODE_PATTERN.source);
    expect(COUPON_TYPES).toEqual(API_TYPES);
    expect(COUPON_SCOPES).toEqual(API_SCOPES);
    expect(MAX_COUPON_TARGETS).toBe(API_MAX_TARGETS);
    expect(MAX_COUPON_LIMIT).toBe(API_MAX_LIMIT);
  });

  it("normalizes a typed code as the API does", () => {
    const samples = [
      " spring-10 ",
      "\tWinter_Sale\n",
      "ab",
      "знижка10",
      "ﬁx-10",
      "İSTANBUL10",
      "a".repeat(33),
      "-lead",
      "ok_ok",
      "\u00a0nbsp10",
    ];
    for (const sample of samples) {
      const api = normalizeCouponCode(sample);
      const local = normalizeCode(sample);
      expect(COUPON_CODE_PATTERN.test(local) ? local : null, JSON.stringify(sample)).toBe(api);
    }
  });

  it("explains every definition rule an admin write can answer (the type-checked list of the package)", () => {
    // Rules the editor cannot send (it always sends a known type and scope, valid dates, never `active` on a deleted one).
    type NotFromTheEditor = "type_unknown" | "scope_unknown" | "date_invalid" | "deleted_active";
    expectTypeOf<
      Exclude<CouponRule, NotFromTheEditor | (typeof COUPON_REASONS)[number]>
    >().toEqualTypeOf<never>();
    expect(COUPON_REASONS).toContain("target_not_found");
    expect([...COUPON_RULES].sort()).toEqual(Object.values(API_RULES).sort());
  });

  it("lists exactly the definition error codes of the API document", () => {
    const doc = readFileSync(
      join(import.meta.dirname, "../../../../../docs/api/features-coupons.md"),
      "utf8",
    );
    const paragraph = /- Definition errors:([\s\S]*?)\n- /.exec(doc)?.[1] ?? "";
    const codes = [...paragraph.matchAll(/`([a-z_]+)`/g)]
      .map((match) => match[1] as string)
      .filter((code) => !["validation_failed", "code", "path"].includes(code));
    expect(new Set(codes)).toEqual(new Set(COUPON_REASONS));
    expect(COUPON_USE_STATES).toEqual(["held", "released", "paid"]);
  });
});
