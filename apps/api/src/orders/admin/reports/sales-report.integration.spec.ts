import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { countStatements } from "../../../test/admin-orders-world.js";
import { requireTestDatabaseUrl } from "../../../test/env.js";
import { ensureMigrated } from "../../../test/migrate.js";
import { insertOrderRow, insertItemRow } from "../../../test/order-discount-rows.js";
import { inRolledBackConnection } from "../../../test/rolled-back-db.js";
import { salesReportOf } from "./sales-report.reader.js";

const query = {
  from: "2041-12-30",
  to: "2042-01-03",
  currency: "UAH",
  timeZone: "UTC",
  interval: "day",
} as const;
async function reportOrder(
  client: pg.PoolClient,
  placed: string = query.from,
  amount = 100,
  extra: Record<string, unknown> = {},
) {
  return insertOrderRow(client, {
    placed_at: new Date(placed),
    expires_at: new Date(Date.parse(placed) + 3600000),
    status: "paid",
    paid_at: new Date(Date.parse(placed) + 60000),
    payment_reference: "manual",
    subtotal_amount: amount,
    total_amount: amount,
    ...extra,
  });
}
describe("sales report on PostgreSQL", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  beforeAll(async () => {
    await ensureMigrated();
  });
  afterAll(async () => {
    await pool.end();
  });
  it("takes asOf from the statement that establishes the snapshot", async () => {
    await inRolledBackConnection(
      pool,
      async (client, db) => {
        const statements = vi.spyOn(client, "query");
        try {
          const report = await salesReportOf(db, query, "uk");
          expect(new Date(report.asOf).toISOString()).toBe(report.asOf);
          expect(statements.mock.settledResults).toHaveLength(3);
          const [snapshot, periods] = statements.mock.settledResults;
          expect(snapshot).toMatchObject({
            type: "fulfilled",
            value: { rows: [{ supported: true, as_of: report.asOf }] },
          });
          expect(periods).not.toHaveProperty("value.rows.0.as_of");
        } finally {
          statements.mockRestore();
        }
      },
      "repeatable read",
    );
  });
  it("rejects a name missing from PostgreSQL before applying local boundaries", async () => {
    await inRolledBackConnection(pool, async (_, db) => {
      await expect(
        salesReportOf(db, { ...query, timeZone: "Mars/Base" }, "uk"),
      ).rejects.toMatchObject({
        code: "validation_failed",
        errors: [{ path: "timeZone" }],
      });
    });
  });
  it("matches the Node calendar date just after summer midnight in Paris", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const timeZone = "Europe/Paris";
      const placed = "2024-07-01T22:30:00Z";
      await reportOrder(client, placed);
      const localDate = new Intl.DateTimeFormat("sv-SE", { timeZone }).format(new Date(placed));
      expect(localDate).toBe("2024-07-02");
      const report = await salesReportOf(
        db,
        { ...query, from: "2024-07-01", to: "2024-07-03", timeZone },
        "uk",
      );
      expect(report.buckets).toMatchObject([
        { from: "2024-07-01", placedOrders: "0" },
        { from: localDate, placedOrders: "1" },
      ]);
    });
  });
  it("counts manual, zero, paid cancellation and settled COD, isolates currency and preserves figures after erasure", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const id = await reportOrder(client, query.from, 101, {
        contact_erased_at: null,
        email: "report@example.test",
        phone: "+380000000000",
        first_name: "Sales",
        last_name: "Fixture",
      });
      await insertItemRow(client, id);
      await reportOrder(client, query.from, 0);
      await reportOrder(client, query.from, 800, { currency: "USD" });
      const cancelled = await reportOrder(client, query.from, 200);
      await client.query(
        "update sales_order set status='cancelled',cancelled_at=paid_at where id=$1",
        [cancelled],
      );
      await insertItemRow(client, cancelled);
      for (const status of ["awaiting_payment", "expired", "cancelled"]) {
        const unpaid = await reportOrder(client, query.from, 100, {
          status,
          paid_at: null,
          payment_reference: null,
        });
        await insertItemRow(client, unpaid, { sku: "UNPAID" });
      }
      for (const status of ["fulfilled_unpaid", "fulfilled", "cancelled"]) {
        const cod = await reportOrder(client, "2042-01-01", 202, {
          status: "awaiting_payment",
          payment_method: "cod",
          cod_collection: "manual",
          paid_at: null,
          payment_reference: null,
        });
        await client.query(
          `with created as (
             insert into shipment (order_id, provider_code, status, tracking_number, client_reference,
                                   declared_value_amount, currency, payer, weight_grams, length_mm, width_mm, height_mm)
             select id, 'fixture', 'created', id::text, number, 202, 'UAH', 'sender', 100, 1, 1, 1
               from sales_order where id = $1 returning id
           )
           update sales_order set cod_shipment_id = created.id, fulfilled_at = placed_at, status = $2,
                  paid_at = case when $2 = 'fulfilled' then placed_at end,
                  cod_closure_disposition = case when $2 = 'cancelled' then 'returned' end
             from created where sales_order.id = $1`,
          [cod, status],
        );
      }
      const report = await salesReportOf(db, query, "uk");
      expect(report.totals).toEqual({
        placedOrders: "9",
        paidOrders: "4",
        grossPaidAmount: "503",
        averageOrderAmount: "126",
        cancelledAfterPayment: "1",
        cancelledAfterPaymentAmount: "200",
      });
      expect(report.topVariants).toEqual([
        { sku: "SKU-1", productTitle: "Товар", variantTitle: null, units: "4" },
      ]);
      for (const field of ["placedOrders", "paidOrders", "grossPaidAmount"] as const) {
        expect(report.buckets.reduce((sum, b) => sum + BigInt(b[field]), 0n).toString()).toBe(
          report.totals[field],
        );
      }
      await client.query(
        "update sales_order set contact_erased_at=now(),email=null,phone=null,first_name=null,last_name=null where id=$1",
        [id],
      );
      expect({ ...(await salesReportOf(db, query, "uk")), asOf: report.asOf }).toEqual(report);
    });
  });
  it.each([
    ["2024-03-31", "2024-04-02", "2024-03-30T22:00Z", "2024-03-31T21:00Z", "2024-04-01T21:00Z"],
    ["2024-10-27", "2024-10-29", "2024-10-26T21:00Z", "2024-10-27T22:00Z", "2024-10-28T22:00Z"],
  ] as const)(
    "uses Kyiv local midnights across DST on %s",
    async (from, to, start, middle, end) => {
      await inRolledBackConnection(pool, async (client, db) => {
        for (const instant of [
          Date.parse(start) - 1,
          Date.parse(start),
          Date.parse(middle) - 1,
          Date.parse(middle),
          Date.parse(end),
        ])
          await reportOrder(client, new Date(instant).toISOString());
        for (const timeZone of ["Europe/Kyiv", "Europe/Kiev"]) {
          const statements = await countStatements(async () => {
            const report = await salesReportOf(db, { ...query, from, to, timeZone }, "uk");
            expect(report.buckets.map((b) => b.placedOrders)).toEqual(["2", "1"]);
          });
          expect(statements).toBeGreaterThan(0);
          expect(statements).toBeLessThanOrEqual(3);
        }
      });
    },
  );
  it.each([
    {
      timeZone: "America/Havana",
      from: "2024-11-01",
      boundary: "2024-11-03",
      to: "2024-11-04",
      before: "2024-11-03T03:59:59.999Z",
      after: ["2024-11-03T04:30Z", "2024-11-03T05:30Z"],
    },
    {
      timeZone: "America/Santiago",
      from: "2024-09-06",
      boundary: "2024-09-08",
      to: "2024-09-09",
      before: "2024-09-08T03:59:59.999Z",
      after: ["2024-09-08T04:00Z", "2024-09-08T04:30Z"],
    },
  ])(
    "partitions adjacent ranges at local midnight in $timeZone",
    async ({ timeZone, from, boundary, to, before, after }) => {
      await inRolledBackConnection(pool, async (client, db) => {
        for (const placed of [before, ...after]) {
          await insertItemRow(client, await reportOrder(client, placed), {
            quantity: 1,
            unit_amount: 100,
          });
        }
        for (const [start, end, counts] of [
          [from, boundary, ["0", "1"]],
          [boundary, to, ["2"]],
        ] as const) {
          const report = await salesReportOf(
            db,
            { ...query, timeZone, from: start, to: end },
            "uk",
          );
          expect.soft(report.buckets.map((bucket) => bucket.paidOrders)).toEqual(counts);
          for (const field of ["placedOrders", "paidOrders", "grossPaidAmount"] as const) {
            expect(report.buckets.reduce((sum, b) => sum + BigInt(b[field]), 0n).toString()).toBe(
              report.totals[field],
            );
          }
          expect.soft(report.topVariants.map((v) => v.units)).toEqual([report.totals.paidOrders]);
        }
      });
    },
  );
  it("clips months at year rollover and fills empty intervals", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      await reportOrder(client, query.to);
      const report = await salesReportOf(db, { ...query, interval: "month" }, "uk");
      const zero = { placedOrders: "0", paidOrders: "0", grossPaidAmount: "0" };
      expect(report.buckets).toEqual([
        { from: query.from, to: "2042-01-01", ...zero },
        { from: "2042-01-01", to: query.to, ...zero },
      ]);
      expect(report.totals.averageOrderAmount).toBeNull();
      expect(report.topVariants).toEqual([]);

      await reportOrder(client, "2041-12-31T23:59:59Z", 11);
      await reportOrder(client, "2042-01-01T00:00:00Z", 17);
      const populated = await salesReportOf(db, { ...query, interval: "month" }, "uk");
      expect(populated.buckets.map((bucket) => bucket.grossPaidAmount)).toEqual(["11", "17"]);
    });
  });
  it("ranks ten SKUs by units then SKU with latest titles and no duplicated order values", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const first = await reportOrder(client);
      for (const [position, sku] of Array.from("KJIHGFEDCBA").entries())
        await insertItemRow(client, first, { sku, position });
      await insertItemRow(client, await reportOrder(client, "2042-01-02"), {
        sku: "K",
        product_title: { uk: "New" },
        variant_title: { uk: "Size" },
        quantity: 1,
      });
      const report = await salesReportOf(db, query, "uk");
      expect(report.topVariants.map((v) => v.sku)).toEqual(Array.from("KABCDEFGHI"));
      expect(report.topVariants[0]).toEqual({
        sku: "K",
        units: "3",
        productTitle: "New",
        variantTitle: "Size",
      });
      expect(report.totals.grossPaidAmount).toBe("200");
      expect(report.buckets.map((b) => b.paidOrders)).toEqual(["1", "0", "0", "1"]);
    });
  });
  it("preserves an odd sum beyond 2^53", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      await reportOrder(client, query.from, 1);
      await client.query(
        `insert into sales_order (number, status, locale, currency, subtotal_amount, shipping_total,
                                 discount_total, tax_total, total_amount, contact_erased_at, idempotency_key,
                                 request_fingerprint, placed_at, expires_at, paid_at)
         select 'RPT1-' || lpad(upper(to_hex(i)), 4, '0'), 'paid', 'uk', 'UAH', 1000000000000, 0,
                0, 0, 1000000000000, now(), gen_random_uuid(), repeat('a', 64), $1::date, $1::date + 1, $1::date
           from generate_series(1, 10000) i`,
        [query.from],
      );
      const report = await salesReportOf(db, query, "uk");
      expect(report.totals.grossPaidAmount).toBe("10000000000000001");
      expect(report.buckets[0]?.grossPaidAmount).toBe("10000000000000001");
    });
  });
});
