import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireTestDatabaseUrl } from "../test/env.js";
import { ensureMigrated } from "../test/migrate.js";

const folder = fileURLToPath(new URL("../../drizzle", import.meta.url));
const tag = "0026_checkout_payment_method";

describe("payment method migration: reversible only without stored intent (real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  beforeAll(async () => {
    await ensureMigrated([], { reset: true });
  });
  afterAll(async () => {
    await migrate(drizzle(pool), { migrationsFolder: folder });
    await pool.end();
  });

  it("runs up/down/up/down, removes only its own bookkeeping and refuses a populated downgrade", async () => {
    const down = await readFile(`${folder}/${tag}.down.sql`, "utf8");
    const journal = JSON.parse(await readFile(`${folder}/meta/_journal.json`, "utf8")) as {
      entries: { tag: string; when: number }[];
    };
    const when = journal.entries.find((entry) => entry.tag === tag)?.when;
    expect(when).toBeTypeOf("number");
    const variantLimitDown = await readFile(
      `${folder}/0036_variant_max_order_quantity.down.sql`,
      "utf8",
    );
    const guestOrderAttachDown = await readFile(
      `${folder}/0035_guest_order_attach.down.sql`,
      "utf8",
    );
    const addressDown = await readFile(`${folder}/0034_customer_address.down.sql`, "utf8");
    const optionalNamesDown = await readFile(
      `${folder}/0033_customer_optional_names.down.sql`,
      "utf8",
    );
    const manualDown = await readFile(`${folder}/0032_manual_cod.down.sql`, "utf8");
    const bankPinsDown = await readFile(`${folder}/0031_cod_bank_profile_pins.down.sql`, "utf8");
    const bankProfileDown = await readFile(
      `${folder}/0030_cod_bank_profile_version.down.sql`,
      "utf8",
    );
    const cashOnDeliveryDown = await readFile(`${folder}/0029_cash_on_delivery.down.sql`, "utf8");
    const orderDiscountsDown = await readFile(`${folder}/0028_order_discounts.down.sql`, "utf8");
    const refundResolutionDown = await readFile(
      `${folder}/0027_payment_refund_resolution.down.sql`,
      "utf8",
    );
    const newerWhens = journal.entries
      .filter((entry) =>
        [
          "0027_payment_refund_resolution",
          "0028_order_discounts",
          "0029_cash_on_delivery",
          "0030_cod_bank_profile_version",
          "0031_cod_bank_profile_pins",
          "0032_manual_cod",
          "0033_customer_optional_names",
          "0034_customer_address",
          "0035_guest_order_attach",
          "0036_variant_max_order_quantity",
        ].includes(entry.tag),
      )
      .map((entry) => entry.when);
    expect(newerWhens).toHaveLength(10);
    const before = await pool.query<{ created_at: string }>(
      "select created_at from drizzle.__drizzle_migrations where created_at <> all($1) order by created_at",
      [[when, ...newerWhens]],
    );
    // The newer migrations go first: the migrator re-applies only what follows the newest journal row.
    async function rollBackNewerMigrations() {
      await pool.query(variantLimitDown);
      await pool.query(guestOrderAttachDown);
      await pool.query(addressDown);
      await pool.query(optionalNamesDown);
      await pool.query(manualDown);
      await pool.query(bankPinsDown);
      await pool.query(bankProfileDown);
      await pool.query(cashOnDeliveryDown);
      await pool.query(orderDiscountsDown);
      await pool.query(refundResolutionDown);
    }
    for (let pass = 0; pass < 2; pass += 1) {
      await rollBackNewerMigrations();
      await pool.query(down);
      expect(
        (
          await pool.query(
            "select 1 from information_schema.columns where table_name='sales_order' and column_name='payment_method'",
          )
        ).rows,
      ).toEqual([]);
      expect(
        (
          await pool.query(
            "select created_at from drizzle.__drizzle_migrations order by created_at",
          )
        ).rows,
      ).toEqual(before.rows);
      await migrate(drizzle(pool), { migrationsFolder: folder });
    }
    const orderId = randomUUID();
    await pool.query(
      `insert into sales_order(id,number,status,locale,currency,subtotal_amount,shipping_total,discount_total,tax_total,total_amount,contact_erased_at,idempotency_key,request_fingerprint,expires_at,payment_method,cod_collection)
      values($1,'7K3M-9QX2','awaiting_payment','uk','UAH',100,0,0,0,100,now(),$2,repeat('a',64),now()+interval '1 hour','cod','carrier')`,
      [orderId, randomUUID()],
    );
    await rollBackNewerMigrations();
    const client = await pool.connect();
    try {
      await expect(client.query(down)).rejects.toThrow(/stored payment intent/);
    } finally {
      await client.query("rollback");
      client.release();
    }
    expect(
      (await pool.query("select payment_method from sales_order where id=$1", [orderId])).rows,
    ).toEqual([{ payment_method: "cod" }]);
    for (const method of ["", "UPPER", "a".repeat(65), "fake-name"]) {
      await expect(
        pool.query("update sales_order set payment_method=$2 where id=$1", [orderId, method]),
      ).rejects.toMatchObject({ code: "23514" });
    }
    await pool.query("delete from sales_order where id=$1", [orderId]);
  });
});
