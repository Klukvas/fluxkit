import { Inject, Injectable, Logger } from "@nestjs/common";
import type {
  DiscountUsageLimits,
  PriceAdjusterContext,
  PriceAdjusterResult,
} from "@fluxkit/api-kit";
import {
  evaluateDiscount,
  validateDiscountCandidate,
  type DiscountCandidate,
  type DiscountDecision,
  type DiscountPricedLine,
  type DiscountRefusal,
  type DiscountShippingFacts,
  type SupportedCurrency,
} from "@fluxkit/core";
import { CLOCK, type Clock } from "../auth/clock.js";
import { isTransaction, type DbExecutor, type Transaction } from "../common/transaction.js";
import { withAdjusterContext } from "./adjuster-context.js";
import { createDiscountUsagePort } from "./discount-usage.port.js";
import {
  PriceAdjusterRegistry,
  type PriceAdjusterSource,
  type RegisteredPriceAdjuster,
} from "./price-adjuster.registry.js";
import {
  checkDiscountUsageCaps,
  customerEligible,
  type DiscountUsageCapResult,
} from "./usage-caps.js";

/** A cart's selection: the feature (`source`) and the normalized code. */
export interface DiscountSelectionRef {
  readonly source: string;
  readonly code: string;
}

export interface DiscountEvaluationRequest {
  readonly purpose: PriceAdjusterContext["purpose"];
  readonly selection: DiscountSelectionRef;
  readonly currency: SupportedCurrency;
  /** The signed-in customer, `null` for a guest. */
  readonly customerId: string | null;
  readonly lines: readonly DiscountPricedLine[];
  readonly shipping: DiscountShippingFacts;
}

type UsageCapRefusal = Extract<DiscountUsageCapResult, { ok: false }>["reason"];

/** Why a selection gives nothing. Internal only: the shopper always gets the generic answer. */
export type DiscountUnavailableReason =
  "unavailable" | "malformed_candidate" | "customer_required" | DiscountRefusal | UsageCapRefusal;

export type DiscountEvaluationOutcome =
  /** No adjuster for the selection's source (the feature is off or has none): the selection is ignored. */
  | { readonly kind: "inactive" }
  | {
      readonly kind: "unavailable";
      readonly reason: DiscountUnavailableReason;
      readonly sampledAt: Date | undefined;
    }
  | {
      readonly kind: "evaluated";
      readonly adjusterId: string;
      readonly candidate: DiscountCandidate;
      readonly limits: DiscountUsageLimits;
      /** Core's decision; its status is never `identity` (a candidate is always present). */
      readonly decision: DiscountDecision;
      /** Whether the use counts were checked (a positive benefit) and passed. */
      readonly usageChecked: boolean;
      /** The adjuster's clock reading: at placement, the order's placement time (plan 6.1 step 4). */
      readonly sampledAt: Date | undefined;
    };

/** An outcome of an adjuster's answer before the clock reading is attached (distributes over the union). */
type WithoutSample<Outcome> = Outcome extends unknown ? Omit<Outcome, "sampledAt"> : never;
type UnsampledOutcome = WithoutSample<Exclude<DiscountEvaluationOutcome, { kind: "inactive" }>>;

type AdjusterVerdict =
  | {
      readonly kind: "candidate";
      readonly adjusterId: string;
      readonly candidate: DiscountCandidate;
      readonly limits: DiscountUsageLimits;
    }
  | { readonly kind: "unavailable"; readonly reason: "unavailable" | "malformed_candidate" };

// A definition id names the use lock and the snapshot's `source_id` (a uuid column): never anything else.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isLimits(value: unknown): value is DiscountUsageLimits {
  if (typeof value !== "object" || value === null) return false;
  const { totalUses, usesPerCustomer } = value as Record<string, unknown>;
  const valid = (limit: unknown) =>
    limit === null || (typeof limit === "number" && Number.isSafeInteger(limit) && limit >= 1);
  return valid(totalUses) && valid(usesPerCustomer);
}

/**
 * The host's ONE evaluation of a discount selection (discounts plan 4.1, 5.2, 6.1 steps 3 to 5), for the cart and
 * shipping-option previews, the cart apply and the placement (`CheckoutDiscounts`): find the source's adjuster (none: `inactive`),
 * ask it inside a context bound to `db`, re-validate the candidate (`validateDiscountCandidate`, the request's source and
 * code), apply owner answer 4A (`customerEligible`, whatever the benefit), compute the money with core `evaluateDiscount`
 * and, for a positive benefit only, check the use limits (`preview`: plain counts, no lock; `placement`: the use lock
 * and READ COMMITTED first). Never trusts an amount from the feature and never logs the code.
 */
@Injectable()
export class DiscountEvaluator {
  private readonly logger = new Logger(DiscountEvaluator.name);

