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
  if (manifest.version !== 1 || manifest.orders.length === 0) {
    throw new Error("The discounted history manifest is not version 1 or holds no order");
  }
  if (!new URL(manifest.databaseUrl).pathname.endsWith("_test")) {
    throw new Error("The discounted history database must be a disposable _test database");
  }
  return manifest;
}

/*
 * TEST ONLY, CORE (never imports a feature): discounted order history read by a build WITHOUT the discount feature (its
 * package and folders deleted by the `deleted` matrix mode), on the database the feature's historical fixture kept:
 * identity of the rows, guest, account and admin history, the order mail, the data export, the exact replay and an
 * amount-only refund. The feature's tables are still there (nothing dropped them); no route of the feature answers.
 * Drops the kept database at the end.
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

  it("reads, mails, exports, replays and refunds every historical order; no discount route answers", async () => {
    if (running === undefined) throw new Error("Test setup bug: no app");
    expect((await http(running.baseUrl, "GET", "/admin/coupons")).status).toBe(404);
    const store = await new Shopper(running.baseUrl).request("PUT", "/store/cart/coupon", {
      body: { code: "HISTCAT10" },
    });
    expect(store.status).toBe(404);
    await expectDiscountHistory(running, pool, manifest.orders, 50);
  });
});
