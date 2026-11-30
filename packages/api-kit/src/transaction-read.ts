/*
 * The caller-owned transaction read contract (discounts plan 4.1, `docs/contracts/README.md`, "Pricing extension
 * points"). ORM-neutral on purpose: no Drizzle type, no database handle and no transaction control leave the API. The
 * host creates one port per evaluation, bound to the connection and transaction it already holds, and expires it when
 * that evaluation ends.
 */

/** A value bound to a statement placeholder. Never interpolated into the statement text. */
export type TransactionReadParameter = string | number | boolean | null | readonly string[];

/** One result row as the driver returns it (column name -> value). Decode and validate it in the feature. */
export type TransactionReadRow = Readonly<Record<string, unknown>>;

/**
 * Reads, and row-locking reads, inside the host's current transaction. Use it as a tagged template:
 *
 * ```ts
 * const rows = await context.read.query`select id, revision from coupon where code = ${code} for update`;
 * ```
 *
 * Each `${...}` becomes a bound parameter, so the statement text is always the literal of the feature's source code.
 *
 * This is a convention for trusted feature code shipped with the template, not a guarantee and not a sandbox for
 * untrusted SQL. The host refuses, before the database sees it:
 * - a call that is not a real tagged-template literal (a frozen strings array with `raw`);
 * - a statement that does not start with `SELECT` (`SELECT ... FOR UPDATE` / `FOR SHARE` are allowed), `;`, and line or
 *   block comments;
 * - `INTO` anywhere in the literal text (`SELECT ... INTO` creates a table);
 * - session advisory locks and unlocks (`pg_advisory_lock`, `pg_try_advisory_lock`, their `_shared` forms,
 *   `pg_advisory_unlock*`), which outlive the transaction on a pooled connection; use the `pg_advisory_xact_lock` forms;
 * - parameters other than strings, finite numbers, booleans, `null` or arrays of strings.
 * Forbidden by the contract but not detectable by the host: `FOR UPDATE` / `FOR SHARE` on core tables, and functions with
 * side effects such as `nextval`, `setval` and `set_config`. Address the feature's own tables only; core data comes
 * through dedicated ports (`limitFacts` of the `DISCOUNT_ADMIN_WRITES` scope for use facts).
 * There is no begin, commit, rollback, savepoint or handle: a lock taken here lasts until the host's transaction ends.
 * The port expires when the call it was given to returns; a later `query` rejects.
 */
export interface TransactionReadPort {
  query(
    statement: TemplateStringsArray,
    ...parameters: readonly TransactionReadParameter[]
  ): Promise<readonly TransactionReadRow[]>;
}
