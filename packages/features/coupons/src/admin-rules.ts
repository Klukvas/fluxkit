/*
 * The `rule` of each `409 rule_violation` of the coupon admin routes. No imports: the admin slice's spec reads this file
 * from source to keep its copy in step, and the admin's typecheck does not build this package's dependencies.
 */
export const COUPON_RULES = Object.freeze({
  revisionStale: "coupon_revision_stale",
  codeImmutable: "coupon_code_immutable",
  typeImmutable: "coupon_type_immutable",
  limitBelowUses: "coupon_limit_below_uses",
  deleted: "coupon_deleted",
});
