import type { PriceAdjusterContext } from "@fluxkit/api-kit";
import type { Clock } from "../auth/clock.js";
import type { DbExecutor } from "../common/transaction.js";
import { createDiscountUsagePort } from "./discount-usage.port.js";
import { createTransactionReadPort } from "./transaction-read.port.js";

export interface AdjusterContextOptions {
  readonly purpose: PriceAdjusterContext["purpose"];
  readonly clock: Clock;
}

/** One evaluation's context, plus what the host reads back after the adjuster returned. */
export interface AdjusterEvaluation {
  readonly context: PriceAdjusterContext;
  /** The instant the adjuster read through `context.now()`, or `undefined` when it never asked. */
  sampledAt(): Date | undefined;
}

/**
 * Runs `work` with a context bound to `db` (the caller's transaction): the read and usage ports and a clock whose first
 * reading is fixed for the evaluation (plan 6.1 step 4: the adjuster reads it after its parent lock; at placement the
 * host takes `sampledAt()` as the placement time, so the TTL starts after the lock wait). Both ports expire when `work`
 * settles, whether it resolved or threw; a feature that kept a reference cannot use it later.
 */
export async function withAdjusterContext<T>(
  db: DbExecutor,
  options: AdjusterContextOptions,
  work: (evaluation: AdjusterEvaluation) => Promise<T>,
): Promise<T> {
  const read = createTransactionReadPort(db);
  const usage = createDiscountUsagePort(db);
  let sampled: Date | undefined;
  const context: PriceAdjusterContext = Object.freeze({
    purpose: options.purpose,
    read: read.port,
    usage: usage.port,
    now: (): Date => {
      sampled ??= options.clock.now();
      return new Date(sampled.getTime());
    },
  });
  try {
    return await work({
      context,
      sampledAt: () => (sampled === undefined ? undefined : new Date(sampled.getTime())),
    });
  } finally {
    read.expire();
    usage.expire();
  }
}
