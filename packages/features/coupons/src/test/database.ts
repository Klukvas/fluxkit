import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

/*
 * TEST ONLY: a scratch database per spec file, so the coupons specs never touch the shared `_test` database the API suite
 * uses (and run in parallel with it). The core migrations are read from disk (never imported): the specs prove the
 * coupons migration leaves the core alone and that catalog rows named as targets stay deletable. Then the coupons journal
 * is applied the way `pnpm db:migrate` applies a feature's (ADR 0049: its own migrations table in the `drizzle` schema).
 */

/** The core journal, applied first (the API's `apps/api/drizzle`). */
const CORE_MIGRATIONS = fileURLToPath(new URL("../../../../../apps/api/drizzle", import.meta.url));

/** The coupons journal. */
export const COUPONS_MIGRATIONS = fileURLToPath(new URL("../../drizzle", import.meta.url));

/** The hand-written down migration of `0000_coupons`. */
export const COUPONS_DOWN_SQL = fileURLToPath(
  new URL("../../drizzle/0000_coupons.down.sql", import.meta.url),
);

export const COUPONS_MIGRATIONS_TABLE = "__drizzle_migrations_feature_coupons";
export const MIGRATIONS_SCHEMA = "drizzle";

/** `DATABASE_URL`, refused unless it names a database ending in `_test` (destructive tests, AGENTS.md section 3). */
export function requireTestDatabaseUrl(): string {
  const value = process.env["DATABASE_URL"];
  if (value === undefined || value === "") {
    throw new Error(
      "DATABASE_URL must be set for the coupons integration specs (README quick start).",
    );
  }
  const name = new URL(value).pathname.replace(/^\//, "");
  if (!name.endsWith("_test")) {
    throw new Error(
      `Refusing to run destructive specs against "${name}": the name must end in _test.`,
    );
  }
  return value;
}

export interface ScratchDatabase {
  readonly url: string;
  readonly pool: pg.Pool;
  /** Closes the pool and drops the database. */
  readonly drop: () => Promise<void>;
}

async function onServer(baseUrl: string, statement: string): Promise<void> {
  const client = new pg.Client({ connectionString: baseUrl });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

/**
 * Ends the pool and resolves once every client of it has closed its connection, so the forced `drop database` right
 * after it never terminates a backend a client is still closing (as the blog's helper explains).
 */
async function closePool(pool: pg.Pool): Promise<void> {
  let open = pool.totalCount;
  const allClosed = new Promise<void>((resolve) => {
    if (open === 0) resolve();
    pool.on("remove", () => {
      open -= 1;
      if (open === 0) resolve();
    });
  });
  await pool.end();
  await allClosed;
}

/** An empty database next to the `_test` one; its name ends in `_test` too. */
export async function createScratchDatabase(): Promise<ScratchDatabase> {
  const baseUrl = requireTestDatabaseUrl();
  const name = `fluxkit_coupons_${randomBytes(6).toString("hex")}_test`;
  const quoted = pg.escapeIdentifier(name);
  await onServer(baseUrl, `create database ${quoted}`);
  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: url.toString() });
  return {
    url: url.toString(),
    pool,
    drop: async () => {
      await closePool(pool);
      await onServer(baseUrl, `drop database if exists ${quoted} with (force)`);
    },
  };
}

export async function migrateCore(pool: pg.Pool): Promise<void> {
  await migrate(drizzle(pool), { migrationsFolder: CORE_MIGRATIONS });
}

export async function migrateCoupons(pool: pg.Pool): Promise<void> {
  await migrate(drizzle(pool), {
    migrationsFolder: COUPONS_MIGRATIONS,
    migrationsTable: COUPONS_MIGRATIONS_TABLE,
    migrationsSchema: MIGRATIONS_SCHEMA,
  });
}

/** A scratch database with the core and the coupons migrations applied. */
export async function createMigratedDatabase(): Promise<ScratchDatabase> {
  const database = await createScratchDatabase();
  try {
    await migrateCore(database.pool);
    await migrateCoupons(database.pool);
  } catch (error) {
    await database.drop();
    throw error;
  }
  return database;
}
