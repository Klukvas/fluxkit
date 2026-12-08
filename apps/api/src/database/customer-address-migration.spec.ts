import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { defined } from "../test/defined.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { ensureMigrated } from "../test/migrate.js";
import { readJournal } from "./migration-journal.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
const tag = "0034_customer_address";
const address = { countryCode: "UA", city: "Kyiv", line1: "Example street" };
const point = {
  providerRef: "p1",
  number: "1",
  kind: "branch",
  cityRef: "c1",
  cityName: "Kyiv",
  description: "Branch 1",
  countryCode: "UA",
};

describe("saved customer addresses migration 0034 (real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  let down: string;
  let variantLimitDown: string;
  let guestOrderAttachDown: string;
  let times: string[];
  let owner: string;

  beforeAll(async () => {
    const journal = await readJournal(migrationsFolder);
    expect(journal.slice(-4).map((entry) => entry.tag)).toEqual([
      "0033_customer_optional_names",
      tag,
      "0035_guest_order_attach",
      "0036_variant_max_order_quantity",
    ]);
    times = journal.map(({ when }) => String(when));
    down = await readFile(`${migrationsFolder}/${tag}.down.sql`, "utf8");
    expect(down).toContain(`WHERE created_at = ${defined(times.at(-3))};`);
    variantLimitDown = await readFile(
      `${migrationsFolder}/0036_variant_max_order_quantity.down.sql`,
      "utf8",
    );
    guestOrderAttachDown = await readFile(
      `${migrationsFolder}/0035_guest_order_attach.down.sql`,
      "utf8",
    );
  });
  beforeEach(async () => {
    await ensureMigrated([], { reset: true });
    const row = await pool.query<{ id: string }>(
      "insert into customer (email, password_hash) values ('saved@example.test', 'test-hash') returning id",
    );
    owner = defined(row.rows[0]).id;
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

  async function rollBackAddress(executor: pg.Pool | pg.PoolClient): Promise<void> {
    await executor.query(variantLimitDown);
    await executor.query(guestOrderAttachDown);
    await executor.query(down);
  }

  async function insert(
    values: {
      kind?: string;
      hash?: string;
      address?: unknown;
      provider?: string;
      point?: unknown;
      isDefault?: boolean;
    } = {},
  ): Promise<void> {
    await pool.query(
      `insert into customer_address (customer_id, kind, dedup_key, address, provider_code, pickup_point, is_default)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [
        owner,
        values.kind ?? "address",
        values.hash ?? "a".repeat(64),
        values.address === undefined ? address : values.address,
        values.provider ?? null,
        values.point ?? null,
        values.isDefault ?? false,
      ],
    );
  }

  it("runs up/down/up/down on an empty book without changing older journal rows", async () => {
    await rollBackAddress(pool);
    for (let pass = 0; pass < 2; pass += 1) {
      await migrate(drizzle(pool), { migrationsFolder });
      expect(await journalTimes()).toEqual(times);
      expect((await pool.query("select * from customer_address")).rows).toEqual([]);
      await rollBackAddress(pool);
      expect(await journalTimes()).toEqual(times.slice(0, -3));
      expect(
        (await pool.query("select to_regclass('public.customer_address') as table_name")).rows,
      ).toEqual([{ table_name: null }]);
    }
  });

  it("installs and removes the address table in public with another schema first in search_path", async () => {
    await rollBackAddress(pool);
    const client = await pool.connect();
    const shadow = client.escapeIdentifier(`address_shadow_${owner.replaceAll("-", "")}`);
    let createdShadow = false;
    try {
      await client.query(`create schema ${shadow}`);
      createdShadow = true;
      await client.query(`set search_path = ${shadow}, public`);
      await migrate(drizzle(client), { migrationsFolder });
      expect(await journalTimes()).toEqual(times);
      expect((await client.query("select id from public.customer_address")).rows).toEqual([]);
      expect(
        (await client.query("select to_regclass($1) as table_name", [`${shadow}.customer_address`]))
          .rows,
      ).toEqual([{ table_name: null }]);
      await rollBackAddress(client);
      expect(await journalTimes()).toEqual(times.slice(0, -3));
      expect(
        (await client.query("select to_regclass('public.customer_address') as table_name")).rows,
      ).toEqual([{ table_name: null }]);
    } finally {
      // Discard the connection's search_path and any transaction left open by a failed down.
      client.release(true);
      if (createdShadow) await pool.query(`drop schema ${shadow} cascade`);
    }
  });

  it("refuses populated rollback, then allows it after customer deletion cascades", async () => {
    await insert();
    const client = await pool.connect();
    try {
      await expect(client.query(down)).rejects.toMatchObject({
        code: "P0001",
        message: /rollback refused/,
      });
    } finally {
      try {
        await client.query("rollback");
      } finally {
        client.release();
      }
    }
    expect(await journalTimes()).toEqual(times);
    expect((await pool.query("select id from customer_address")).rowCount).toBe(1);
    await pool.query("delete from customer where id = $1", [owner]);
    expect((await pool.query("select id from customer_address")).rowCount).toBe(0);
    await rollBackAddress(pool);
  });

  it("checks kind, dedup key, provider, payload union, objects and required JSON keys", async () => {
    for (const [input, name] of [
      [{ kind: "locker" }, "kind"],
      [{ hash: "A".repeat(64) }, "dedup_key"],
      [{ kind: "pickup_point", address: null, provider: "bad-provider", point }, "provider_code"],
      [{ address: null }, "payload"],
      [{ address: [] }, "payload"],
      [{ address: { countryCode: "UA", city: "Kyiv" } }, "payload"],
      [{ address: { ...address, line1: 3 } }, "payload"],
      [{ provider: "carrier" }, "payload"],
      [{ point }, "payload"],
      [
        {
          kind: "pickup_point",
          address: null,
          provider: "carrier",
          point: { ...point, cityRef: null },
        },
        "payload",
      ],
      [{ kind: "pickup_point", provider: "carrier", point }, "payload"],
      [{ kind: "pickup_point", address: null, point }, "payload"],
    ] as const) {
      await expect(insert(input)).rejects.toMatchObject({
        code: "23514",
        constraint: `customer_address_${name}_check`,
      });
    }
    await insert({ kind: "pickup_point", address: null, provider: "carrier", point });
  });

  it("rejects a second default and a duplicate identity per customer", async () => {
    await insert({ isDefault: true });
    await expect(insert({ hash: "b".repeat(64), isDefault: true })).rejects.toMatchObject({
      code: "23505",
      constraint: "customer_address_one_default",
    });
    await expect(insert()).rejects.toMatchObject({
      code: "23505",
      constraint: "customer_address_customer_dedup_key",
    });
    await insert({ hash: "b".repeat(64) });
  });
});
