import { is } from "drizzle-orm";
import { PgTransaction } from "drizzle-orm/pg-core";
import type { Database } from "../database/database.module.js";

/** The handle passed to a transaction callback; has the same query builder as the database. */
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** What repositories accept: the pool-backed database or an open transaction. */
export type DbExecutor = Database | Transaction;

/**
 * Whether `db` is an open Drizzle transaction rather than the pool. For code whose correctness needs one connection for
 * several statements (a transaction-scoped lock, an isolation check): on the pool each statement runs on its own.
 */
export function isTransaction(db: DbExecutor): db is Transaction {
  return is(db, PgTransaction);
}

/**
 * Runs `work` in one database transaction: commit when it resolves, rollback when it throws (the error is
 * rethrown unchanged). Use it for every write that touches more than one row, and run read-modify-write rules
 * from core INSIDE it. A failed statement aborts the transaction, so unique-violation retries wrap the whole call.
 */
export async function withTransaction<T>(
  database: Database,
  work: (transaction: Transaction) => Promise<T>,
  config?: TransactionConfig,
): Promise<T> {
  return database.transaction(work, config);
}

/** The options of `withTransaction`: an explicit isolation level instead of the database default. */
export type TransactionConfig = Parameters<Database["transaction"]>[1];
