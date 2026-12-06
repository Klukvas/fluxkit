import { randomBytes } from "node:crypto";
import { Redis } from "ioredis";
import pg from "pg";
import type { TestProject } from "vitest/node";
import { requireTestDatabaseUrl } from "./env.js";
import { migrateForward } from "./migrate.js";

// Separate from migration, scheduler and event locks. Advisory locks are scoped to the connected database.
const API_TEST_RUN_LOCK_KEY = 7_426_005;
const TEST_SUFFIX = "_test";
const MAX_DATABASE_NAME_BYTES = 63;
const MAX_REDIS_DB = 15;
const REDIS_PROBE_TIMEOUT_MS = 5_000;

type RedisBase = { url: string; index: number };
type WorkerServices = {
  slots: number;
  /** One URL per slot, or undefined when DATABASE_URL is not set (specs that need it still fail through requireEnv). */
  databaseUrls: readonly string[] | undefined;
  redis: RedisBase | undefined;
};
type Cleanup = () => Promise<void>;

declare module "vitest" {
  interface ProvidedContext {
    apiTestWorkerServices: WorkerServices;
  }
}

function databaseName(url: URL): string {
  // Match node-postgres's path decoding, keeping URL escapes for reserved characters.
  const name = decodeURI(url.pathname.slice(1));
  if (
    !name.endsWith(TEST_SUFFIX) ||
    name.includes("\0") ||
    Buffer.byteLength(name) > MAX_DATABASE_NAME_BYTES
  ) {
    throw new Error("API test database names must end in _test and fit in 63 bytes without NULs.");
  }
  return name;
}

function derivedDatabase(base: URL, suffix: string): { name: string; url: string } {
  const url = new URL(base);
  url.pathname = `${base.pathname.slice(0, -TEST_SUFFIX.length)}${suffix}${TEST_SUFFIX}`;
  return { name: databaseName(url), url: url.href };
}

function redisBase(maxWorkers: number): RedisBase | undefined {
  const rawUrl = process.env.REDIS_URL;
  if (rawUrl === undefined || rawUrl === "") return undefined;
  const url = URL.parse(rawUrl);
  if (
    url === null ||
    (url.protocol !== "redis:" && url.protocol !== "rediss:") ||
    url.hostname === "" ||
    url.searchParams.has("db") ||
    url.searchParams.has("path") ||
    !/^(?:\/\d*)?$/.test(url.pathname)
  ) {
    throw new Error(
      "API tests need a redis:// or rediss:// REDIS_URL with at most one DB selector, in its path.",
    );
  }
  const index = Number(url.pathname.slice(1));
  if (!Number.isSafeInteger(index) || index + maxWorkers > MAX_REDIS_DB) {
    throw new Error(
      `API test Redis DB range exceeds 0–15 with ${String(maxWorkers)} workers. Use a lower REDIS_URL DB or fewer workers.`,
    );
  }
  return { url: url.href, index };
}

/**
 * ioredis only emits an error when its handshake SELECT is refused and then carries on in DB 0, so a server configured with
 * fewer databases would silently put every worker in one. An explicit, acknowledged SELECT of the highest slot fails loudly.
 */
async function assertRedisDatabaseExists(redis: RedisBase, highest: number): Promise<void> {
  // Global setup has no hook timeout: bound the connect and the SELECT so a server that stops answering fails the run.
  const probe = new Redis(redis.url, {
    lazyConnect: true,
    maxRetriesPerRequest: 0,
    connectTimeout: REDIS_PROBE_TIMEOUT_MS,
    commandTimeout: REDIS_PROBE_TIMEOUT_MS,
  });
  probe.on("error", () => undefined); // the awaited commands below report the failure
  try {
    await probe.connect();
    await probe.select(highest);
  } catch (error) {
    throw new Error(`API tests need Redis logical DB ${String(highest)} (one per worker).`, {
      cause: error,
    });
  } finally {
    probe.disconnect();
  }
}

