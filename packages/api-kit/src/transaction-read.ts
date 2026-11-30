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
 * Rules (the host refuses a statement that breaks one, before it reaches the database):
 * - one statement that starts with `SELECT` (`SELECT ... FOR UPDATE` / `FOR SHARE` included); no `;`;
 * - parameters are strings, finite numbers, booleans, `null` or arrays of strings;
 * - only the feature's own tables; core data comes through dedicated ports (`DISCOUNT_USAGE` for use facts).
 * There is no begin, commit, rollback, savepoint or handle: a lock taken here lasts until the host's transaction ends.
 * The port expires when the call it was given to returns; a later `query` rejects. This is a trusted extension contract
 * for feature packages shipped with the template, not a sandbox for untrusted SQL.
 */
export interface TransactionReadPort {
  query(
    statement: TemplateStringsArray,
    ...parameters: readonly TransactionReadParameter[]
  ): Promise<readonly TransactionReadRow[]>;
}
