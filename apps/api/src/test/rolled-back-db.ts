import { drizzle } from "drizzle-orm/node-postgres";
import type pg from "pg";
import type { Database } from "../database/database.module.js";
import * as schema from "../database/schema/index.js";

/**
 * TEST ONLY: runs `work` on one connection inside a transaction that is always rolled back, with a raw client (row
 * fixtures) and a Drizzle executor bound to the same connection (the code under test). Both see each other's writes;
 * nothing survives, which matters for rows that can never be deleted (`order_discount`).
 */
export async function inRolledBackConnection<T>(
  pool: pg.Pool,
  work: (client: pg.PoolClient, db: Database) => Promise<T>,
  isolation: "read committed" | "repeatable read" = "read committed",
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(`begin isolation level ${isolation}`);
    return await work(client, drizzle(client, { schema }));
  } finally {
    await client.query("rollback");
    client.release();
  }
}
