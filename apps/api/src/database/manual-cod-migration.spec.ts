import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readJournal } from "./migration-journal.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { ensureMigrated } from "../test/migrate.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
const tag = "0032_manual_cod";
const optionalNamesTag = "0033_customer_optional_names";
const addressTag = "0034_customer_address";
const parcelColumns = [
  "declared_value_amount",
  "weight_grams",
  "length_mm",
  "width_mm",
  "height_mm",
];

describe("Manual COD migration 0032 (real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  let down: string;
  let times: string[];
  let previous: string[];
  let sequence = 0;

  beforeAll(async () => {
    down = await readFile(`${migrationsFolder}/${tag}.down.sql`, "utf8");
    const journal = await readJournal(migrationsFolder);
    const position = journal.findIndex((entry) => entry.tag === tag);
    expect(journal[position - 1]?.tag).toBe("0031_cod_bank_profile_pins");
    expect(journal.slice(position + 1).map((entry) => entry.tag)).toEqual([
      optionalNamesTag,
      addressTag,
      "0035_guest_order_attach",
      "0036_variant_max_order_quantity",
    ]);
    times = journal.map(({ when }) => String(when));
    previous = times.slice(0, position);
  });

  beforeEach(async () => {
    await ensureMigrated([], { reset: true });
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

  async function nullableParcelColumns(): Promise<string[]> {
    const { rows } = await pool.query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_schema = 'public' and table_name = 'shipment'
          and column_name = any($1) and is_nullable = 'YES' order by 1`,
      [parcelColumns],
    );
    return rows.map(({ column_name }) => column_name);
  }

  async function order(method: string | null, mode?: string): Promise<string> {
    const id = randomUUID();
    sequence += 1;
    const suffix = String(sequence).padStart(4, "0");
    await pool.query(
      `insert into public.sales_order
        (id, number, status, locale, currency, subtotal_amount, shipping_total, discount_total,
         tax_total, total_amount, contact_erased_at, idempotency_key, request_fingerprint,
         expires_at, payment_method ${mode === undefined ? "" : ", cod_collection"})
       values ($1, $2, 'awaiting_payment', 'uk', 'UAH', 2500, 0, 0, 0, 2500, now(), $3,
         repeat('a',64), now() + interval '1 hour', $4 ${mode === undefined ? "" : ", $5"})`,
      [id, `0000-${suffix}`, randomUUID(), method, ...(mode === undefined ? [] : [mode])],
    );
    return id;
  }

  async function method(mode?: string): Promise<void> {
    await pool.query(
      `insert into public.shipping_method (code, title, kind, provider_code, pricing,
        currency, country_codes, cod_enabled ${mode === undefined ? "" : ", cod_mode"})
       values ('manual_cod_test', '{"uk":"Доставка"}', 'address', 'fake',
        '{"type":"flat","amount":0}', 'UAH', '{UA}', true ${mode === undefined ? "" : ", $1"})`,
      mode === undefined ? [] : [mode],
    );
  }

  async function apiShipment(orderId: string): Promise<void> {
    await pool.query(
      `insert into public.shipment (order_id, provider_code, status, client_reference, currency,
        payer, weight_grams, length_mm, width_mm, height_mm, declared_value_amount)
       values ($1, 'fake', 'created', '0000-0001', 'UAH', 'sender', 1, 1, 1, 1, 10)`,
      [orderId],
    );
  }

  async function manualShipment(
    orderId: string,
    origin: string,
    amount: number | null,
  ): Promise<void> {
    await pool.query(
      `insert into public.shipment (order_id, provider_code, status, client_reference, currency,
        payer, tracking_number, origin, cod_amount, cod_currency)
       values ($1, 'fake', 'created', '0000-0001', 'UAH', 'sender', 'WAYBILL32', $2, $3, $4)`,
      [orderId, origin, amount, amount === null ? null : "UAH"],
    );
  }

  it("runs up/down/up/down, backfills COD only, and preserves API parcels and its journal neighbors", async () => {
    const variantLimitDown = await readFile(
      `${migrationsFolder}/0036_variant_max_order_quantity.down.sql`,
      "utf8",
    );
    const guestOrderAttachDown = await readFile(
      `${migrationsFolder}/0035_guest_order_attach.down.sql`,
      "utf8",
    );
    const addressDown = await readFile(`${migrationsFolder}/${addressTag}.down.sql`, "utf8");
    const optionalNamesDown = await readFile(
      `${migrationsFolder}/${optionalNamesTag}.down.sql`,
      "utf8",
    );
    await pool.query(variantLimitDown);
    await pool.query(guestOrderAttachDown);
    await pool.query(addressDown);
    await pool.query(optionalNamesDown);
    await pool.query(down);
    const cod = await order("cod");
    const other = await order(null);
    await method();
    await apiShipment(cod);

    for (let pass = 0; pass < 2; pass += 1) {
      expect(await journalTimes()).toEqual(previous);
      expect(await nullableParcelColumns()).toEqual([]);
      await migrate(drizzle(pool), { migrationsFolder });
      expect(await journalTimes()).toEqual(times);
      expect(await nullableParcelColumns()).toEqual([...parcelColumns].sort());
      const rows = await pool.query(
        "select id, cod_collection from public.sales_order where id = any($1) order by number",
        [[cod, other]],
      );
      expect(rows.rows).toEqual([
        { id: cod, cod_collection: "carrier" },
        { id: other, cod_collection: null },
      ]);
      expect((await pool.query("select cod_mode from public.shipping_method")).rows).toEqual([
        { cod_mode: "carrier" },
      ]);
      expect((await pool.query("select origin, weight_grams from public.shipment")).rows).toEqual([
        { origin: "api", weight_grams: 1 },
      ]);
      await pool.query(variantLimitDown);
      await pool.query(guestOrderAttachDown);
      await pool.query(addressDown);
      await pool.query(optionalNamesDown);
      await pool.query(down);
    }
    expect(await journalTimes()).toEqual(previous);
    expect(await nullableParcelColumns()).toEqual([]);
  });

  it("checks modes, the COD order invariant, and the parcel rule for API and manual rows", async () => {
    await expect(method("unclear")).rejects.toMatchObject({
      constraint: "shipping_method_cod_mode_check",
    });
    await expect(order("cod")).rejects.toMatchObject({
      constraint: "sales_order_cod_collection_method_check",
    });
    await expect(order(null, "manual")).rejects.toMatchObject({
      constraint: "sales_order_cod_collection_method_check",
    });
    await expect(order("cod", "unclear")).rejects.toMatchObject({
      constraint: "sales_order_cod_collection_check",
    });
    const cod = await order("cod", "manual");
    await expect(manualShipment(cod, "manual", null)).rejects.toMatchObject({
      constraint: "shipment_manual_origin_check",
    });
    await expect(manualShipment(cod, "api", 2500)).rejects.toMatchObject({
      constraint: "shipment_api_parcel_check",
    });
    await manualShipment(cod, "manual", 2500);
    await expect(
      pool.query("update public.shipment set provider_ref = 'WAYBILL32' where order_id = $1", [
        cod,
      ]),
    ).rejects.toMatchObject({ constraint: "shipment_manual_origin_check" });
  });

  it("refuses rollback while any manual rows exist, names their counts, and keeps the schema and journal", async () => {
    await method("manual");
    const cod = await order("cod", "manual");
    await manualShipment(cod, "manual", 2500);
    const client = await pool.connect();
    try {
      await expect(client.query(down)).rejects.toThrow(
        /Cannot remove manual COD while manual rows exist: shipping_method=1, sales_order=1, shipment=1/,
      );
    } finally {
      await client.query("rollback");
      client.release();
    }
    expect(await journalTimes()).toEqual(times);
    expect(await nullableParcelColumns()).toEqual([...parcelColumns].sort());
  });
});
