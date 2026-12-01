import { ProblemException, type FieldError } from "@fluxkit/api-kit";

/*
 * The problems of the coupon admin routes (`docs/api/features-coupons.md`): the API's codes (`not_found`, `conflict`,
 * `rule_violation`) with a `rule` (or `field` and `constraint`) a client can act on. Details never carry internals.
 */

export const COUPON_CODE_CONSTRAINT = "coupon_code_key";

/** The `rule` of each `409 rule_violation` of the admin routes. */
export const COUPON_RULES = Object.freeze({
  revisionStale: "coupon_revision_stale",
  codeImmutable: "coupon_code_immutable",
  typeImmutable: "coupon_type_immutable",
  limitBelowUses: "coupon_limit_below_uses",
  deleted: "coupon_deleted",
});

export function couponNotFound(): ProblemException {
  return new ProblemException({ code: "not_found", detail: "Coupon was not found." });
}

export function codeTaken(): ProblemException {
  return new ProblemException({
    code: "conflict",
    detail:
      "Another coupon already uses this code. A code stays reserved after its coupon is deleted.",
    extensions: { field: "code", constraint: COUPON_CODE_CONSTRAINT },
  });
}

export function revisionStale(): ProblemException {
  return new ProblemException({
    code: "rule_violation",
    detail: "The coupon changed since you opened it. Reload it and apply your change again.",
    extensions: { rule: COUPON_RULES.revisionStale },
  });
}

export function immutableField(field: "code" | "type"): ProblemException {
  return new ProblemException({
    code: "rule_violation",
    detail: `The ${field} of a coupon never changes. Create a new coupon instead.`,
    extensions: {
      rule: field === "code" ? COUPON_RULES.codeImmutable : COUPON_RULES.typeImmutable,
    },
    errors: [{ path: field, code: "immutable" }],
  });
}

export function couponDeleted(): ProblemException {
  return new ProblemException({
    code: "rule_violation",
    detail: "A deleted coupon cannot be changed. Its code stays reserved.",
    extensions: { rule: COUPON_RULES.deleted },
  });
}

/** One error per limit that would go below the uses counted so far (`below_uses` at `totalLimit`/`perCustomerLimit`). */
export function limitBelowUses(errors: readonly FieldError[]): ProblemException {
  return new ProblemException({
    code: "rule_violation",
    detail:
      "A use limit cannot be lower than the uses counted so far. Choose a higher limit or leave it as it is.",
    extensions: { rule: COUPON_RULES.limitBelowUses },
    errors,
  });
}

/** True when `error` (or one of its causes, as Drizzle wraps driver errors) is a Postgres unique violation of `constraint`. */
export function isUniqueViolation(error: unknown, constraint: string): boolean {
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    const candidate = current as Error & { code?: unknown; constraint?: unknown };
    if (candidate.code === "23505" && candidate.constraint === constraint) return true;
  }
  return false;
}
