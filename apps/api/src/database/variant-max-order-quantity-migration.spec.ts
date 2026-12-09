import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { MAX_LINE_QUANTITY } from "@fluxkit/core";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireTestDatabaseUrl } from "../test/env.js";
import { ensureMigrated } from "../test/migrate.js";
import { readJournal } from "./migration-journal.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
const tag = "0036_variant_max_order_quantity";
const sku = "MIGRATION-0036-LIMIT";

describe("variant max order quantity migration 0036 (ADR 0072, real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  let down: string;
  let times: string[];

  beforeAll(async () => {
    const journal = await readJournal(migrationsFolder);
    expect(journal.slice(-2).map((entry) => entry.tag)).toEqual(["0035_guest_order_attach", tag]);
    times = journal.map(({ when }) => String(when));
    down = await readFile(`${migrationsFolder}/${tag}.down.sql`, "utf8");
    expect(down).toContain(`WHERE created_at = ${String(times.at(-1))};`);
  });

  afterAll(async () => {
    await pool.end();
    await ensureMigrated([], { reset: true });
  });

  async function journalTimes(): Promise<string[]> {
    const { rows } = await pool.query<{ created_at: string }>(
      "select created_at from drizzle.__drizzle_migrations order by created_at",
    );
    return rows.map(({ created_at }) => created_at);
  }

  async function limitObjects(): Promise<{ column: boolean; check: boolean }> {
    const { rows } = await pool.query<{ column: boolean; check: boolean }>(
      `select
         exists (select 1 from information_schema.columns where table_schema = 'public'
                   and table_name = 'variant' and column_name = 'max_order_quantity') as "column",
         exists (select 1 from pg_constraint
                   where conname = 'variant_max_order_quantity_check') as "check"`,
    );
    const [row] = rows;
    if (row === undefined) throw new Error("The catalog query returned no row");
    return row;
  }

  async function variantRow(): Promise<Record<string, unknown> | undefined> {
    const { rows } = await pool.query<Record<string, unknown>>(
      "select sku, is_active, track_inventory, allow_backorder from public.variant where sku = $1",
      [sku],
    );
    return rows[0];
  }

  it("runs up/down/up/down, keeping variant rows and the other journal rows", async () => {
    await ensureMigrated([], { reset: true });
    const typeId = (
      await pool.query<{ id: string }>(
        `insert into product_type (code, name) values ('migration_0036', '{"uk":"Тип"}') returning id`,
      )
    ).rows[0]?.id;
    const productId = (
      await pool.query<{ id: string }>(
        `insert into product (product_type_id, slug, title) values ($1, 'migration-0036', '{"uk":"Товар"}')
         returning id`,
        [typeId],
      )
    ).rows[0]?.id;
    await pool.query(
      `insert into variant (product_id, sku, option_signature, max_order_quantity) values ($1, $2, '', 5)`,
      [productId, sku],
    );
    const original = await variantRow();
    expect(original).toBeDefined();

    for (let pass = 0; pass < 2; pass += 1) {
      await pool.query(down);
      expect(await journalTimes()).toEqual(times.slice(0, -1));
      expect(await limitObjects()).toEqual({ column: false, check: false });
      expect(await variantRow()).toEqual(original);

      await migrate(drizzle(pool), { migrationsFolder });
      expect(await journalTimes()).toEqual(times);
      expect(await limitObjects()).toEqual({ column: true, check: true });
      expect(await variantRow()).toEqual(original);
      // Every existing variant starts without a limit.
      const { rows } = await pool.query("select max_order_quantity from variant where sku = $1", [
        sku,
      ]);
      expect(rows).toEqual([{ max_order_quantity: null }]);
      await expect(
        pool.query("update variant set max_order_quantity = $2 where sku = $1", [
          sku,
          MAX_LINE_QUANTITY + 1,
        ]),
      ).rejects.toMatchObject({ code: "23514", constraint: "variant_max_order_quantity_check" });
      await pool.query("update variant set max_order_quantity = $2 where sku = $1", [
        sku,
        MAX_LINE_QUANTITY,
      ]);
    }
    await pool.query(down);
    expect(await limitObjects()).toEqual({ column: false, check: false });
    expect(await variantRow()).toEqual(original);
  });
});
