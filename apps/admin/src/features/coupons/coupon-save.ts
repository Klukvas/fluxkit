import type { FieldError } from "@fluxkit/api-client";
import {
  describeFieldError,
  describeProblem,
  type MessageDescriptor,
} from "../../lib/problem-messages";
import type { WriteOutcome } from "../../lib/run-write";
import type { ProblemMapper } from "../../areas/catalog-dictionaries/submit-errors";

/*
 * What a coupon save's answer does to the editor (pure, tested without React). A `409 coupon_revision_stale` (someone
 * changed the coupon since it was read) is the conflict state: the admin's input stays on screen and reloading the stored
 * coupon, which discards it, is the admin's choice. A refusal lands on the fields named by the API's paths.
 */

export interface SaveState {
  /** The last save was refused for a stale revision; ends with a save or the chosen reload. */
  conflict: boolean;
  /** The coupon was deleted meanwhile (`coupon_deleted`): the screen turns read-only. */
  deleted: boolean;
}

export const IDLE_SAVE: SaveState = { conflict: false, deleted: false };

const STALE = "coupon_revision_stale";
const DELETED = "coupon_deleted";

/** The state after a save's outcome, or after the admin chose to reload the stored coupon. */
export function saveStateAfter(
  state: SaveState,
  event: WriteOutcome<unknown> | "reloaded",
): SaveState {
  if (event === "reloaded") return { ...state, conflict: false };
  switch (event.kind) {
    case "ok":
      return IDLE_SAVE;
    case "problem":
      if (event.problem.code !== "rule_violation") return state;
      if (event.problem.rule === STALE) return { ...state, conflict: true };
      if (event.problem.rule === DELETED) return { conflict: false, deleted: true };
      return state;
    case "unknown":
    case "aborted":
      return state;
  }
}

/** The editor's field names: the API's `errors[].path` of a coupon body, per currency row. */
export function couponFieldNames(currencyRows: number): string[] {
  const rows = Array.from({ length: currencyRows }, (_, index) =>
    ["currency", "fixedAmount", "minimumSubtotal"].map(
      (field) => `currencies.${String(index)}.${field}`,
    ),
  ).flat();
  return [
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
    ...rows,
  ];
}

/** The definition rules of `docs/api/features-coupons.md` this slice explains itself (`features.coupons.reason.*`). */
export const COUPON_REASONS = [
  "code_format",
  "basis_points_range",
  "basis_points_forbidden",
  "free_shipping_order_scope",
  "targets_forbidden",
  "targets_required",
  "targets_too_many",
  "target_format",
  "target_duplicate",
  "target_not_found",
  "dates_order",
  "limit_range",
  "fixed_currency_required",
  "currency_unknown",
  "currency_duplicate",
  "currency_terms_empty",
  "fixed_amount_required",
  "fixed_amount_forbidden",
  "fixed_amount_range",
  "minimum_range",
  "minimum_coverage",
] as const;

/** The `409 rule_violation` rules of the coupon writes. */
export const COUPON_RULES = [
  STALE,
  "coupon_code_immutable",
  "coupon_type_immutable",
  "coupon_limit_below_uses",
  DELETED,
] as const;

function includes(list: readonly string[], value: string | undefined): value is string {
  return value !== undefined && list.includes(value);
}

/** `targets.3` and `currencies.1.fixedAmount.x` reach the field that shows them. */
function fieldOf(path: string, formFields: readonly string[]): string | undefined {
  if (formFields.includes(path)) return path;
  const target = /^targets\.\d+$/.test(path) ? "targets" : undefined;
  if (target !== undefined && formFields.includes(target)) return target;
  const row = /^(currencies\.\d+(?:\.(?:currency|fixedAmount|minimumSubtotal))?)/.exec(path)?.[1];
  if (row !== undefined && formFields.includes(row)) return row;
  return /^currencies\./.test(path) && formFields.includes("currencies") ? "currencies" : undefined;
}

function describeEntry(entry: FieldError): MessageDescriptor {
  if (entry.code === "below_uses") {
    return {
      key:
        entry.path === "perCustomerLimit"
          ? "features.coupons.reason.below_uses_per_customer"
          : "features.coupons.reason.below_uses_total",
    };
  }
  if (includes(COUPON_REASONS, entry.code)) return { key: `features.coupons.reason.${entry.code}` };
  return describeFieldError(entry.code);
}

/**
 * A refusal of a coupon write: a taken code on the code field; each `errors[].path` on its field (the uses-limit rule at
 * the limit it names); the rules in the summary in the slice's words. The API's English `detail` is never used.
 */
export function couponProblemMapper(): ProblemMapper {
  return (problem, status, formFields) => {
    const fields: Partial<Record<string, MessageDescriptor>> = {};
    const other: MessageDescriptor[] = [];
    if (problem.code === "conflict" && problem.field === "code") {
      const taken = { key: "features.coupons.reason.code_taken" };
      return formFields.includes("code")
        ? { fields: { code: taken }, other }
        : { fields, other: [taken] };
    }
    if (problem.code === "rule_violation" && includes(COUPON_RULES, problem.rule)) {
      other.push({ key: `features.coupons.reason.${problem.rule}` });
    } else if (problem.errors === undefined || problem.errors.length === 0) {
      other.push(describeProblem(status, problem));
    }
    for (const entry of problem.errors ?? []) {
      const descriptor = describeEntry(entry);
      const field = fieldOf(entry.path, formFields);
      if (field === undefined) other.push(descriptor);
      else if (fields[field] === undefined) fields[field] = descriptor;
    }
    return { fields, other };
  };
}
