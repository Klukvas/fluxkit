import { readFile } from "node:fs/promises";
import {
  ProblemException,
  type DiscountAdminWriteScope,
  type DiscountAdminWritesPort,
  type DiscountTargetsPort,
} from "@fluxkit/api-kit";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type pg from "pg";
import { AdminCouponsService } from "./admin-coupons.service.js";
import { createCouponSchema } from "./admin-schemas.js";
import { normalizeCouponCode } from "./code.js";
import { CouponRepository } from "./coupon.repository.js";

/*
 * The coupons demo seed command (discounts plan 13, "Demo seed decision"; `pnpm --filter @fluxkit/feature-coupons seed` after
 * a build): one INACTIVE whole-order 10 % code `DEMO10`, created through the admin create path (the same request schema,
 * definition rules and writer as `POST /admin/coupons`). Feature-owned, so it disappears with the feature; the root seed
 * runners stay feature-free. Refuses, before it connects: the flag off, `NODE_ENV=production` and a database name outside
 * the demo suffixes. Refuses, before it writes: the coupon migrations not applied. An existing `DEMO10` (edited, activated
 * or deleted) is never touched.
 */

export const DEMO_COUPON_CODE = "DEMO10";

/** The admin create request of the demo code: 10 % off the whole order, no minimum, no limit, sale items excluded. */
const DEMO_COUPON_REQUEST = Object.freeze({
  code: DEMO_COUPON_CODE,
  type: "percentage",
  basisPoints: 1000,
  scope: "order",
});

/** The database name suffixes the demo seed accepts (the same as the root seed runner's). */
const SEEDABLE_DATABASE_SUFFIXES = ["_test", "_dev", "_demo", "_local"] as const;

/** The coupons migrations journal next to the package's `dist/` (and `src/`). */
const JOURNAL_URL = new URL("../drizzle/meta/_journal.json", import.meta.url);
const MIGRATIONS_TABLE = "drizzle.__drizzle_migrations_feature_coupons";

const CONNECTION_TIMEOUT_MS = 5_000;

/** The variables the command reads (a subset of the process environment). */
export type SeedEnvironment = Readonly<Record<string, string | undefined>>;

export interface SeedOutcome {
  readonly code: string;
  readonly status: "created" | "existing";
}

/** A guard of the command refused: nothing was connected to or written. */
export class SeedRefused extends Error {
  constructor(reasons: readonly string[]) {
    super(`Refusing to seed the coupons demo: ${reasons.join(" ")}`);
    this.name = "SeedRefused";
  }
}

