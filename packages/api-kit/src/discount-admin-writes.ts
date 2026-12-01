import type { DiscountTargetKind } from "./discount-targets.js";
import type { DiscountLimitFacts } from "./discount-usage.js";

/*
 * The admin write transaction of a discount feature (discounts plan 4.1 and 6.2, `docs/contracts/README.md`, "Pricing
 * extension points"; PR 3 decision (e)). The HOST owns the transaction: a feature never hands the host a transaction of
 * its own. Everything an admin write needs from core runs in that one transaction, on one connection.
 */

/** `@Inject(DISCOUNT_ADMIN_WRITES) writes: DiscountAdminWritesPort`. Provided by the API's pricing module (global). */
export const DISCOUNT_ADMIN_WRITES = Symbol("DISCOUNT_ADMIN_WRITES");

/**
 * What one admin write may do inside the host's transaction. Valid only until the `run` callback settles; a later call
 * rejects (a later use of `database` throws). Lock order (the placement's, plan 6.1 step 3): `lockTargets` for categories, then products, then variants,
 * then the feature's own definition key and row locks on `database`, then `limitFacts`. Never take a target lock after
 * a definition lock.
 */
export interface DiscountAdminWriteScope {
  /**
   * The host's open transaction, the same kind of handle as `FEATURE_DATABASE` (ADR 0049; typed loosely on purpose: a
   * feature declares it as `NodePgDatabase`). Only for the feature's OWN tables and its own definition locks
   * (`pg_advisory_xact_lock`, `SELECT ... FOR UPDATE`); core data comes through the two methods below. No begin, commit,
   * rollback or nested transaction: return from the callback to commit, throw to roll back. It expires with the scope:
   * once `run`'s callback has settled, any use of it (or of a query builder or promise it returned) throws.
   */
  readonly database: unknown;

  /**
   * Which of the target ids exist, with the placement's locks held until the transaction ends: `category` takes the
   * shared category-tree lock (a category write takes it exclusively), `product` and `variant` lock the existing rows
   * `FOR SHARE` in id order. At most `DISCOUNT_TARGETS_LOCK_MAX` ids; the answer is lower case, sorted, without
   * duplicates. Malformed input (an id that is not a UUID, an unknown kind, too many ids) rejects before any statement.
   */
  lockTargets(kind: DiscountTargetKind, ids: readonly string[]): Promise<readonly string[]>;

  /**
   * The use facts of a definition for a limit edit (`DiscountLimitFacts`, same meaning as `DISCOUNT_USAGE`), counted in
   * THIS transaction after the host's use lock of the definition (held until the transaction ends). Call it while you
   * hold the definition's row lock: a placement takes its definition lock before the use lock, so no new use commits
   * before your write does. Malformed ids reject before any statement.
   */
  limitFacts(source: string, definitionId: string): Promise<DiscountLimitFacts>;
}

export interface DiscountAdminWritesPort {
  /**
   * Opens one READ COMMITTED transaction, calls `work` with a scope bound to it, commits when `work` resolves and rolls
   * back (rethrowing the error unchanged) when it rejects.
   */
  run<T>(work: (scope: DiscountAdminWriteScope) => Promise<T>): Promise<T>;
}
