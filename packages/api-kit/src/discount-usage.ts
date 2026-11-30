/*
 * Use facts of discount definitions, from core order history (discounts plan 4.1 and 6.2, `docs/contracts/README.md`,
 * "Pricing extension points"). The host counts uses and checks limits itself during pricing and checkout; a feature only
 * needs these facts when an admin edits a definition's limits. The port returns no customer ids.
 */

/** `@Inject(DISCOUNT_USAGE) usage: DiscountUsageReader`. Provided by the API's pricing module (global). */
export const DISCOUNT_USAGE = Symbol("DISCOUNT_USAGE");

/** What an admin limit edit needs: uses so far, and the most uses by any one customer. */
export interface DiscountLimitFacts {
  readonly totalUses: number;
  readonly maxUsesByOneCustomer: number;
}

/**
 * One use is one committed order discount snapshot of the definition whose order is not an unpaid cancellation or
 * expiry (owner answer 1A: `NOT (status IN ('cancelled','expired') AND paid_at IS NULL)`). Paid cancellations and
 * refunds keep their use; guests count toward `totalUses` only.
 *
 * `limitFacts` runs on its OWN connection (a second pool connection while your admin transaction holds one; it waits at
 * most 5 s for it, then rejects with a clear error), in a short READ COMMITTED transaction of the host that takes the
 * host's use lock of the definition before it counts (the lock a placement takes before its count and insert). Call it while your
 * admin transaction holds the definition's parent row lock: every placement takes that parent lock before counting and
 * inserting, so no new use can commit while the edit holds it, and the facts cannot grow before the edit commits. A
 * concurrent release (an unpaid cancellation or expiry) can only make them smaller, which makes the limit check
 * conservative, never wrong. Malformed ids reject before any statement.
 */
export interface DiscountUsageReader {
  limitFacts(source: string, definitionId: string): Promise<DiscountLimitFacts>;
}