  constructor(
    @Inject(PriceAdjusterRegistry) private readonly adjusters: PriceAdjusterSource,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Whether a selection of `source` would be priced at all (an adjuster of a loaded feature exists). */
  isActive(source: string): boolean {
    return this.adjusters.forSource(source).length > 0;
  }

  /**
   * A placement needs the placement transaction (the use lock and the adjuster's locks last until it ends); a preview
   * runs on any executor.
   */
  evaluate(db: Transaction, request: DiscountEvaluationRequest): Promise<DiscountEvaluationOutcome>;
  evaluate(
    db: DbExecutor,
    request: DiscountEvaluationRequest & { readonly purpose: "preview" },
  ): Promise<DiscountEvaluationOutcome>;
  async evaluate(
    db: DbExecutor,
    request: DiscountEvaluationRequest,
  ): Promise<DiscountEvaluationOutcome> {
    if (request.purpose === "placement" && !isTransaction(db)) {
      throw new Error(
        "A placement evaluation must run inside the placement transaction, not on the pool",
      );
    }
    // The registry allows one adjuster per source.
    const [adjuster] = this.adjusters.forSource(request.selection.source);
    if (adjuster === undefined) {
      return { kind: "inactive" };
    }
    return withAdjusterContext(
      db,
      { purpose: request.purpose, clock: this.clock },
      async ({ context, sampledAt }) => {
        const outcome = await this.decide(db, adjuster, request, context);
        return { ...outcome, sampledAt: sampledAt() };
      },
    );
  }

  /**
   * Inside the adjuster context: the adjuster's answer, owner answer 4A, core's money and, for a positive benefit only,
   * the use limits.
   */
  private async decide(
    db: DbExecutor,
    adjuster: RegisteredPriceAdjuster,
    request: DiscountEvaluationRequest,
    context: PriceAdjusterContext,
  ): Promise<UnsampledOutcome> {
    const verdict = await this.ask(adjuster, request, context);
    if (verdict.kind === "unavailable") {
      return { kind: "unavailable", reason: verdict.reason };
    }
    const { candidate, limits } = verdict;
    if (!customerEligible(limits, request.customerId)) {
      return { kind: "unavailable", reason: "customer_required" };
    }
    const result = evaluateDiscount({
      lines: request.lines,
      currency: request.currency,
      candidate,
      shipping: request.shipping,
    });
    if (!result.ok) {
      return { kind: "unavailable", reason: result.reason };
    }
    if (result.status === "identity") {
      throw new Error("A discount evaluation with a candidate answered identity");
    }
    const placement = request.purpose === "placement" && isTransaction(db) ? db : undefined;
    const refusal = result.needsUsageCheck
      ? await this.usageRefusal(db, placement, {
          candidate,
          limits,
          customerId: request.customerId,
        })
      : undefined;
    if (refusal !== undefined) {
      return { kind: "unavailable", reason: refusal };
    }
    return {
      kind: "evaluated",
      adjusterId: verdict.adjusterId,
      candidate,
      limits,
      decision: result,
      usageChecked: result.needsUsageCheck,
    };
  }

  /** The use limits of a definition for a positive benefit decided outside an evaluation (a shipping option's waiver). */
  async usageAllows(
    db: DbExecutor,
    input: {
      readonly candidate: DiscountCandidate;
      readonly limits: DiscountUsageLimits;
      readonly customerId: string | null;
    },
  ): Promise<boolean> {
    return (await this.usageRefusal(db, undefined, input)) === undefined;
  }

  /**
   * The definition's use limits for a positive benefit: plain counts for a preview, the use lock of the placement
   * transaction when `placement` is given. `undefined`: allowed.
   */
  private async usageRefusal(
    db: DbExecutor,
    placement: Transaction | undefined,
    input: {
      readonly candidate: DiscountCandidate;
      readonly limits: DiscountUsageLimits;
      readonly customerId: string | null;
    },
  ): Promise<UsageCapRefusal | undefined> {
    const usage = createDiscountUsagePort(db);
    try {
      const caps = await checkDiscountUsageCaps(usage.port, {
        ...(placement === undefined
          ? { mode: "preview" as const }
          : { mode: "placement" as const, transaction: placement }),
        source: input.candidate.source,
        definitionId: input.candidate.definitionId,
        customerId: input.customerId,
        limits: input.limits,
      });
      return caps.ok ? undefined : caps.reason;
    } finally {
      usage.expire();
    }
  }

  /** Asks the source's adjuster and checks what it answered. */
  private async ask(
    entry: RegisteredPriceAdjuster,
    request: DiscountEvaluationRequest,
    context: PriceAdjusterContext,
  ): Promise<AdjusterVerdict> {
    const result: PriceAdjusterResult = await entry.adjuster.evaluate(
      {
        code: request.selection.code,
        currency: request.currency,
        customerId: request.customerId,
        lines: request.lines,
        shipping: request.shipping,
      },
      context,
    );
    if (result.kind === "unavailable") {
      return { kind: "unavailable", reason: "unavailable" };
    }
    return this.check(entry, result, request.selection);
  }

  private check(
    entry: RegisteredPriceAdjuster,
    result: PriceAdjusterResult,
    selection: DiscountSelectionRef,
  ): AdjusterVerdict {
    const raw = result as { kind?: unknown; candidate?: unknown; limits?: unknown };
    const validated = raw.kind === "candidate" ? validateDiscountCandidate(raw.candidate) : null;
    if (
      validated === null ||
      !validated.ok ||
      validated.candidate.source !== selection.source ||
      validated.candidate.code !== selection.code ||
      !UUID.test(validated.candidate.definitionId) ||
      !isLimits(raw.limits)
    ) {
      // A feature bug, logged for the operator with the adjuster's id only (never the code); the shopper sees the
      // generic answer.
      this.logger.error(`Price adjuster ${entry.id} returned a malformed candidate`);
      return { kind: "unavailable", reason: "malformed_candidate" };
    }
    return {
      kind: "candidate",
      adjusterId: entry.id,
      // Lowercased once here, so counts, the use lock and the snapshot all name the definition the same way.
      candidate: {
        ...validated.candidate,
        definitionId: validated.candidate.definitionId.toLowerCase(),
      },
      limits: raw.limits,
    };
  }
}
