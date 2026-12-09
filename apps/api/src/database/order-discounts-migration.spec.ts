import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireTestDatabaseUrl } from "../test/env.js";
import { ensureMigrated } from "../test/migrate.js";
import {
  insertDiscountAdjustmentRow,
  insertDiscountedOrder,
  insertItemRow,
  insertOrderRow,
  insertShippingRow,
} from "../test/order-discount-rows.js";

const folder = fileURLToPath(new URL("../../drizzle", import.meta.url));
const tag = "0028_order_discounts";
// Run newer down scripts first so the migrator can re-apply 0028.
const newerTags = [
  "0029_cash_on_delivery",
  "0030_cod_bank_profile_version",
  "0031_cod_bank_profile_pins",
  "0032_manual_cod",
  "0033_customer_optional_names",
  "0034_customer_address",
  "0035_guest_order_attach",
  "0036_variant_max_order_quantity",
];

interface SchemaState {
  table: boolean;
  columns: string[];
  constraints: string[];
  functions: string[];
  /** The plain `order_adjustment(order_id)` index of 0004, redundant while the `(order_id, id)` unique key exists. */
  adjustmentOrderIndex: string[];
}

describe("order discounts migration 0028: reversible only without discount history (real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });

  beforeAll(async () => {
    await ensureMigrated([], { reset: true });
  });
  afterAll(async () => {
    await migrate(drizzle(pool), { migrationsFolder: folder });
    await pool.end();
  });

  async function state(): Promise<SchemaState> {
    const table = await pool.query(
      "select 1 from information_schema.tables where table_schema='public' and table_name='order_discount'",
    );
    const columns = await pool.query<{ name: string }>(
      `select table_name || '.' || column_name as name from information_schema.columns
       where table_schema='public' and ((table_name='cart' and column_name='discount_selection')
         or (table_name in ('order_item','order_shipping') and column_name='discount_amount'))
       order by 1`,
    );
    const constraints = await pool.query<{ conname: string }>(
      `select conname || case when convalidated then '' else ' (not valid)' end as conname from pg_constraint where conname in
         ('order_adjustment_order_id_id_key','cart_discount_selection_check','order_item_discount_amount_check','order_shipping_discount_amount_check')
       order by 1`,
    );
    const functions = await pool.query<{ proname: string }>(
      "select proname from pg_proc where proname = 'order_discount_immutable'",
    );
    const indexes = await pool.query<{ indexdef: string }>(
      "select indexdef from pg_indexes where schemaname='public' and indexname='order_adjustment_order_id_idx'",
    );
    return {
      table: table.rows.length === 1,
      columns: columns.rows.map((row) => row.name),
      constraints: constraints.rows.map((row) => row.conname),
      functions: functions.rows.map((row) => row.proname),
      adjustmentOrderIndex: indexes.rows.map((row) => row.indexdef),
    };
  }

  const APPLIED: SchemaState = {
    table: true,
    columns: [
      "cart.discount_selection",
      "order_item.discount_amount",
      "order_shipping.discount_amount",
    ],
    constraints: [
      "cart_discount_selection_check",
      "order_adjustment_order_id_id_key",
      "order_item_discount_amount_check",
      "order_shipping_discount_amount_check",
    ],
    functions: ["order_discount_immutable"],
    adjustmentOrderIndex: [],
  };
  const REMOVED: SchemaState = {
    table: false,
    columns: [],
    constraints: [],
    functions: [],
    // Recreated exactly as 0004 created it.
    adjustmentOrderIndex: [
      "CREATE INDEX order_adjustment_order_id_idx ON public.order_adjustment USING btree (order_id)",
    ],
  };

  async function journal(): Promise<number[]> {
    const rows = await pool.query<{ created_at: string }>(
      "select created_at from drizzle.__drizzle_migrations order by created_at",
    );
    return rows.rows.map((row) => Number(row.created_at));
  }

  it("runs up, down, up, down and removes only its own objects and bookkeeping row", async () => {
    const down = await readFile(`${folder}/${tag}.down.sql`, "utf8");
    const entries = (
      JSON.parse(await readFile(`${folder}/meta/_journal.json`, "utf8")) as {
        entries: { tag: string; when: number }[];
      }
    ).entries;
    const when = entries.find((entry) => entry.tag === tag)?.when;
    expect(when).toBeTypeOf("number");
    const newer = entries.slice(entries.findIndex((entry) => entry.tag === tag) + 1);
    expect(newer.map((entry) => entry.tag)).toEqual(newerTags);
    const removed = new Set([when, ...newer.map((entry) => entry.when)]);
    const newerDown = await Promise.all(
      [...newerTags]
        .reverse()
        .map((newerTag) => readFile(`${folder}/${newerTag}.down.sql`, "utf8")),
    );
    const applied = await journal();
    expect(applied).toContain(when);
    expect(await state()).toEqual(APPLIED);

    for (let pass = 1; pass <= 2; pass += 1) {
      for (const script of newerDown) await pool.query(script);
      await pool.query(down);
      expect(await state(), `pass ${String(pass)}: down`).toEqual(REMOVED);
      expect(await journal(), `pass ${String(pass)}: down journal`).toEqual(
        applied.filter((createdAt) => !removed.has(createdAt)),
      );
      if (pass === 1) {
        await migrate(drizzle(pool), { migrationsFolder: folder });
        expect(await state(), "re-up").toEqual(APPLIED);
        expect(await journal(), "re-up journal").toEqual(applied);
      }
    }
    await migrate(drizzle(pool), { migrationsFolder: folder });
    expect(await state()).toEqual(APPLIED);
  });

  it("adds the allocation CHECKs as plain, validated constraints (no NOT VALID / VALIDATE split)", async () => {
    // drizzle applies every pending migration in one transaction, and the ADD COLUMN before these CHECKs already holds
    // ACCESS EXCLUSIVE on both tables, so splitting the CHECKs would release no lock; `state()` checks `convalidated`.
    const up = await readFile(`${folder}/${tag}.sql`, "utf8");
    expect(up).not.toMatch(/NOT VALID|VALIDATE CONSTRAINT/);
    for (const [table, name] of [
      ["order_item", "order_item_discount_amount_check"],
      ["order_shipping", "order_shipping_discount_amount_check"],
    ]) {
      expect(up, name).toContain(`ALTER TABLE "${table}" ADD CONSTRAINT "${name}" CHECK`);
    }
  });

  it("adds the columns with their zero defaults to existing rows, without rewriting them", async () => {
    const down = await readFile(`${folder}/${tag}.down.sql`, "utf8");
    for (const newerTag of [...newerTags].reverse()) {
      await pool.query(await readFile(`${folder}/${newerTag}.down.sql`, "utf8"));
    }
    await pool.query(down);
    const orderId = await insertOrderRow(pool);
    // Before 0028 the item and shipping rows have no discount_amount column at all.
    await insertItemRow(pool, orderId);
    await insertShippingRow(pool, orderId);
    await migrate(drizzle(pool), { migrationsFolder: folder });
    const item = await pool.query("select discount_amount from order_item where order_id=$1", [
      orderId,
    ]);
    const shipping = await pool.query(
      "select discount_amount from order_shipping where order_id=$1",
      [orderId],
    );
    expect(item.rows).toEqual([{ discount_amount: "0" }]);
    expect(shipping.rows).toEqual([{ discount_amount: "0" }]);
    await pool.query("delete from sales_order where id=$1", [orderId]);
  });

  /** Runs the down script inside a transaction the spec rolls back, so the evidence rows it inserted go away too. */
  async function refusedDown(prepare: (client: pg.PoolClient) => Promise<void>): Promise<unknown> {
    const down = await readFile(`${folder}/${tag}.down.sql`, "utf8");
    const client = await pool.connect();
    try {
      await client.query("begin");
      await prepare(client);
      return await client.query(down).then(
        () => undefined,
        (error: unknown) => error,
      );
    } finally {
      await client.query("rollback");
      client.release();
    }
  }

  it("refuses to go down while a discount snapshot exists", async () => {
    const error = await refusedDown(async (client) => {
      await insertDiscountedOrder(client);
    });
    expect(error).toMatchObject({ message: expect.stringMatching(/discount snapshots exist/) });
    expect(await state()).toEqual(APPLIED);
  });

  it("refuses to go down while a nonzero item or shipping allocation exists, even without a snapshot", async () => {
    const itemError = await refusedDown(async (client) => {
      const orderId = await insertOrderRow(client, { discount_total: -10, total_amount: 990 });
      await insertItemRow(client, orderId, { discount_amount: 10 });
      await insertDiscountAdjustmentRow(client, orderId, 10);
    });
    expect(itemError).toMatchObject({
      message: expect.stringMatching(/nonzero discount allocations exist/),
    });
    const shippingError = await refusedDown(async (client) => {
      const orderId = await insertOrderRow(client, {
        shipping_total: 100,
        discount_total: -100,
        total_amount: 1000,
      });
      await insertItemRow(client, orderId);
      await insertShippingRow(client, orderId, { discount_amount: 100 });
    });
    expect(shippingError).toMatchObject({
      message: expect.stringMatching(/nonzero discount allocations exist/),
    });
    expect(await state()).toEqual(APPLIED);
  });
});
