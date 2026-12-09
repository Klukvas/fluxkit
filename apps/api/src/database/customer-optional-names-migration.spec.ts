import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { requireTestDatabaseUrl } from "../test/env.js";
import { ensureMigrated } from "../test/migrate.js";
import { readJournal } from "./migration-journal.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
const tag = "0033_customer_optional_names";
const addressTag = "0034_customer_address";
const guestOrderAttachTag = "0035_guest_order_attach";
const email = "optional-names@example.test";

describe("optional customer names migration 0033 (real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  let down: string;
  let addressDown: string;
  let variantLimitDown: string;
  let guestOrderAttachDown: string;
  let times: string[];

  beforeAll(async () => {
    down = await readFile(`${migrationsFolder}/${tag}.down.sql`, "utf8");
    const journal = await readJournal(migrationsFolder);
    expect(journal.slice(-5).map((entry) => entry.tag)).toEqual([
      "0032_manual_cod",
      tag,
      addressTag,
      guestOrderAttachTag,
      "0036_variant_max_order_quantity",
    ]);
    addressDown = await readFile(`${migrationsFolder}/${addressTag}.down.sql`, "utf8");
    variantLimitDown = await readFile(
      `${migrationsFolder}/0036_variant_max_order_quantity.down.sql`,
      "utf8",
    );
    guestOrderAttachDown = await readFile(
      `${migrationsFolder}/${guestOrderAttachTag}.down.sql`,
      "utf8",
    );
    times = journal.slice(0, -3).map(({ when }) => String(when));
  });

  beforeEach(async () => {
    await ensureMigrated([], { reset: true });
    await pool.query(variantLimitDown);
    await pool.query(guestOrderAttachDown);
    await pool.query(addressDown);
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

  async function nameNullability(): Promise<string[]> {
    const { rows } = await pool.query<{ is_nullable: string }>(
      `select is_nullable from information_schema.columns
       where table_schema = 'public' and table_name = 'customer'
         and column_name in ('first_name', 'last_name') order by column_name`,
    );
    return rows.map(({ is_nullable }) => is_nullable);
  }

  function insertCustomer(firstName: string | null, lastName: string | null) {
    return pool.query(
      `insert into public.customer (email, password_hash, first_name, last_name)
       values ($1, 'test-hash', $2, $3)`,
      [email, firstName, lastName],
    );
  }

  it("runs up/down/up/down from 0032 without changing names, checks or other journal rows", async () => {
    await pool.query(down);
    const previous = times.slice(0, -1);
    await insertCustomer("Olena", "Kovalenko");
    expect(await journalTimes()).toEqual(previous);
    expect(await nameNullability()).toEqual(["NO", "NO"]);

    for (let pass = 0; pass < 2; pass += 1) {
      await migrate(drizzle(pool), { migrationsFolder });
      await pool.query(variantLimitDown);
      await pool.query(guestOrderAttachDown);
      await pool.query(addressDown);
      expect(await journalTimes()).toEqual(times);
      expect(await nameNullability()).toEqual(["YES", "YES"]);
      await expect(
        pool.query("update public.customer set first_name = '' where email = $1", [email]),
      ).rejects.toMatchObject({ code: "23514", constraint: "customer_first_name_check" });

      await pool.query(down);
      expect(await journalTimes()).toEqual(previous);
      expect(await nameNullability()).toEqual(["NO", "NO"]);
      const { rows } = await pool.query(
        "select first_name, last_name from public.customer where email = $1",
        [email],
      );
      expect(rows).toEqual([{ first_name: "Olena", last_name: "Kovalenko" }]);
    }
  });

  it.each([
    [null, "Kovalenko"],
    ["Olena", null],
  ])("refuses rollback if either name is NULL (%s, %s)", async (firstName, lastName) => {
    await insertCustomer(firstName, lastName);
    const client = await pool.connect();
    try {
      await expect(client.query(down)).rejects.toMatchObject({
        code: "P0001",
        message: /Cannot restore required customer names while a name is NULL/,
      });
    } finally {
      try {
        await client.query("rollback");
      } finally {
        client.release();
      }
    }
    expect(await journalTimes()).toEqual(times);
    expect(await nameNullability()).toEqual(["YES", "YES"]);
    const { rows } = await pool.query(
      "select first_name, last_name from public.customer where email = $1",
      [email],
    );
    expect(rows).toEqual([{ first_name: firstName, last_name: lastName }]);
  });
});