/** One database per worker, cloned from a private template migrated once; the returned cleanup drops what was created. */
async function provisionDatabases(
  maxWorkers: number,
): Promise<{ databaseUrls: string[]; cleanup: Cleanup }> {
  const base = new URL(requireTestDatabaseUrl());
  const baseName = databaseName(base);
  const template = derivedDatabase(base, `_tpl_${randomBytes(4).toString("hex")}`);
  const workers = Array.from({ length: maxWorkers }, (_, index) =>
    derivedDatabase(base, `_w${String(index + 1)}`),
  );
  const client = new pg.Client({ connectionString: base.href });
  // Losing this session releases the run lock, so another run could recreate these worker databases under our workers: stop
  // this run at once. The databases it leaves behind are dropped by the next run's setup (exact names only).
  client.on("error", (error) => {
    console.error("API test run lock connection lost; aborting the run.", error);
    process.exit(1);
  });
  const created = new Set<string>();
  let locked = false;
  const drop = async (name: string): Promise<void> => {
    await client.query(`drop database if exists ${pg.escapeIdentifier(name)} with (force)`);
    created.delete(name);
  };
  const cleanup: Cleanup = async () => {
    const errors: unknown[] = [];
    const attempt = async (work: () => Promise<unknown>): Promise<void> => {
      try {
        await work();
      } catch (error) {
        errors.push(error);
      }
    };
    for (const name of created) await attempt(() => drop(name));
    if (locked) {
      await attempt(() => client.query("select pg_advisory_unlock($1)", [API_TEST_RUN_LOCK_KEY]));
    }
    await attempt(() => client.end());
    if (errors.length > 0) throw new AggregateError(errors, "API test database cleanup failed");
  };

  try {
    await client.connect();
    const actual = await client.query<{ name: string }>("select current_database() as name");
    if (actual.rows[0]?.name !== baseName) {
      throw new Error("DATABASE_URL path does not match the connected API test database.");
    }
    const lock = await client.query<{ locked: boolean }>(
      "select pg_try_advisory_lock($1) as locked",
      [API_TEST_RUN_LOCK_KEY],
    );
    locked = lock.rows[0]?.locked === true;
    if (!locked) throw new Error(`Another API test run holds the lock for database "${baseName}".`);

    const templateId = pg.escapeIdentifier(template.name);
    await client.query(`create database ${templateId} template template0`);
    created.add(template.name);
    // migrateForward ends its pool before returning; CREATE DATABASE ... TEMPLATE waits up to 5 s for closing sessions.
    await migrateForward(template.url);
    for (const worker of workers) {
      await drop(worker.name);
      await client.query(
        `create database ${pg.escapeIdentifier(worker.name)} template ${templateId}`,
      );
      created.add(worker.name);
    }
    await drop(template.name);
  } catch (error) {
    try {
      await cleanup();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "API test setup and cleanup failed", {
        cause: cleanupError,
      });
    }
    throw error;
  }
  return { databaseUrls: workers.map(({ url }) => url), cleanup };
}

export default async function setup(project: TestProject): Promise<Cleanup> {
  const { maxWorkers } = project.config;
  if (!Number.isSafeInteger(maxWorkers) || maxWorkers < 1) {
    throw new Error("API tests require a positive integer maxWorkers.");
  }
  const redis = redisBase(maxWorkers);
  if (redis !== undefined) await assertRedisDatabaseExists(redis, redis.index + maxWorkers);
  // Without DATABASE_URL, specs that need Postgres fail through requireEnv as before; the others still run.
  const databaseUrl = process.env.DATABASE_URL;
  const provisioned =
    databaseUrl === undefined || databaseUrl === ""
      ? undefined
      : await provisionDatabases(maxWorkers);
  project.provide("apiTestWorkerServices", {
    slots: maxWorkers,
    databaseUrls: provisioned?.databaseUrls,
    redis,
  });
  return provisioned?.cleanup ?? (async () => undefined);
}
