import { drizzle } from "drizzle-orm/node-postgres";
import type { DiscountLimitFacts, DiscountUsageReader } from "@fluxkit/api-kit";
import type pg from "pg";
import { DB_CONNECTION_TIMEOUT_MS } from "../database/database.module.js";
import * as schema from "../database/schema/index.js";
import { checkDefinition, limitFactsOf, serializeDiscountUses } from "./discount-usage.port.js";

export interface DiscountUsageReaderOptions {
  /** The longest wait for the reader's own connection (default: the pool's 5 s connection timeout). */
  readonly acquireTimeoutMs?: number;
}

/**
 * A connection of its own within `timeoutMs`, else a clear error. The pool's own wait is not relied on (a pool may have
 * none); an acquire that loses the race gives its connection straight back when it arrives.
 */
async function acquire(pool: pg.Pool, timeoutMs: number): Promise<pg.PoolClient> {
  const pending = pool.connect();
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  const winner = await Promise.race([pending, timedOut]).finally(() => clearTimeout(timer));
  if (winner !== "timeout") {
    return winner;
  }
  pending.then(
    (late) => late.release(),
    // The caller already has the timeout error; a late failure holds no connection, so nothing is left to release.
    () => undefined,
  );
  throw new Error(
    `DISCOUNT_USAGE got no database connection within ${String(timeoutMs)} ms: it needs a second pool connection ` +
      "while the caller's admin transaction holds one (pool exhausted?)",
  );
}

/**
 * The public `DISCOUNT_USAGE` reader (API kit) for a feature's admin limit edit: each call takes a SECOND pool connection
 * of its own (bounded wait, `acquireTimeoutMs`) while the caller's admin transaction holds one, opens a short READ
 * COMMITTED transaction there, takes the definition's use lock, reads both facts in one statement and commits. The
 * caller's admin transaction holds the definition's parent lock, and every placement takes that parent lock before its
 * count and insert, so no new use commits between this read and the edit's commit; a concurrent release can only lower
 * the facts (a conservative check).
 */
export function createDiscountUsageReader(
  pool: pg.Pool,
  options: DiscountUsageReaderOptions = {},
): DiscountUsageReader {
  const timeoutMs = options.acquireTimeoutMs ?? DB_CONNECTION_TIMEOUT_MS;
  return Object.freeze({
    async limitFacts(source: string, definitionId: string): Promise<DiscountLimitFacts> {
      checkDefinition(source, definitionId);
      const client = await acquire(pool, timeoutMs);
      try {
        return await drizzle(client, { schema }).transaction(
          async (transaction) => {
            await serializeDiscountUses(transaction, source, definitionId);
            return limitFactsOf(transaction, source, definitionId);
          },
          { isolationLevel: "read committed" },
        );
      } finally {
        client.release();
      }
    },
  });
}
