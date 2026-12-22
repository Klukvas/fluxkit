import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireTestDatabaseUrl } from "../../../test/env.js";
import { ensureMigrated } from "../../../test/migrate.js";
import { insertOrderRow, insertItemRow } from "../../../test/order-discount-rows.js";
import { startApp, type RunningApp } from "../../../test/app.js";
import { http } from "../../../test/http.js";

const path = "/admin/reports/sales?from=2080-01-01&to=2080-01-02&currency=UAH&timeZone=UTC";
describe("GET /admin/reports/sales", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const apps = new Map<string, RunningApp>();
  let id: string;
  beforeAll(async () => {
    await ensureMigrated();
    for (const role of ["owner", "manager", "viewer"] as const)
      apps.set(role, await startApp({ adminPrincipal: { role } }));
    apps.set("anonymous", await startApp({ adminAuthenticator: "production-default" }));
    id = await insertOrderRow(pool, {
      status: "paid",
      placed_at: "2080-01-01",
      expires_at: "2080-01-02",
      paid_at: "2080-02-01",
    });
    await insertItemRow(pool, id);
  });
  afterAll(async () => {
    if (id) await pool.query("delete from sales_order where id=$1", [id]);
    await pool.end();
    for (const app of apps.values()) await app.app.close();
  });
  function read(role: string, url = path) {
    const app = apps.get(role);
    if (!app) throw new Error("Missing test app");
    return http(app.baseUrl, "GET", url, { csrf: false });
  }
  it.each([
    ["anonymous", 401],
    ["viewer", 403],
  ] as const)("rejects %s", async (role, status) => {
    expect((await read(role)).status).toBe(status);
  });
  it.each(["&extra=true", "&currency=UAH", "&interval=week"])("rejects %s", async (suffix) => {
    expect(await read("owner", path + suffix)).toMatchObject({
      status: 400,
      body: { code: "validation_failed" },
    });
  });
  it.each(["Europe/Kyiv", "Europe/Kiev"])("reports sales in %s", async (timeZone) => {
    expect(await read("owner", path.replace("UTC", encodeURIComponent(timeZone)))).toMatchObject({
      status: 200,
      body: { timeZone, totals: { placedOrders: "1" } },
    });
  });
  it.each(["Mars/Base", "Europe/KYIV", "CET"])("rejects unsupported name %s", async (timeZone) => {
    expect(await read("owner", path.replace("UTC", encodeURIComponent(timeZone)))).toMatchObject({
      status: 400,
      body: { code: "validation_failed", errors: [{ path: "timeZone" }] },
    });
  });
  it.each(["owner", "manager"])(
    "returns only aggregate keys to %s without caching",
    async (role) => {
      const result = await read(role);
      expect(result.status).toBe(200);
      expect(result.headers.get("cache-control")).toContain("no-store");
      const dates = { from: "2080-01-01", to: "2080-01-02" };
      const metrics = { placedOrders: "1", paidOrders: "1", grossPaidAmount: "1000" };
      expect(result.body).toEqual({
        ...dates,
        asOf: expect.stringMatching(/^\d{4}-.*Z$/),
        timeZone: "UTC",
        currency: "UAH",
        interval: "day",
        totals: {
          ...metrics,
          averageOrderAmount: "1000",
          cancelledAfterPayment: "0",
          cancelledAfterPaymentAmount: "0",
        },
        buckets: [{ ...dates, ...metrics }],
        topVariants: [{ sku: "SKU-1", productTitle: "Товар", variantTitle: null, units: "2" }],
      });
    },
  );
});
