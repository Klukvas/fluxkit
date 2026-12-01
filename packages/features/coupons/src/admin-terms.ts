import type { FieldError } from "@fluxkit/api-kit";
import type { CreateCouponBody, UpdateCouponBody } from "./admin-schemas.js";
import type { CouponChildren } from "./coupon.repository.js";
import {
  couponTermsViolations,
  type CouponCurrencyTerms,
  type CouponDefinition,
  type CouponTerms,
} from "./definition.js";
import type { CouponRow } from "./schema.js";

/*
 * Pure mapping between the admin requests, the stored rows and the definition rules (discounts plan 7): no I/O. The
 * service validates every write with `couponTermsViolations`, the very rules the adjuster re-checks before applying.
 */

function currencyTerms(rows: CreateCouponBody["currencies"]): CouponCurrencyTerms[] {
  return (rows ?? []).map((row) => ({
    currency: row.currency,
    fixedAmount: row.fixedAmount ?? null,
    minimumSubtotal: row.minimumSubtotal ?? null,
  }));
}

/** A new coupon's terms: inactive, not deleted, the normalized code; targets lower-cased as the catalog writes them. */
export function termsOfCreate(body: CreateCouponBody, code: string): CouponTerms {
  return {
    code,
    type: body.type,
    basisPoints: body.basisPoints ?? null,
    scope: body.scope,
    targets: (body.targets ?? []).map((target) => target.toLowerCase()),
    allowSaleItems: body.allowSaleItems ?? false,
    active: false,
    startsAt: body.startsAt ?? null,
    endsAt: body.endsAt ?? null,
    totalLimit: body.totalLimit ?? null,
    perCustomerLimit: body.perCustomerLimit ?? null,
    deleted: false,
    currencies: currencyTerms(body.currencies),
  };
}

/** A stored row and its children as a definition. */
export function definitionOf(row: CouponRow, children: CouponChildren): CouponDefinition {
  return {
    id: row.id,
    revision: row.revision,
    code: row.code,
    type: row.type as CouponDefinition["type"],
    basisPoints: row.basisPoints,
    scope: row.scope as CouponDefinition["scope"],
    targets: children.targets,
    allowSaleItems: row.allowSaleItems,
    active: row.active,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    totalLimit: row.totalLimit,
    perCustomerLimit: row.perCustomerLimit,
    deleted: row.deletedAt !== null,
    currencies: children.currencies,
  };
}

/**
 * The stored definition with the PATCH applied: a sent field replaces the stored one (`null` clears it), `targets` and
 * `currencies` replace the whole set. `code` and `type` are checked as immutable by the caller and never taken from here.
 */
export function termsOfUpdate(stored: CouponDefinition, body: UpdateCouponBody): CouponTerms {
  const pick = <K extends keyof CouponTerms>(key: K, sent: CouponTerms[K] | undefined) =>
    sent === undefined ? stored[key] : sent;
  return {
    code: stored.code,
    type: stored.type,
    basisPoints: pick("basisPoints", body.basisPoints),
    scope: pick("scope", body.scope),
    targets:
      body.targets === undefined
        ? stored.targets
        : body.targets.map((target) => target.toLowerCase()),
    allowSaleItems: pick("allowSaleItems", body.allowSaleItems),
    active: pick("active", body.active),
    startsAt: pick("startsAt", body.startsAt),
    endsAt: pick("endsAt", body.endsAt),
    totalLimit: pick("totalLimit", body.totalLimit),
    perCustomerLimit: pick("perCustomerLimit", body.perCustomerLimit),
    deleted: false,
    currencies: body.currencies === undefined ? stored.currencies : currencyTerms(body.currencies),
  };
}

/**
 * The request-level errors of a PATCH before the rules: a scope change must send the new scope's `targets` (stored
 * targets of another kind never carry over, they would name the wrong catalog rows).
 */
export function updateShapeErrors(stored: CouponDefinition, body: UpdateCouponBody): FieldError[] {
  return body.scope !== undefined && body.scope !== stored.scope && body.targets === undefined
    ? [
        {
          path: "targets",
          code: "required",
          message: "A change of scope replaces the targets: send the new scope's targets.",
        },
      ]
    : [];
}

/** The definition rules' violations as field errors: the rule name is the error code. */
export function termsErrors(terms: CouponTerms): FieldError[] {
  return couponTermsViolations(terms).map((violation) => ({
    path: violation.path,
    code: violation.rule,
  }));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `targets.<index>` `target_format` for a target that is not a UUID (checked before the catalog is asked). */
export function targetFormatErrors(targets: readonly string[]): FieldError[] {
  return targets.flatMap((target, index) =>
    UUID.test(target) ? [] : [{ path: `targets.${String(index)}`, code: "target_format" }],
  );
}

/** `targets.<index>` `target_not_found` for every target the catalog does not have (lower-case comparison). */
export function missingTargetErrors(
  targets: readonly string[],
  existing: readonly string[],
): FieldError[] {
  const found = new Set(existing.map((id) => id.toLowerCase()));
  return targets.flatMap((target, index) =>
    found.has(target.toLowerCase())
      ? []
      : [
          {
            path: `targets.${String(index)}`,
            code: "target_not_found",
            message: "No catalog row of this scope has this id.",
          },
        ],
  );
}

/**
 * The limits that would go below the uses counted so far (plan 6.2): the total limit against all uses, the per-customer
 * limit against the most uses of any one customer. `null` (no limit) is never below.
 */
export function limitErrors(
  terms: Pick<CouponTerms, "totalLimit" | "perCustomerLimit">,
  facts: { readonly totalUses: number; readonly maxUsesByOneCustomer: number },
): FieldError[] {
  const errors: FieldError[] = [];
  if (terms.totalLimit !== null && terms.totalLimit < facts.totalUses) {
    errors.push({
      path: "totalLimit",
      code: "below_uses",
      message: `Uses so far: ${String(facts.totalUses)}.`,
    });
  }
  if (terms.perCustomerLimit !== null && terms.perCustomerLimit < facts.maxUsesByOneCustomer) {
    errors.push({
      path: "perCustomerLimit",
      code: "below_uses",
      message: `Most uses by one customer so far: ${String(facts.maxUsesByOneCustomer)}.`,
    });
  }
  return errors;
}

/** Whether the new limits can need the use facts: a limit is set where there was none, or lowered. */
export function lowersALimit(
  stored: Pick<CouponTerms, "totalLimit" | "perCustomerLimit">,
  next: Pick<CouponTerms, "totalLimit" | "perCustomerLimit">,
): boolean {
  const lowered = (before: number | null, after: number | null) =>
    after !== null && (before === null || after < before);
  return (
    lowered(stored.totalLimit, next.totalLimit) ||
    lowered(stored.perCustomerLimit, next.perCustomerLimit)
  );
}
