import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { requireTestDatabaseUrl } from "../test/env.js";
import { ensureMigrated } from "../test/migrate.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
const tag = "0030_cod_bank_profile_version";
const table = "cod_bank_profile_version";
const iban = "UA890000000000000000000000000";

interface ProfileRow {
  id: string;
  provider_code: string;
  version: number;
  contract_number: string;
  merchant_tax_id: string;
  iban: string;
  currency: string;
  created_at: Date;
  created_by: string | null;
}

describe("COD bank profile migration 0030 (ADR 0064, real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  let down: string;
  let pinsDown: string;
  let variantLimitDown: string;
  let guestOrderAttachDown: string;
  let optionalNamesDown: string;
  let addressDown: string;
  let manualDown: string;
  let when: string;

  beforeAll(async () => {
    down = await readFile(`${migrationsFolder}/${tag}.down.sql`, "utf8");
    variantLimitDown = await readFile(
      `${migrationsFolder}/0036_variant_max_order_quantity.down.sql`,
      "utf8",
    );
    guestOrderAttachDown = await readFile(
      `${migrationsFolder}/0035_guest_order_attach.down.sql`,
      "utf8",
    );
    addressDown = await readFile(`${migrationsFolder}/0034_customer_address.down.sql`, "utf8");
    optionalNamesDown = await readFile(
      `${migrationsFolder}/0033_customer_optional_names.down.sql`,
      "utf8",
    );
    manualDown = await readFile(`${migrationsFolder}/0032_manual_cod.down.sql`, "utf8");
    pinsDown = await readFile(`${migrationsFolder}/0031_cod_bank_profile_pins.down.sql`, "utf8");
    const journal = JSON.parse(
      await readFile(`${migrationsFolder}/meta/_journal.json`, "utf8"),
    ) as {
      entries: { tag: string; when: number }[];
    };
    const index = journal.entries.findIndex((entry) => entry.tag === tag);
    expect(journal.entries[index - 1]?.tag).toBe("0029_cash_on_delivery");
    when = String(journal.entries[index]?.when);
  });

  beforeEach(async () => {
    await ensureMigrated([], { reset: true });
    await pool.query(variantLimitDown);
    await pool.query(guestOrderAttachDown);
    await pool.query(addressDown);
    await pool.query(optionalNamesDown);
    await pool.query(manualDown);
    await pool.query(pinsDown);
  });

  afterAll(async () => {
    await pool.end();
    await ensureMigrated([], { reset: true });
  });

  async function migrateToProfile(executor: pg.Pool | pg.PoolClient): Promise<void> {
    await migrate(drizzle(executor), { migrationsFolder });
    await executor.query(variantLimitDown);
    await executor.query(guestOrderAttachDown);
    await executor.query(addressDown);
    await executor.query(optionalNamesDown);
    await executor.query(manualDown);
    await executor.query(pinsDown);
  }

  async function journalTimes(): Promise<string[]> {
    const actual = await pool.query<{ created_at: string }>(
      "select created_at from drizzle.__drizzle_migrations order by created_at",
    );
    return actual.rows.map((row) => row.created_at);
  }

  async function schemaState() {
    const [columns, constraints, triggers, functions] = await Promise.all([
      pool.query(
        `select column_name, data_type, is_nullable, column_default
         from information_schema.columns where table_schema = 'public' and table_name = $1
         order by ordinal_position`,
        [table],
      ),
      pool.query<{ name: string; definition: string }>(
        `select conname as name, pg_get_constraintdef(oid) as definition from pg_constraint
         where conrelid = to_regclass($1) order by conname`,
        [table],
      ),
      pool.query<{ name: string; fn: string }>(
        `select tgname as name, proname as fn from pg_trigger join pg_proc on pg_proc.oid = tgfoid
         where tgrelid = to_regclass($1) and not tgisinternal order by tgname`,
        [table],
      ),
      pool.query<{ proname: string }>(
        `select proname from pg_proc join pg_namespace on pg_namespace.oid = pronamespace
         where nspname = 'public' and proname in
           ('append_only_refuse_truncate', 'cod_bank_profile_version_immutable') order by proname`,
      ),
    ]);
    return {
      columns: columns.rows,
      constraints: Object.fromEntries(constraints.rows.map((row) => [row.name, row.definition])),
      triggers: triggers.rows,
      functions: functions.rows.map((row) => row.proname),
    };
  }

  async function insert(overrides: Partial<ProfileRow> = {}): Promise<ProfileRow> {
    const row = {
      provider_code: "bank_migration_fixture",
      version: 1,
      contract_number: "Synthetic Contract 01",
      merchant_tax_id: "00000001",
      iban,
      currency: "UAH",
      created_by: null,
      ...overrides,
    };
    const result = await pool.query<ProfileRow>(
      `insert into cod_bank_profile_version
       (provider_code, version, contract_number, merchant_tax_id, iban, currency, created_by)
       values ($1, $2, $3, $4, $5, $6, $7) returning *`,
      [
        row.provider_code,
        row.version,
        row.contract_number,
        row.merchant_tax_id,
        row.iban,
        row.currency,
        row.created_by,
      ],
    );
    const inserted = result.rows[0];
    if (inserted === undefined) throw new Error("Missing COD bank profile fixture.");
    return inserted;
  }

  it("runs up/down/up/down from 0029 with exact objects and journal accounting", async () => {
    expect(down).toContain(`WHERE created_at = ${when};`);
    const applied = await journalTimes();
    expect(applied).toHaveLength(31);
    expect(applied.at(-1)).toBe(when);
    const previous = applied.slice(0, -1);
    await pool.query(down);
    for (let pass = 0; pass < 2; pass += 1) {
      expect(await journalTimes()).toEqual(previous);
      expect(await schemaState()).toEqual({
        columns: [],
        constraints: {},
        triggers: [],
        functions: ["append_only_refuse_truncate"],
      });

      await migrateToProfile(pool);
      expect(await journalTimes()).toEqual(applied);
      assertAppliedSchema(await schemaState());
      await pool.query(down);
    }
    expect(await journalTimes()).toEqual(previous);
    expect((await schemaState()).functions).toEqual(["append_only_refuse_truncate"]);
    await migrateToProfile(pool);
  });

  it("installs and removes its objects in public even with another schema first in search_path", async () => {
    // A fresh name per run: the cleanup below may only drop a schema this case created.
    const shadow = `cod_bank_profile_shadow_${randomUUID().replaceAll("-", "")}`;
    await pool.query(down);
    const client = await pool.connect();
    let createdShadow = false;
    let releaseError: Error | undefined;
    try {
      await client.query(`create schema ${shadow}`);
      createdShadow = true;
      await client.query(`set search_path = ${shadow}, public`);
      await migrateToProfile(client);
      const placed = await client.query<{ name: string; schema: string }>(
        `select relname as name, nspname as schema from pg_class
         join pg_namespace on pg_namespace.oid = relnamespace
         where relname = $1 and relkind = 'r'
         union all
         select proname, nspname from pg_proc join pg_namespace on pg_namespace.oid = pronamespace
         where proname = 'cod_bank_profile_version_immutable'
         order by 1`,
        [table],
      );
      expect(placed.rows).toEqual([
        { name: table, schema: "public" },
        { name: "cod_bank_profile_version_immutable", schema: "public" },
      ]);
      await client.query(down);
      expect(await schemaState()).toMatchObject({ columns: [], triggers: [] });
    } finally {
      try {
        // The down script runs its own transaction; a failure inside it leaves this connection aborted.
        await client.query("rollback");
        if (createdShadow) await client.query(`drop schema ${shadow} cascade`);
        await client.query("reset search_path");
      } catch (cleanupError) {
        // Discard the connection instead of returning a broken one to the pool; the test's own error stays primary.
        releaseError =
          cleanupError instanceof Error ? cleanupError : new Error(String(cleanupError));
      } finally {
        client.release(releaseError);
      }
    }
    if (releaseError !== undefined) throw releaseError;
    await migrateToProfile(pool);
    assertAppliedSchema(await schemaState());
  });

  function assertAppliedSchema(state: Awaited<ReturnType<typeof schemaState>>) {
    expect(state.columns).toEqual(
      [
        ["id", "uuid", "NO", "gen_random_uuid()"],
        ["provider_code", "text", "NO", null],
        ["version", "integer", "NO", null],
        ["contract_number", "text", "NO", null],
        ["merchant_tax_id", "text", "NO", null],
        ["iban", "text", "NO", null],
        ["currency", "text", "NO", null],
        ["created_at", "timestamp with time zone", "NO", "now()"],
        ["created_by", "uuid", "YES", null],
      ].map(([column_name, data_type, is_nullable, column_default]) => ({
        column_name,
        data_type,
        is_nullable,
        column_default,
      })),
    );
    expect(state.constraints).toEqual({
      cod_bank_profile_version_pkey: "PRIMARY KEY (id)",
      cod_bank_profile_version_provider_version_key: "UNIQUE (provider_code, version)",
      cod_bank_profile_version_created_by_fkey:
        "FOREIGN KEY (created_by) REFERENCES admin_user(id) ON DELETE SET NULL",
      cod_bank_profile_version_provider_code_check: expect.stringContaining('COLLATE "C"'),
      cod_bank_profile_version_version_check: expect.stringContaining("version > 0"),
      cod_bank_profile_version_contract_number_check: expect.stringContaining("btrim"),
      cod_bank_profile_version_merchant_tax_id_check: expect.stringContaining('COLLATE "C"'),
      cod_bank_profile_version_iban_check: expect.stringContaining('COLLATE "C"'),
      cod_bank_profile_version_currency_check: expect.stringContaining("'UAH'"),
    });
    expect(state.triggers).toEqual([
      { name: "cod_bank_profile_version_immutable", fn: "cod_bank_profile_version_immutable" },
      { name: "cod_bank_profile_version_no_truncate", fn: "append_only_refuse_truncate" },
    ]);
    expect(state.functions).toEqual([
      "append_only_refuse_truncate",
      "cod_bank_profile_version_immutable",
    ]);
  }

  it("checks raw INSERT shapes without claiming checksum validation in SQL", async () => {
    const badRows: [Partial<ProfileRow>, string][] = [
      [{ provider_code: "BAD" }, "provider_code"],
      [{ provider_code: "test\n" }, "provider_code"],
      [{ version: 0 }, "version"],
      [{ version: -1 }, "version"],
      [{ contract_number: "" }, "contract_number"],
      [{ contract_number: "x".repeat(65) }, "contract_number"],
      [{ contract_number: " x" }, "contract_number"],
      [{ contract_number: "x\t" }, "contract_number"],
      [{ contract_number: "Ї" }, "contract_number"],
      [{ merchant_tax_id: "0000000９" }, "merchant_tax_id"],
      [{ merchant_tax_id: "012345678" }, "merchant_tax_id"],
      [{ merchant_tax_id: "01234567\n" }, "merchant_tax_id"],
      [{ iban: iban.toLowerCase() }, "iban"],
      [{ iban: iban.replace("890", "89A") }, "iban"],
      [{ iban: iban + "\n" }, "iban"],
      [{ currency: "USD" }, "currency"],
    ];
    for (const [row, name] of badRows) {
      await expect(insert(row)).rejects.toMatchObject({
        code: "23514",
        constraint: `${table}_${name}_check`,
      });
    }
    const badChecksum = iban.replace("UA89", "UA88");
    expect(await insert({ iban: badChecksum })).toMatchObject({ iban: badChecksum, version: 1 });
    await expect(insert()).rejects.toMatchObject({
      code: "23505",
      constraint: "cod_bank_profile_version_provider_version_key",
    });
    expect(await insert({ provider_code: "another_bank_migration_fixture" })).toMatchObject({
      version: 1,
    });
  });

  it("clears the creator only when its staff account is deleted", async () => {
    const adminId = randomUUID();
    await pool.query(
      "insert into admin_user (id, email, password_hash, role) values ($1, $2, 'unused-fixture-hash', 'owner')",
      [adminId, `${adminId}@example.test`],
    );
    const first = await insert({ created_by: adminId });
    await expect(
      pool.query("update cod_bank_profile_version set created_by = null where id = $1", [first.id]),
    ).rejects.toMatchObject({ code: "23001" });

    const client = await pool.connect();
    try {
      await client.query(`
        create temp table creator_erasure_fixture (profile_id uuid);
        create function pg_temp.clear_profile_creator() returns trigger language plpgsql as $$
        begin
          update public.cod_bank_profile_version set created_by = null where id = new.profile_id;
          return new;
        end;
        $$;
        create trigger clear_profile_creator after insert on creator_erasure_fixture
          for each row execute function pg_temp.clear_profile_creator();
      `);
      await expect(
        client.query("insert into creator_erasure_fixture values ($1)", [first.id]),
      ).rejects.toMatchObject({ code: "23001" });
    } finally {
      client.release(true);
    }

    expect(
      (await pool.query("select * from cod_bank_profile_version where id = $1", [first.id])).rows,
    ).toEqual([first]);
    expect((await pool.query("delete from admin_user where id = $1", [adminId])).rowCount).toBe(1);
    expect(
      (await pool.query("select * from cod_bank_profile_version where id = $1", [first.id])).rows,
    ).toEqual([{ ...first, created_by: null }]);
  });

  it("protects the current row, permits superseded deletion and refuses downgrade atomically", async () => {
    const first = await insert();
    const mutation = (statement: string) => pool.query(statement, [first.id]);
    for (const statement of [
      "update cod_bank_profile_version set version = version where id = $1",
      "update cod_bank_profile_version set contract_number = 'Changed' where id = $1",
      "delete from cod_bank_profile_version where id = $1",
    ]) {
      await expect(mutation(statement)).rejects.toMatchObject({ code: "23001" });
    }
    await expect(pool.query("truncate cod_bank_profile_version")).rejects.toMatchObject({
      code: "23001",
    });
    const current = await insert({ provider_code: first.provider_code, version: 2 });
    await expect(
      pool.query("delete from cod_bank_profile_version where provider_code = $1", [
        first.provider_code,
      ]),
    ).rejects.toMatchObject({ code: "23001" });
    expect((await mutation("delete from cod_bank_profile_version where id = $1")).rowCount).toBe(1);
    await expect(
      pool.query("delete from cod_bank_profile_version where id = $1", [current.id]),
    ).rejects.toMatchObject({ code: "23001" });

    const schema = await schemaState();
    const journal = await journalTimes();
    const client = await pool.connect();
    try {
      await client.query(`
        create temp table cod_bank_profile_version (provider_code text, version integer);
        set search_path = pg_temp, public;
      `);
      await expect(client.query(down)).rejects.toMatchObject({
        message: "Migration 0030 rollback refused: COD bank profile versions exist",
      });
    } finally {
      await client.query("rollback");
      client.release(true);
    }
    expect(await schemaState()).toEqual(schema);
    expect(await journalTimes()).toEqual(journal);
    expect(
      (await pool.query("select * from cod_bank_profile_version where id = $1", [current.id])).rows,
    ).toEqual([current]);
  });

  it("uses the public profile history for retention with a shadow table first in search_path", async () => {
    const first = await insert();
    const current = await insert({ version: 2 });
    const client = await pool.connect();
    try {
      await client.query(`
        create temp table cod_bank_profile_version (provider_code text, version integer);
        set search_path = pg_temp, public;
      `);
      await client.query("insert into cod_bank_profile_version values ($1, $2)", [
        current.provider_code,
        current.version + 1,
      ]);
      await expect(
        client.query("delete from public.cod_bank_profile_version where id = $1", [current.id]),
      ).rejects.toMatchObject({ code: "23001" });
      expect(
        (
          await client.query("delete from public.cod_bank_profile_version where id = $1", [
            first.id,
          ])
        ).rowCount,
      ).toBe(1);
      expect(
        (
          await client.query("select * from public.cod_bank_profile_version where id = $1", [
            current.id,
          ])
        ).rows,
      ).toEqual([current]);
    } finally {
      client.release(true);
    }
  });
});
