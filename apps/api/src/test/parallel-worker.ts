import { inject } from "vitest";

const { slots, databaseUrls, redis } = inject("apiTestWorkerServices");
const poolId = process.env.VITEST_POOL_ID;
const slot = Number(poolId);
if (poolId === undefined || !/^\d+$/.test(poolId) || slot < 1 || slot > slots) {
  throw new Error(`VITEST_POOL_ID must be an integer in 1..${String(slots)}.`);
}

// Module-scope clients and child processes must see these before the spec is imported. Derived from the provided values
// (never from the current env), so running this again for the next spec file in the same worker changes nothing.
const databaseUrl = databaseUrls?.[slot - 1];
if (databaseUrl !== undefined) {
  process.env.DATABASE_URL = databaseUrl;
}
if (redis !== undefined) {
  const url = new URL(redis.url);
  url.pathname = `/${String(redis.index + slot)}`;
  process.env.REDIS_URL = url.href;
}
