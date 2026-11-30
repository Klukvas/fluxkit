import {
  isDiscountCode,
  isValidCode,
  validateDiscountCandidate,
  type DiscountCandidate,
  type DiscountDecision,
  type SupportedCurrency,
} from "@fluxkit/core";

/** Why the writer refused. Codes only: never a code, an amount or a customer in the message (logs, errors). */
export type DiscountSnapshotRefusal =
  | "not_positive"
  | "invalid_decision"
  | "invalid_candidate"
  | "invalid_label"
  | "benefit_mismatch"
  | "invalid_placed_at"
  | "placed_at_mismatch"
  | "order_not_found"
  | "currency_mismatch"
  | "discount_adjustment_exists"
  | "item_allocation_mismatch"
  | "shipping_allocation_mismatch"
  | "header_mismatch";

/**
 * A reconciliation the writer cannot make. A bug in the caller (the checkout computed or wrote something else than it
 * hands the writer), never a shopper's problem: it rolls the placement back and surfaces as a 500.
 */
export class DiscountSnapshotRefused extends Error {
  constructor(readonly reason: DiscountSnapshotRefusal) {
    super(`Discount snapshot refused: ${reason}`);
    this.name = "DiscountSnapshotRefused";
  }
}

export interface DiscountSnapshotInput {
  readonly orderId: string;
  /** The candidate the adjuster returned and core validated. */
  readonly candidate: DiscountCandidate;
  /** `evaluateDiscount` of core for that candidate: `applied` with a positive benefit. */
  readonly decision: DiscountDecision;
  /** The discount adjustment's label, one text per locale (`{uk, en}`). */
  readonly label: Readonly<Record<string, string>>;
}

/** The `order_discount` values, derived only from the validated input. */
export interface DiscountSnapshotValues {
  readonly source: string;
  readonly sourceId: string;
  readonly revision: number;
  readonly code: string;
  readonly type: "percentage" | "fixed" | "free_shipping";
  readonly currency: SupportedCurrency;
  readonly basisPoints: number | null;
  readonly configuredAmount: number | null;
  readonly merchandiseAmount: number;
  readonly shippingAmount: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCALE = /^[a-z]{2,8}(-[a-z]{2,8})*$/;
const LABEL_MAX_LENGTH = 200;

function refuse(reason: DiscountSnapshotRefusal): never {
  throw new DiscountSnapshotRefused(reason);
}

function checkDecision(decision: DiscountDecision): void {
  if (decision.status !== "applied" || decision.discountAmount.amount <= 0) {
    refuse("not_positive");
  }
  const { merchandiseDiscount, shippingDiscount, discountAmount, adjustment, allocations } =
    decision;
  const allocated = allocations.reduce((sum, entry) => sum + entry.discountAmount, 0);
  if (
    merchandiseDiscount.amount + shippingDiscount.amount !== discountAmount.amount ||
    allocated !== merchandiseDiscount.amount ||
    allocations.some((entry) => entry.discountAmount < 0) ||
    adjustment === null ||
    adjustment.kind !== "discount" ||
    adjustment.includedInPrice ||
    adjustment.amount.amount !== -discountAmount.amount ||
    adjustment.amount.currency !== discountAmount.currency
  ) {
    refuse("invalid_decision");
  }
}

function checkLabel(label: unknown): void {
  if (typeof label !== "object" || label === null || Array.isArray(label)) {
    refuse("invalid_label");
  }
  const entries = Object.entries(label);
  if (
    entries.length === 0 ||
    entries.some(
      ([locale, text]) =>
        !LOCALE.test(locale) ||
        typeof text !== "string" ||
        text.length === 0 ||
        text.length > LABEL_MAX_LENGTH,
    )
  ) {
    refuse("invalid_label");
  }
}

function benefitParameters(
  candidate: DiscountCandidate,
  decision: DiscountDecision,
): Pick<DiscountSnapshotValues, "type" | "basisPoints" | "configuredAmount"> {
  const merchandise = decision.merchandiseDiscount.amount;
  const shipping = decision.shippingDiscount.amount;
  const { benefit } = candidate;
  switch (benefit.type) {
    case "percentage":
      if (merchandise <= 0 || shipping !== 0) refuse("benefit_mismatch");
      return { type: "percentage", basisPoints: benefit.basisPoints, configuredAmount: null };
    case "fixed": {
      const configured = benefit.amounts[decision.discountAmount.currency];
      if (
        configured === undefined ||
        merchandise <= 0 ||
        merchandise > configured ||
        shipping !== 0
      )
        refuse("benefit_mismatch");
      return { type: "fixed", basisPoints: null, configuredAmount: configured };
    }
    case "free_shipping":
      if (merchandise !== 0 || shipping <= 0) refuse("benefit_mismatch");
      return { type: "free_shipping", basisPoints: null, configuredAmount: null };
  }
}

/**
 * Validates everything the writer can check without the database and derives the snapshot row. The candidate is
 * re-validated (`validateDiscountCandidate`): a feature's data never reaches a core table unchecked.
 */
export function snapshotValuesOf(input: DiscountSnapshotInput): DiscountSnapshotValues {
  checkDecision(input.decision);
  const validated = validateDiscountCandidate(input.candidate);
  if (
    !validated.ok ||
    !isValidCode(validated.candidate.source) ||
    !UUID.test(validated.candidate.definitionId) ||
    !isDiscountCode(validated.candidate.code)
  ) {
    refuse("invalid_candidate");
  }
  checkLabel(input.label);
  const candidate = validated.candidate;
  return Object.freeze({
    source: candidate.source,
    sourceId: candidate.definitionId.toLowerCase(),
    revision: candidate.revision,
    code: candidate.code,
    currency: input.decision.discountAmount.currency,
    merchandiseAmount: input.decision.merchandiseDiscount.amount,
    shippingAmount: input.decision.shippingDiscount.amount,
    ...benefitParameters(candidate, input.decision),
  });
}
