/*
 * Read-only use counts of discount definitions, from core order history (discounts plan 4.1 and 6.2,
 * `docs/contracts/README.md`, "Pricing extension points"). The host binds an instance to its current transaction; a
 * feature never passes a database handle in and never sees customer ids.
 */

/** Which uses to count. `customerId` narrows the count to the orders of one customer (per-customer limits). */
export interface DiscountUsageQuery {
  readonly source: string;
  readonly definitionId: string;
  readonly customerId?: string | undefined;
}

/** What an admin limit edit needs: uses so far, and the most uses by any one customer. */
export interface DiscountLimitFacts {
  readonly totalUses: number;
  readonly maxUsesByOneCustomer: number;
}

/**
 * One use is one committed order discount snapshot of the definition whose order is not an unpaid cancellation or
 * expiry (owner answer 1A: `NOT (status IN ('cancelled','expired') AND paid_at IS NULL)`). Paid cancellations and
 * refunds keep their use. Each call is one separate statement in the host's transaction (READ COMMITTED at placement),
 * so a count taken after the feature's parent lock sees every use committed before the lock was granted.
 */
export interface DiscountUsagePort {
  count(query: DiscountUsageQuery): Promise<number>;
  limitFacts(source: string, definitionId: string): Promise<DiscountLimitFacts>;
}
