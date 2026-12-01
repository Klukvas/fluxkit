/*
 * Use facts of discount definitions, from core order history (discounts plan 4.1 and 6.2, `docs/contracts/README.md`,
 * "Pricing extension points"). The host counts uses and checks limits itself during pricing and checkout; a feature
 * needs these facts when an admin edits a definition's limits, through `DISCOUNT_ADMIN_WRITES` (`scope.limitFacts`).
 * The port returns no customer ids.
 */

/**
 * `@Inject(DISCOUNT_USAGE) usage: DiscountUsageReader`. Provided by the API's pricing module (global).
 *
 * @deprecated Since discounts PR 3 (2026-12-01). Use `DISCOUNT_ADMIN_WRITES` and `limitFacts` of its `run(...)` scope:
 * the same facts in the admin write's own transaction, without a second pool connection. Kept for compatibility; removed
 * only in a major release (`docs/contracts/README.md`, "Pricing extension points").
 */
export const DISCOUNT_USAGE = Symbol("DISCOUNT_USAGE");

/** What an admin limit edit needs: uses so far, and the most uses by any one customer (`scope.limitFacts`). */
export interface DiscountLimitFacts {
  readonly totalUses: number;
  readonly maxUsesByOneCustomer: number;
}

/**
 * @deprecated With `DISCOUNT_USAGE`: use `limitFacts` of the `DISCOUNT_ADMIN_WRITES` scope.
 *
 * One use is one committed order discount snapshot of the definition whose order is not an unpaid cancellation or
 * expiry (owner answer 1A: `NOT (status IN ('cancelled','expired') AND paid_at IS NULL)`). Paid cancellations and
 * refunds keep their use; guests count toward `totalUses` only.
 *
 * `limitFacts` runs on its OWN connection (a second pool connection while your admin transaction holds one; it waits at
 * most 5 s for it, then rejects with a clear error), in a short READ COMMITTED transaction of the host that takes the
 * host's use lock of the definition before it counts (the lock a placement takes before its count and insert). A caller that
 * still uses it must hold the definition's parent row lock in its admin transaction: every placement takes that parent lock before counting and
 * inserting, so no new use can commit while the edit holds it, and the facts cannot grow before the edit commits. A
 * concurrent release (an unpaid cancellation or expiry) can only make them smaller, which makes the limit check
 * conservative, never wrong. Malformed ids reject before any statement.
 */
export interface DiscountUsageReader {
  limitFacts(source: string, definitionId: string): Promise<DiscountLimitFacts>;
}