function isCouponsEnabled(raw: string | undefined): boolean {
  return (raw ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .includes("coupons");
}

function databaseNameOf(url: string): string | undefined {
  try {
    const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
    return name === "" ? undefined : name;
  } catch {
    // An unparsable URL has no name; the refusal below says so.
    return undefined;
  }
}

/** Every reason the environment refuses the demo seed (empty: allowed). Reads nothing but `env`. */
export function seedRefusals(env: SeedEnvironment): string[] {
  const reasons: string[] = [];
  if (!isCouponsEnabled(env["FEATURES_ENABLED"])) {
    reasons.push(
      "FEATURES_ENABLED does not include coupons (enable the feature and run `pnpm db:migrate` first).",
    );
  }
  if ((env["NODE_ENV"] ?? "").trim().toLowerCase() === "production") {
    reasons.push('NODE_ENV is "production": demo data does not belong in a production database.');
  }
  const url = env["DATABASE_URL"];
  if (url === undefined || url.trim() === "") {
    reasons.push("DATABASE_URL is not set.");
  } else {
    const name = databaseNameOf(url);
    if (
      name === undefined ||
      !SEEDABLE_DATABASE_SUFFIXES.some((suffix) => name.toLowerCase().endsWith(suffix))
    ) {
      reasons.push(
        `The database name ${name === undefined ? "could not be read from DATABASE_URL" : `"${name}"`} does not end in _test, _dev, _demo or _local.`,
      );
    }
  }
  return reasons;
}

/** The journal's migrations the database has not applied (by `created_at`, as drizzle records them); an error if it is ahead. */
async function pendingMigrations(client: pg.Client): Promise<string[]> {
  const journal = JSON.parse(await readFile(JOURNAL_URL, "utf8")) as {
    entries: { tag: string; when: number }[];
  };
  const present = await client.query<{ present: boolean }>(
    `select to_regclass('${MIGRATIONS_TABLE}') is not null as present`,
  );
  const applied = new Set<string>();
  if (present.rows[0]?.present === true) {
    const rows = await client.query<{ created_at: string }>(
      `select created_at::text as created_at from ${MIGRATIONS_TABLE}`,
    );
    for (const row of rows.rows) applied.add(row.created_at);
  }
  const known = new Set(journal.entries.map((entry) => String(entry.when)));
  const ahead = [...applied].filter((when) => !known.has(when));
  if (ahead.length > 0) {
    throw new Error(
      "The database has coupons migrations newer than this code; deploy the matching release first.",
    );
  }
  return journal.entries.filter((entry) => !applied.has(String(entry.when))).map((e) => e.tag);
}

/** The admin write port without the API: one READ COMMITTED transaction on the seed's own connection. */
function standaloneWrites(db: NodePgDatabase): DiscountAdminWritesPort {
  const notInTheSeed = () =>
    Promise.reject(
      new Error("The demo seed writes a whole-order coupon only: no catalog target, no use limit"),
    );
  return Object.freeze({
    run: <T>(work: (scope: DiscountAdminWriteScope) => Promise<T>) =>
      db.transaction(
        (tx) =>
          work(
            Object.freeze({ database: tx, lockTargets: notInTheSeed, limitFacts: notInTheSeed }),
          ),
        { isolationLevel: "read committed" },
      ),
  });
}

/** A target read the order-scoped demo code never needs. */
const NO_CATALOG: DiscountTargetsPort = Object.freeze({
  findExisting: () =>
    Promise.reject(new Error("The demo seed reads no catalog target (DEMO10 is whole-order)")),
});

/**
 * `DEMO10` through the admin create path, unless a coupon with that normalized code exists (live or deleted: codes are
 * reserved for ever), which is then left exactly as it is. A concurrent run that wins the insert is "existing" too.
 */
export async function seedDemoCoupon(db: NodePgDatabase): Promise<SeedOutcome> {
  const repository = new CouponRepository(db);
  const body = createCouponSchema.parse(DEMO_COUPON_REQUEST);
  const code = normalizeCouponCode(body.code);
  if (code === null) throw new Error("The demo coupon code is not a coupon code");
  if (await repository.codeExists(code)) return { code, status: "existing" };
  const admin = new AdminCouponsService(repository, standaloneWrites(db), NO_CATALOG);
  try {
    await admin.create(body);
  } catch (error) {
    if (error instanceof ProblemException && error.code === "conflict") {
      return { code, status: "existing" };
    }
    throw error;
  }
  return { code, status: "created" };
}

/** The whole command: guards, its own connection, the migration check, the seed, the connection closed. */
export async function runCouponsSeed(env: SeedEnvironment): Promise<SeedOutcome> {
  const reasons = seedRefusals(env);
  if (reasons.length > 0) throw new SeedRefused(reasons);
  // Loaded only after the guards: a production image (devDependencies pruned, so no `pg` for this package) refuses before
  // it needs the driver.
  const { default: pgDriver } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const client = new pgDriver.Client({
    connectionString: env["DATABASE_URL"],
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
  });
  await client.connect();
  try {
    const pending = await pendingMigrations(client);
    if (pending.length > 0) {
      throw new SeedRefused([
        `The coupons migrations are not applied: ${pending.join(", ")}. Run \`pnpm db:migrate\` with FEATURES_ENABLED including coupons.`,
      ]);
    }
    return await seedDemoCoupon(drizzle(client));
  } finally {
    await client.end();
  }
}
