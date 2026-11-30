import { SetMetadata } from "@nestjs/common";
import {
  isValidCode,
  type DiscountCandidate,
  type DiscountPricedLine,
  type DiscountShippingFacts,
  type SupportedCurrency,
} from "@fluxkit/core";
import type { TransactionReadPort } from "./transaction-read.js";

/*
 * Price adjusters (discounts plan 4 and 4.1, `docs/contracts/README.md`, "Pricing extension points"): how a feature
 * takes part in cart pricing and checkout without core importing it. A feature marks one Nest provider per adjuster
 * with `@PriceAdjuster(...)`; the API discovers the marked providers of the LOADED features at startup. The adjuster
 * only returns facts (a candidate and its limits); core `evaluateDiscount` computes every amount, and the host never
 * takes a total from a feature.
 */

/** The metadata key the API's registry reads. Not a contract; `PriceAdjuster` writes it. */
export const PRICE_ADJUSTER_METADATA = "fluxkit:price-adjuster";

/** The pipeline steps a feature may join. Only `discount` today: tax and shipping steps are core. */
export const PRICE_ADJUSTER_STEPS = ["discount"] as const;
export type PriceAdjusterStep = (typeof PRICE_ADJUSTER_STEPS)[number];

export interface PriceAdjusterMetadata {
  /** Unique across the app: lower-case letters, digits and `_`, at most 64 characters, starting with a letter. */
  readonly id: string;
  /** The `FEATURES_ENABLED` name of the feature that owns it; also the `source` of its candidates and selections. */
  readonly source: string;
  readonly step: PriceAdjusterStep;
  /** Sort key: adjusters run by `order`, then by ASCII `id`. A safe integer. */
  readonly order: number;
}

/**
 * Validates metadata (the decorator at class definition, the API's registry at startup). Throws on a malformed value:
 * an adjuster that silently never runs, or runs under the wrong source, is a bug that must stop the start.
 */
export function priceAdjusterMetadata(raw: unknown): PriceAdjusterMetadata {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Price adjuster metadata must be an object");
  }
  const { id, source, step, order } = raw as Record<string, unknown>;
  if (typeof id !== "string" || !isValidCode(id)) {
    throw new Error("A price adjuster id must match ^[a-z][a-z0-9_]{0,63}$");
  }
  // A candidate's source must also be a core code (validateDiscountCandidate); feature names allow "-", codes do not.
  if (typeof source !== "string" || !isValidCode(source)) {
    throw new Error(`Price adjuster "${id}": its source must match ^[a-z][a-z0-9_]{0,63}$`);
  }
  if (typeof step !== "string" || !(PRICE_ADJUSTER_STEPS as readonly string[]).includes(step)) {
    throw new Error(
      `Price adjuster "${id}": step must be one of ${PRICE_ADJUSTER_STEPS.join(", ")}`,
    );
  }
  if (typeof order !== "number" || !Number.isSafeInteger(order)) {
    throw new Error(`Price adjuster "${id}": order must be a safe integer`);
  }
  return Object.freeze({ id, source, step: step as PriceAdjusterStep, order });
}

/** Marks a Nest provider (in the feature's `featureModule`) as a price adjuster. The class implements `PriceAdjusterPort`. */
export function PriceAdjuster(metadata: PriceAdjusterMetadata): ClassDecorator {
  return SetMetadata(PRICE_ADJUSTER_METADATA, priceAdjusterMetadata(metadata));
}

/**
 * What the host hands an adjuster for one evaluation. Every member is bound to that evaluation and expires with it.
 * - `purpose`: `preview` for cart and shipping-option reads (reads only, no locks beyond the cart's own, no use reserved);
 *   `placement` inside the checkout transaction, where the adjuster takes its parent row lock (`FOR UPDATE`) through `read`.
 * - `now()`: the host clock. The first reading is fixed for the rest of the evaluation; at placement the host uses that
 *   same instant as the order's placement time, so read it only after taking the lock (plan 6.1 step 4).
 * Use counts are not here: the host counts uses and checks the candidate's `limits` itself, after the adjuster returned.
 */
export interface PriceAdjusterContext {
  readonly purpose: "preview" | "placement";
  readonly read: TransactionReadPort;
  now(): Date;
}

/** The cart the host prices: locked catalog facts at placement, current facts in a preview. */
export interface PriceAdjusterRequest {
  /** The selected code, normalized by the host (`normalizeDiscountCode` of core). */
  readonly code: string;
  readonly currency: SupportedCurrency;
  /** The signed-in customer, `null` for a guest. Use it only for eligibility; never store it in feature tables. */
  readonly customerId: string | null;
  readonly lines: readonly DiscountPricedLine[];
  readonly shipping: DiscountShippingFacts;
}

/**
 * Use limits of the definition behind a candidate; `null` is unlimited. Positive safe integers otherwise. The host
 * applies them: a per-customer limit makes the definition unavailable to a guest on every evaluation (owner answer 4A),
 * and the counts are checked for a positive benefit only.
 */
export interface DiscountUsageLimits {
  readonly totalUses: number | null;
  /** A per-customer limit needs a signed-in customer: the host refuses it for a guest (owner answer 4A). */
  readonly usesPerCustomer: number | null;
}

/**
 * `candidate`: the definition for the code, valid at `now()` (dates, active flag; the host validates its shape with
 * `validateDiscountCandidate` and requires the request's code and the adjuster's source). `unavailable`: no such code,
 * or not usable now. The shopper only ever sees the generic `discount_unavailable`, never which reason applied.
 */
export type PriceAdjusterResult =
  | {
      readonly kind: "candidate";
      readonly candidate: DiscountCandidate;
      readonly limits: DiscountUsageLimits;
    }
  | { readonly kind: "unavailable" };

export interface PriceAdjusterPort {
  evaluate(
    request: PriceAdjusterRequest,
    context: PriceAdjusterContext,
  ): Promise<PriceAdjusterResult>;
}
