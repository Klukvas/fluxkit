import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunningApp } from "./app.js";
import {
  adoptInvoices,
  expectDiscountHistory,
  startHistoryApp,
  type DiscountHistoryManifest,
} from "./discount-history.js";
import { requireTestDatabaseUrl } from "./env.js";
import { http } from "./http.js";
import { Shopper } from "./shopper.js";

/** The manifest a discount feature's historical fixture wrote (the `deleted` matrix mode sets the path). */
function readManifest(): DiscountHistoryManifest {
  const path = process.env["DISCOUNT_HISTORY_MANIFEST"];
  if (path === undefined || path === "") {
    throw new Error(
      "DISCOUNT_HISTORY_MANIFEST must name the manifest of the historical fixture (scripts/feature-matrix.sh deleted)",
    );
  }
  const manifest = JSON.parse(readFileSync(path, "utf8")) as DiscountHistoryManifest;
  if (manifest.version !== 2 || manifest.orders.length === 0) {
    throw new Error("The discounted history manifest is not version 2 or holds no order");
  }
  if (!new URL(manifest.databaseUrl).pathname.endsWith("_test")) {
    throw new Error("The discounted history database must be a disposable _test database");
  }
  return manifest;
}

/** The feature's tables that still exist, and the rows its migrations table still holds (0 when the table is gone). */
async function leftOfFeature(pool: pg.Pool, removed: DiscountHistoryManifest["removedFeature"]) {
  const tables = await pool.query<{ name: string }>(
    "select name from unnest($1::text[]) as t(name) where to_regclass('public.' || quote_ident(name)) is not null",
    [removed.tables],
  );
  const [schema, table] = removed.migrationsTable.split(".");
  if (schema === undefined || table === undefined) {
    throw new Error("The manifest's migrationsTable must be schema.table");
  }
  const journal = await pool.query<{ exists: boolean }>(
    "select to_regclass(quote_ident($1) || '.' || quote_ident($2)) is not null as exists",
    [schema, table],
  );
  let journalRows = 0;
  if (journal.rows[0]?.exists === true) {
    const counted = await pool.query<{ count: number }>(
      `select count(*)::int as count from ${pg.escapeIdentifier(schema)}.${pg.escapeIdentifier(table)}`,
    );
    journalRows = counted.rows[0]?.count ?? -1;
  }
  return { tables: tables.rows.map((row) => row.name), journalRows };
}

/*
 * TEST ONLY, CORE (never imports a feature): discounted order history read by a build WITHOUT the discount feature (its
 * package and folders deleted by the `deleted` matrix mode), on the database the feature's historical fixture kept,
 * AFTER the feature's down script ran on it (its README's removal step 2): the feature's tables are gone and its
 * migrations table records nothing; identity of the rows, guest, account and admin history, the order mail, the data
 * export and the exact replay survive; refunds are capped by the DISCOUNTED paid amount (what is left plus one is
 * refused, exactly the remainder is accepted and `payment.refunded_amount` reaches the discounted total); no route of the
 * feature answers. Drops the kept database at the end.
 */
describe("discounted order history with the discount feature deleted from the build", () => {
  const manifest = readManifest();
  const pool = new pg.Pool({ connectionString: manifest.databaseUrl });
  let running: RunningApp | undefined;

  beforeAll(async () => {
    running = await startHistoryApp(manifest.databaseUrl, manifest.adminUserId);
    adoptInvoices(running, manifest.invoices);
  });
  afterAll(async () => {
    await running?.app.close();
    await pool.end();
    const admin = new pg.Client({ connectionString: requireTestDatabaseUrl() });
    await admin.connect();
    try {
      const name = new URL(manifest.databaseUrl).pathname.replace(/^\//, "");
      await admin.query(`drop database if exists ${admin.escapeIdentifier(name)} with (force)`);
    } finally {
      await admin.end();
    }
  });

  it("the feature's down script ran: its tables are gone and its migrations table records nothing", async () => {
    expect(await leftOfFeature(pool, manifest.removedFeature)).toEqual({
      tables: [],
      journalRows: 0,
    });
  });

  it("reads, mails, exports, replays and refunds every historical order up to its discounted total; no discount route answers", async () => {
    if (running === undefined) throw new Error("Test setup bug: no app");
    expect((await http(running.baseUrl, "GET", "/admin/coupons")).status).toBe(404);
    const store = await new Shopper(running.baseUrl).request("PUT", "/store/cart/coupon", {
      body: { code: "HISTCAT10" },
    });
    expect(store.status).toBe(404);
    await expectDiscountHistory(running, pool, manifest.orders, "remainder");
  });
});
