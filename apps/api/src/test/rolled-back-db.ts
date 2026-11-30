import { drizzle } from "drizzle-orm/node-postgres";
import type pg from "pg";
import type { Transaction } from "../common/transaction.js";
import * as schema from "../database/schema/index.js";

type Isolation = "read committed" | "repeatable read";

/** Thrown inside the Drizzle transaction callback to roll it back; never escapes the helpers below. */
class RollBack extends Error {
  constructor() {
    super("TEST ONLY: roll the transaction back");
  }
}

/**
 * TEST ONLY: runs `work` on one connection inside a Drizzle transaction that is always rolled back, with a raw client
 * (row fixtures) and the transaction handle (the code under test). Both run on the same connection, so they see each
 * other's writes; nothing survives, which matters for rows that can never be deleted (`order_discount`). The handle is a
 * real `Transaction`, so code that refuses the pool (the discount use lock) accepts it.
 */
export async function inRolledBackConnection<T>(
  pool: pg.Pool,
  work: (client: pg.PoolClient, db: Transaction) => Promise<T>,
  isolation: Isolation = "read committed",
): Promise<T> {
  const client = await pool.connect();
  let result: { value: T } | undefined;
  try {
    await drizzle(client, { schema }).transaction(
      async (transaction) => {
        result = { value: await work(client, transaction) };
        throw new RollBack();
      },
      { isolationLevel: isolation },
    );
  } catch (error) {
    if (!(error instanceof RollBack)) {
      throw error;
    }
  } finally {
    client.release();
  }
  if (result === undefined) {
    throw new Error("Test helper bug: the rolled-back work produced no result");
  }
  return result.value;
}

/** An open transaction a test ends when it chooses (two placements racing for one lock). */
export interface HeldTransaction {
  readonly transaction: Transaction;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

/**
 * TEST ONLY: opens a Drizzle transaction on `client` and hands it out while it stays open; `commit` or `rollback` ends it
 * (a second call does nothing). The caller releases the client afterwards.
 */
export async function holdTransaction(
  client: pg.PoolClient,
  isolation: Isolation = "read committed",
): Promise<HeldTransaction> {
  let finish: (commit: boolean) => void = () => undefined;
  const decided = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  let opened: (transaction: Transaction) => void = () => undefined;
  const handle = new Promise<Transaction>((resolve) => {
    opened = resolve;
  });
  const ended = drizzle(client, { schema })
    .transaction(
      async (transaction) => {
        opened(transaction);
        if (!(await decided)) {
          throw new RollBack();
        }
      },
      { isolationLevel: isolation },
    )
    .catch((error: unknown) => {
      if (!(error instanceof RollBack)) {
        throw error;
      }
    });
  const transaction = await Promise.race([
    handle,
    ended.then(() => {
      throw new Error("Test helper bug: the held transaction ended before it opened");
    }),
  ]);
  const end = async (commit: boolean): Promise<void> => {
    finish(commit);
    await ended;
  };
  return Object.freeze({
    transaction,
    commit: () => end(true),
    rollback: () => end(false),
  });
}
