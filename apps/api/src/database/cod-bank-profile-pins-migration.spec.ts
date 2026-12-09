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
const tag = "0031_cod_bank_profile_pins";
const carrier = "nova_post";
const bankPin = "cod_bank_profile_version_id";
const rollbackRefusal = "Migration 0031 rollback refused: COD bank profile pins exist";
type Executor = pg.Pool | pg.PoolClient;

describe("COD bank profile pins migration 0031 (real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  let down: string;
  let variantLimitDown: string;
  let guestOrderAttachDown: string;
  let optionalNamesDown: string;
  let addressDown: string;
  let manualDown: string;
  let times: string[];
  let sequence = 0;

  beforeAll(async () => {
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
    down = await readFile(`${migrationsFolder}/${tag}.down.sql`, "utf8");
    const journal = JSON.parse(
      await readFile(`${migrationsFolder}/meta/_journal.json`, "utf8"),
    ) as {
      entries: { tag: string; when: number }[];
    };
    const index = journal.entries.findIndex((entry) => entry.tag === tag);
    expect(journal.entries[index - 1]?.tag).toBe("0030_cod_bank_profile_version");
    times = journal.entries.slice(0, index + 1).map(({ when }) => String(when));
  });

  beforeEach(async () => {
    await ensureMigrated([], { reset: true });
    await pool.query(variantLimitDown);
    await pool.query(guestOrderAttachDown);
    await pool.query(addressDown);
    await pool.query(optionalNamesDown);
    await pool.query(manualDown);
  });

  afterAll(async () => {
    await pool.end();
    await ensureMigrated([], { reset: true });
  });

  async function journalTimes(): Promise<string[]> {
    const { rows } = await pool.query<{ created_at: string }>(
      "select created_at from drizzle.__drizzle_migrations order by created_at",
    );
    return rows.map(({ created_at: when }) => when);
  }

  async function schemaState() {
    const columns = await pool.query(
      `select table_name, data_type, is_nullable, column_default
       from information_schema.columns where table_schema = 'public' and column_name = $1 order by 1`,
      [bankPin],
    );
    const constraints = await pool.query<{
      name: string;
      definition: string;
      target: string | null;
    }>(
      `select conname as name, pg_get_constraintdef(oid) as definition,
         (select n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where c.oid = confrelid) as target
       from pg_constraint where conname = any($1) order by conname`,
      [
        ["sales_order", "shipment"].flatMap((table) => [
          `${table}_cod_bank_profile_pin_check`,
          `${table}_cod_bank_profile_version_id_fkey`,
        ]),
      ],
    );
    const indexes = await pool.query<{ indexdef: string }>(
      "select indexdef from pg_indexes where schemaname = 'public' and indexname = any($1) order by indexname",
      [["sales_order_cod_bank_profile_version_id_idx", "shipment_cod_bank_profile_version_id_idx"]],
    );
    const guards = ["sales_order_cod_bank_pin_guard", "shipment_cod_bank_pin_guard"];
    const triggers = await pool.query<{ definition: string }>(
      `select pg_get_triggerdef(oid) as definition from pg_trigger
       where not tgisinternal and tgname = any($1) order by tgname`,
      [guards],
    );
    const functions = await pool.query<{ definition: string }>(
      `select pg_get_functiondef(p.oid) as definition from pg_proc p join pg_namespace n on n.oid=p.pronamespace
       where nspname = 'public' and proname = any($1) order by proname`,
      [guards],
    );
    return {
      columns: columns.rows,
      constraints: constraints.rows,
      indexes: indexes.rows.map(({ indexdef }) => indexdef),
      triggers: triggers.rows.map(({ definition }) => definition),
      functions: functions.rows.map(({ definition }) => definition),
    };
  }

  async function insertProfile(version: number): Promise<string> {
    const {
      rows: [row],
    } = await pool.query<{ id: string }>(
      `insert into public.cod_bank_profile_version
       (provider_code, version, contract_number, merchant_tax_id, iban, currency)
       values ($1, $2, 'Synthetic contract', '00000001', 'UA890000000000000000000000000', 'UAH') returning id`,
      [carrier, version],
    );
    if (row === undefined) throw new Error("Missing COD bank profile fixture");
    return row.id;
  }

  /** Omit the pin column entirely for fixtures created at 0030 or exercising the 0031 default. */
  async function insertOrder(
    method: string | null,
    pin?: string,
    db: Executor = pool,
  ): Promise<string> {
    sequence += 1;
    const digits = String(sequence).padStart(8, "0");
    const id = randomUUID();
    await db.query(
      `insert into public.sales_order
       (id, number, status, locale, currency, subtotal_amount, shipping_total, discount_total, tax_total,
        total_amount, contact_erased_at, idempotency_key, request_fingerprint, expires_at, payment_method
        ${pin === undefined ? "" : ", cod_bank_profile_version_id"})
       values ($1, $2, 'awaiting_payment', 'uk', 'UAH', 2500, 0, 0, 0, 2500, now(), $3, repeat('a',64),
        now() + interval '1 hour', $4 ${pin === undefined ? "" : ", $5"})`,
      [
        id,
        `${digits.slice(0, 4)}-${digits.slice(4)}`,
        randomUUID(),
        method,
        ...(pin === undefined ? [] : [pin]),
      ],
    );
    return id;
  }

  async function insertShipment(
    order: string,
    provider: string,
    cod: boolean,
    pin?: string,
  ): Promise<string> {
    const id = randomUUID();
    await pool.query(
      `insert into public.shipment
       (id, order_id, provider_code, status, client_reference, declared_value_amount, currency,
        payer, weight_grams, length_mm, width_mm, height_mm, cod_amount, cod_currency
        ${pin === undefined ? "" : ", cod_bank_profile_version_id"})
       values ($1, $2, $3, 'created', '0000-0001', 2500, 'UAH', 'sender', 1, 1, 1, 1, $4, $5
        ${pin === undefined ? "" : ", $6"})`,
      [
        id,
        order,
        provider,
        cod ? 2500 : null,
        cod ? "UAH" : null,
        ...(pin === undefined ? [] : [pin]),
      ],
    );
    return id;
  }

  async function pins(): Promise<readonly (string | null)[]> {
    const { rows } = await pool.query<{ pin: string | null }>(
      `select cod_bank_profile_version_id as pin from public.sales_order
       union all select cod_bank_profile_version_id from public.shipment order by pin`,
    );
    return rows.map(({ pin }) => pin);
  }

  function assertApplied(state: Awaited<ReturnType<typeof schemaState>>): void {
    expect(state.columns).toEqual(
      ["sales_order", "shipment"].map((table_name) => ({
        table_name,
        data_type: "uuid",
        is_nullable: "YES",
        column_default: null,
      })),
    );
    expect(state.constraints).toEqual([
      {
        name: "sales_order_cod_bank_profile_pin_check",
        definition: expect.stringMatching(/payment_method IS (?:NOT )?DISTINCT FROM 'cod'/),
        target: null,
      },
      {
        name: "sales_order_cod_bank_profile_version_id_fkey",
        definition: expect.stringMatching(
          /^FOREIGN KEY \(cod_bank_profile_version_id\) REFERENCES .*cod_bank_profile_version\(id\) ON DELETE RESTRICT$/,
        ),
        target: "public.cod_bank_profile_version",
      },
      {
        name: "shipment_cod_bank_profile_pin_check",
        definition: expect.stringContaining("cod_amount IS NOT NULL"),
        target: null,
      },
      {
        name: "shipment_cod_bank_profile_version_id_fkey",
        definition: expect.stringMatching(
          /^FOREIGN KEY \(cod_bank_profile_version_id\) REFERENCES .*cod_bank_profile_version\(id\) ON DELETE RESTRICT$/,
        ),
        target: "public.cod_bank_profile_version",
      },
    ]);
    expect(state.indexes).toEqual(
      ["sales_order", "shipment"].map(
        (table) =>
          `CREATE INDEX ${table}_cod_bank_profile_version_id_idx ON public.${table} USING btree (cod_bank_profile_version_id)`,
      ),
    );
    expect(state.triggers).toEqual([
      expect.stringMatching(
        /BEFORE UPDATE OF cod_bank_profile_version_id ON (?:public\.)?sales_order /,
      ),
      expect.stringMatching(
        /BEFORE INSERT OR UPDATE OF order_id, provider_code, cod_bank_profile_version_id ON (?:public\.)?shipment /,
      ),
    ]);
    expect(state.functions).toEqual([
      expect.stringContaining("CREATE OR REPLACE FUNCTION public.sales_order_cod_bank_pin_guard()"),
      expect.stringContaining("CREATE OR REPLACE FUNCTION public.shipment_cod_bank_pin_guard()"),
    ]);
  }

  it("runs up/down/up/down from 0030, preserves legacy COD and freight, and permits profile-only rollback", async () => {
    await pool.query(down);
    const previous = times.slice(0, -1);
    expect(await journalTimes()).toEqual(previous);
    expect(down).toContain(`WHERE created_at = ${String(times.at(-1))};`);
    // Equality makes a shipment-only pin impossible in normal writes. Check its independent down guard without disabling it.
    expect(down).toContain(
      "OR EXISTS (SELECT 1 FROM public.shipment WHERE cod_bank_profile_version_id IS NOT NULL)",
    );
    const profile = await insertProfile(1);
    await insertShipment(await insertOrder("cod"), "fake", true);
    await insertShipment(await insertOrder("manual"), carrier, false);

    const legacy = await schemaState();
    expect(legacy).toEqual({
      columns: [],
      constraints: [],
      indexes: [],
      triggers: [],
      functions: [],
    });
    for (let pass = 0; pass < 2; pass += 1) {
      await migrate(drizzle(pool), { migrationsFolder });
      await pool.query(variantLimitDown);
      await pool.query(guestOrderAttachDown);
      await pool.query(addressDown);
      await pool.query(optionalNamesDown);
      await pool.query(manualDown);
      expect(await journalTimes()).toEqual(times);
      assertApplied(await schemaState());
      if (pass === 0) await insertShipment(await insertOrder("cod"), "fake", true);
      expect(await pins()).toEqual([null, null, null, null, null, null]);
      await pool.query(down);
      expect(await journalTimes()).toEqual(previous);
      expect(await schemaState()).toEqual(legacy);
      expect((await pool.query("select id from public.cod_bank_profile_version")).rows).toEqual([
        { id: profile },
      ]);
    }
  });

  it("rejects manual, legacy NULL and online order pins, or a reference to a nonexistent profile", async () => {
    const profile = await insertProfile(1);
    for (const method of ["manual", null, "liqpay"]) {
      await expect(insertOrder(method, profile)).rejects.toMatchObject({
        code: "23514",
        constraint: "sales_order_cod_bank_profile_pin_check",
      });
    }
    await expect(insertOrder("cod", randomUUID())).rejects.toMatchObject({
      code: "23503",
      constraint: "sales_order_cod_bank_profile_version_id_fkey",
    });
  });

  it("rejects mismatched shipment bindings, another carrier, or a pin without COD money", async () => {
    const profile = await insertProfile(1);
    const alternate = await insertProfile(2);
    const pinned = await insertOrder("cod", profile);
    const legacy = await insertOrder("cod");
    for (const [order, pin] of [
      [pinned, undefined],
      [legacy, profile],
      [pinned, alternate],
    ] as const) {
      await expect(insertShipment(order, carrier, true, pin)).rejects.toMatchObject({
        message: "Shipment COD bank profile pin does not match order",
      });
    }
    await expect(insertShipment(pinned, "fake", true, profile)).rejects.toMatchObject({
      message: "Shipment COD bank profile does not match carrier",
    });
    await expect(insertShipment(pinned, carrier, false, profile)).rejects.toMatchObject({
      code: "23514",
      constraint: "shipment_cod_bank_profile_pin_check",
    });
  });

  it("forbids all pin changes and moving a pinned shipment, even to another order with the same pin", async () => {
    const profile = await insertProfile(1);
    const alternate = await insertProfile(2);
    const pinned = await insertOrder("cod", profile);
    const legacy = await insertOrder("cod");
    const samePin = await insertOrder("cod", profile);
    const shipment = await insertShipment(pinned, carrier, true, profile);
    const legacyShipment = await insertShipment(legacy, "fake", true);
    for (const [order, pin] of [
      [legacy, profile],
      [pinned, null],
      [pinned, alternate],
    ]) {
      await expect(
        pool.query("update public.sales_order set cod_bank_profile_version_id = $2 where id = $1", [
          order,
          pin,
        ]),
      ).rejects.toMatchObject({ message: "Order COD bank profile pin is immutable" });
    }
    for (const [id, pin] of [
      [legacyShipment, profile],
      [shipment, null],
      [shipment, alternate],
    ]) {
      await expect(
        pool.query("update public.shipment set cod_bank_profile_version_id = $2 where id = $1", [
          id,
          pin,
        ]),
      ).rejects.toMatchObject({ message: "Shipment COD bank profile pin is immutable" });
    }
    await expect(
      pool.query("update public.shipment set order_id = $2 where id = $1", [shipment, samePin]),
    ).rejects.toMatchObject({ message: "Pinned COD shipment cannot change order or carrier" });
    await expect(
      pool.query("update public.shipment set provider_code = 'fake' where id = $1", [shipment]),
    ).rejects.toMatchObject({ message: "Pinned COD shipment cannot change order or carrier" });
  });

  it("retains a superseded pinned version before labeling and after closure; rollback refuses even with shadow tables", async () => {
    const profile = await insertProfile(1);
    const unreferenced = await insertProfile(2);
    await insertProfile(3);
    const order = await insertOrder("cod", profile);
    const removeProfile = (id: string) =>
      pool.query("delete from public.cod_bank_profile_version where id = $1", [id]);
    await expect(removeProfile(profile)).rejects.toMatchObject({ code: "23503" });
    expect((await removeProfile(unreferenced)).rowCount).toBe(1);

    const state = await schemaState();
    await expectRollbackRefusal([profile]);
    await insertShipment(order, carrier, true, profile);
    await pool.query(
      "update public.sales_order set status = 'cancelled', cancelled_at = now() where id = $1",
      [order],
    );
    await expect(removeProfile(profile)).rejects.toMatchObject({ code: "23503" });
    await expectRollbackRefusal([profile, profile]);
    expect(await schemaState()).toEqual(state);
    expect(
      (await pool.query("select count(*)::int as count from public.cod_bank_profile_version")).rows,
    ).toEqual([{ count: 2 }]);
  });

  it.each(["rollback", "profile deletion"])(
    "serializes %s against an in-flight pin insert",
    async (operation) => {
      const profile = await insertProfile(1);
      await insertProfile(2);
      const writer = await pool.connect();
      const contender = await pool.connect();
      let pending: Promise<pg.QueryResult> | undefined;
      try {
        await contender.query("set statement_timeout = '8s'");
        const {
          rows: [writerBackend],
        } = await writer.query<{ pid: number }>("select pg_backend_pid() as pid");
        const {
          rows: [contenderBackend],
        } = await contender.query<{ pid: number }>("select pg_backend_pid() as pid");
        if (writerBackend === undefined || contenderBackend === undefined)
          throw new Error("Missing lock fixture backends");
        await writer.query("begin");
        await insertOrder("cod", profile, writer);
        pending =
          operation === "rollback"
            ? contender.query(down)
            : contender.query("delete from public.cod_bank_profile_version where id = $1", [
                profile,
              ]);
        void pending.catch(() => undefined);
        await expect
          .poll(async () => {
            const { rows } = await pool.query<{ blocked: boolean }>(
              "select $1::integer = any(pg_blocking_pids($2::integer)) as blocked",
              [writerBackend.pid, contenderBackend.pid],
            );
            return rows[0]?.blocked;
          })
          .toBe(true);
        await writer.query("commit");
        await expect(pending).rejects.toMatchObject(
          operation === "rollback" ? { message: rollbackRefusal } : { code: "23503" },
        );
        expect(await journalTimes()).toEqual(times);
        expect(await pins()).toEqual([profile]);
      } finally {
        try {
          await writer.query("rollback");
          if (pending !== undefined) await Promise.allSettled([pending]);
        } finally {
          writer.release(true);
          contender.release(true);
        }
      }
    },
  );

  async function expectRollbackRefusal(expectedPins: readonly string[]): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query(`create temp table sales_order (cod_bank_profile_version_id uuid);
                          create temp table shipment (cod_bank_profile_version_id uuid)`);
      await expect(client.query(down)).rejects.toMatchObject({ message: rollbackRefusal });
    } finally {
      // The script opened its own transaction before it refused. Its temporary shadows belong to this client.
      try {
        await client.query("rollback");
      } finally {
        client.release(true);
      }
    }
    expect(await journalTimes()).toEqual(times);
    expect(await pins()).toEqual(expectedPins);
  }
});
