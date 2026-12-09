import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { attachOrderForTest } from "../test/attach-order-for-test.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { ensureMigrated } from "../test/migrate.js";
import { insertCustomerRow, insertOrderRow } from "../test/order-discount-rows.js";
import { appliedTimestamps, CORE_MIGRATIONS_TABLE, readJournal } from "./migration-journal.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
const tag = "0035_guest_order_attach";

describe("guest order compatibility migration 0035 (real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });

  afterAll(async () => {
    await pool.end();
    await ensureMigrated([], { reset: true });
  });

  it("runs up/down/up/down, restoring the guest owner and keeping the token", async () => {
    await ensureMigrated([], { reset: true });
    const journal = await readJournal(migrationsFolder);
    expect(journal.at(-1)?.tag).toBe("0036_variant_max_order_quantity");
    expect(journal.at(-2)?.tag).toBe(tag);
    expect(journal.at(-3)?.tag).toBe("0034_customer_address");
    const times = journal.map(({ when }) => when);
    const previous = times.slice(0, -2);
    const down = await readFile(`${migrationsFolder}/${tag}.down.sql`, "utf8");
    const variantLimitDown = await readFile(
      `${migrationsFolder}/0036_variant_max_order_quantity.down.sql`,
      "utf8",
    );
    // 0036 is newer: its journal row would stop the migrator from re-applying 0035.
    const rollBack = async (): Promise<void> => {
      await pool.query(variantLimitDown);
      await pool.query(down);
    };
    const applied = () => appliedTimestamps(pool, CORE_MIGRATIONS_TABLE);
    const email = "guest-order-migration@example.test";
    const tokenHash = createHash("sha256").update(randomUUID()).digest("hex");
    const accessExpiresAt = new Date("2099-01-03T00:00:00Z");
    const guest = {
      customer_id: null,
      access_token_hash: tokenHash,
      access_expires_at: accessExpiresAt,
    };
    const attachedAt = new Date("2031-02-01T10:00:00Z");

    await rollBack();
    expect(await applied()).toEqual(previous);
    const customerId = await insertCustomerRow(pool, email);
    const savedAddress = (
      await pool.query<{ id: string; address: unknown }>(
        `insert into customer_address (customer_id, kind, dedup_key, address)
         values ($1, 'address', $2, $3) returning id, address`,
        [customerId, "a".repeat(64), { countryCode: "UA", city: "Kyiv", line1: "Example street" }],
      )
    ).rows;
    const orderId = await insertOrderRow(pool, {
      ...guest,
      email,
      phone: "+380501234567",
      first_name: "Guest",
      last_name: "Customer",
      contact_erased_at: null,
    });
    const order = async (): Promise<Record<string, unknown> | undefined> =>
      (
        await pool.query<Record<string, unknown>>("select * from sales_order where id = $1", [
          orderId,
        ])
      ).rows[0];
    const original = await order();

    async function migrateDuringCheckoutRead(): Promise<void> {
      const checkout = await pool.connect();
      let upgrading: Promise<void> | undefined;
      try {
        await checkout.query("begin");
        const { rows } = await checkout.query<{ pid: number }>("select pg_backend_pid() as pid");
        await checkout.query("select id from customer where id = $1 for key share", [customerId]);
        upgrading = migrate(drizzle(pool), { migrationsFolder });
        void upgrading.catch(() => undefined);
        await expect
          .poll(
            async () => {
              const blocked = await pool.query<{ waiting: boolean }>(
                "select exists(select 1 from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))) as waiting",
                [rows[0]?.pid],
              );
              return blocked.rows[0]?.waiting;
            },
            { timeout: 3_000 },
          )
          .toBe(true);

        // Checkout already holds the customer lock. The waiting migration must not hold sales_order yet.
        await checkout.query("set local lock_timeout = '500ms'");
        const read = await checkout.query("select id from sales_order where id = $1", [orderId]);
        expect(read.rowCount).toBe(1);
        await checkout.query("commit");
        await upgrading;
      } finally {
        await checkout.query("rollback");
        checkout.release();
        if (upgrading !== undefined) await Promise.allSettled([upgrading]);
      }
    }

    for (let pass = 0; pass < 2; pass += 1) {
      if (pass === 0) {
        await migrateDuringCheckoutRead();
      } else {
        await migrate(drizzle(pool), { migrationsFolder });
      }
      expect(await applied()).toEqual(times);
      expect(await order()).toEqual({ ...original, customer_attached_at: null });
      const { rows: before } = await pool.query<Record<string, unknown>>(
        "select email_verified_at, email_confirmed_in_session_at from customer where id = $1",
        [customerId],
      );
      expect(before).toEqual([
        { email_verified_at: pass === 0 ? null : attachedAt, email_confirmed_in_session_at: null },
      ]);
      if (pass === 0) {
        await expect(
          pool.query("update customer set email_confirmed_in_session_at = $2 where id = $1", [
            customerId,
            attachedAt,
          ]),
        ).rejects.toMatchObject({
          code: "23514",
          constraint: "customer_email_confirmed_in_session_check",
        });
      }
      await pool.query(
        "update customer set email_verified_at = $2, email_confirmed_in_session_at = $2 where id = $1",
        [customerId, attachedAt],
      );
      await attachOrderForTest(pool, orderId, customerId, attachedAt);
      await expect(
        pool.query(
          "update sales_order set access_token_hash = null, access_expires_at = null where id = $1",
          [orderId],
        ),
      ).rejects.toMatchObject({
        code: "23514",
        constraint: "sales_order_customer_attached_at_check",
      });
      expect(await order()).toMatchObject({
        ...guest,
        customer_id: customerId,
        customer_attached_at: attachedAt,
      });

      await rollBack();
      expect(await applied()).toEqual(previous);
      expect(await order()).toEqual(original);
      expect(
        (
          await pool.query("select id, address from customer_address where customer_id = $1", [
            customerId,
          ])
        ).rows,
      ).toEqual(savedAddress);
      const { rows } = await pool.query<Record<string, unknown>>(
        "select * from customer where id = $1",
        [customerId],
      );
      expect(rows[0]).toMatchObject({ email_verified_at: attachedAt });
      expect(rows[0]).not.toHaveProperty("email_confirmed_in_session_at");
      await expect(
        pool.query("update sales_order set customer_id = $2 where id = $1", [orderId, customerId]),
      ).rejects.toMatchObject({ code: "23514", constraint: "sales_order_customer_or_token_check" });
    }
  });
});
