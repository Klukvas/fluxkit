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
const tag = "0027_payment_refund_resolution";
const ADDED_COLUMNS = [
  "resolution_actor_admin_id",
  "resolution_evidence_reference",
  "resolution_outcome",
  "resolved_at",
];
const AUTOMATIC_CHECK =
  "CHECK (((reason <> ALL (ARRAY['late_payment'::text, 'duplicate_payment'::text])) OR ((actor_admin_id IS NULL) AND (note IS NULL) AND (idempotency_key IS NULL))))";

describe("refund resolution migration (ADR 0062 §5, real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  beforeAll(async () => {
    await ensureMigrated([], { reset: true });
  });
  afterAll(async () => {
    await migrate(drizzle(pool), { migrationsFolder: folder });
    await pool.end();
  });

  async function addedColumns(): Promise<string[]> {
    const result = await pool.query<{ column_name: string }>(
      "select column_name from information_schema.columns where table_name='payment_refund' and column_name = any($1) order by column_name",
      [ADDED_COLUMNS],
    );
    return result.rows.map((row) => row.column_name);
  }

  async function automaticCheck(): Promise<string | undefined> {
    const result = await pool.query<{ definition: string }>(
      "select pg_get_constraintdef(oid) as definition from pg_constraint where conname='payment_refund_automatic_check'",
    );
    return result.rows[0]?.definition;
  }

  /** A succeeded attempt with one `unknown` full refund, inside the caller's open transaction. */
  async function unresolvedRefund(client: pg.PoolClient): Promise<{ refundId: string }> {
    const orderId = randomUUID();
    await client.query(
      `insert into sales_order(id,number,status,locale,currency,subtotal_amount,shipping_total,discount_total,tax_total,total_amount,contact_erased_at,idempotency_key,request_fingerprint,expires_at,paid_at)
      values($1,'7K3M-9QX3','paid','uk','UAH',2500,0,0,0,2500,now(),$2,repeat('a',64),now()+interval '1 hour',now())`,
      [orderId, randomUUID()],
    );
    const paymentId = randomUUID();
    await client.query(
      `insert into payment(id,order_id,provider_code,provider_payment_id,amount,currency,status,expires_at,idempotency_key,created_by)
      values($1,$2,'wayforpay',$3,2500,'UAH','succeeded',now()+interval '1 hour',gen_random_uuid(),'guest')`,
      [paymentId, orderId, paymentId],
    );
    const refundId = randomUUID();
    await client.query(
      `insert into payment_refund(id,payment_id,amount,currency,payment_amount,status,reason,created_at,updated_at)
      values($1,$2,2500,'UAH',2500,'unknown','late_payment',now()-interval '1 hour',now()-interval '1 hour')`,
      [refundId, paymentId],
    );
    return { refundId };
  }

  it("runs up/down/up/down, removes only its own bookkeeping and keeps the automatic CHECK byte-for-byte", async () => {
    const journal = JSON.parse(await readFile(`${folder}/meta/_journal.json`, "utf8")) as {
      entries: { tag: string; when: number }[];
    };
    const when = journal.entries.find((entry) => entry.tag === tag)?.when;
    expect(when).toBeTypeOf("number");
    // The newer migrations' down scripts go first, newest first, so the migrator re-applies all of them.
    const newer = journal.entries.slice(
      journal.entries.findIndex((entry) => entry.tag === tag) + 1,
    );
    expect(newer.map((entry) => entry.tag)).toEqual([
      "0028_order_discounts",
      "0029_cash_on_delivery",
      "0030_cod_bank_profile_version",
      "0031_cod_bank_profile_pins",
      "0032_manual_cod",
      "0033_customer_optional_names",
      "0034_customer_address",
      "0035_guest_order_attach",
      "0036_variant_max_order_quantity",
    ]);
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
    const down = await readFile(`${folder}/${tag}.down.sql`, "utf8");
    expect(down).toContain(`created_at = ${String(when)}`);
    const before = await pool.query<{ created_at: string }>(
      "select created_at from drizzle.__drizzle_migrations where created_at <> all($1) order by created_at",
      [[when, ...newer.map((entry) => entry.when)]],
    );
    expect(await addedColumns()).toEqual(ADDED_COLUMNS);
    expect(await automaticCheck()).toBe(AUTOMATIC_CHECK);
    for (let pass = 0; pass < 2; pass += 1) {
      await pool.query(variantLimitDown);
      await pool.query(guestOrderAttachDown);
      await pool.query(addressDown);
      await pool.query(optionalNamesDown);
      await pool.query(manualDown);
      await pool.query(bankPinsDown);
      await pool.query(bankProfileDown);
      await pool.query(cashOnDeliveryDown);
      await pool.query(orderDiscountsDown);
      await pool.query(down);
      expect(await addedColumns()).toEqual([]);
      expect(await automaticCheck()).toBe(AUTOMATIC_CHECK);
      expect(
        (
          await pool.query(
            "select created_at from drizzle.__drizzle_migrations order by created_at",
          )
        ).rows,
      ).toEqual(before.rows);
      await migrate(drizzle(pool), { migrationsFolder: folder });
      expect(await addedColumns()).toEqual(ADDED_COLUMNS);
      expect(await automaticCheck()).toBe(AUTOMATIC_CHECK);
    }
  });

  it("checks the four columns together, the outcome's status and a full amount", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      const { refundId } = await unresolvedRefund(client);
      const attempt = async (assignments: string, values: unknown[]) => {
        await client.query("savepoint attempt");
        try {
          await client.query(`update payment_refund set ${assignments} where id=$1`, [
            refundId,
            ...values,
          ]);
          return "accepted";
        } catch (error) {
          return (error as { constraint?: string }).constraint ?? "error";
        } finally {
          await client.query("rollback to savepoint attempt");
        }
      };
      expect(await attempt("resolution_outcome='succeeded'", [])).toBe(
        "payment_refund_resolution_check",
      );
      expect(
        await attempt(
          "status='succeeded', resolution_outcome='maybe', resolution_evidence_reference='CASE-1', resolved_at=now()",
          [],
        ),
      ).toBe("payment_refund_resolution_outcome_check");
      for (const reference of ["", "-lead", "https://x.test/a", "has space", "a".repeat(129)]) {
        expect(
          await attempt(
            "status='succeeded', resolution_outcome='succeeded', resolution_evidence_reference=$2, resolved_at=now()",
            [reference],
          ),
          reference,
        ).not.toBe("accepted");
      }
      expect(
        await attempt(
          "status='succeeded', resolution_outcome='succeeded', resolution_evidence_reference='CASE-1', resolved_at='infinity'",
          [],
        ),
      ).toBe("payment_refund_resolved_at_check");
      expect(
        await attempt(
          "status='failed', resolution_outcome='succeeded', resolution_evidence_reference='CASE-1', resolved_at=now()",
          [],
        ),
      ).toBe("payment_refund_resolution_state_check");
      expect(
        await attempt(
          "status='succeeded', resolution_outcome='not_accepted', resolution_evidence_reference='CASE-1', resolved_at=now()",
          [],
        ),
      ).toBe("payment_refund_resolution_state_check");
      expect(
        await attempt(
          "status='succeeded', resolution_outcome='succeeded', resolution_evidence_reference='CASE-1', resolved_at=created_at - interval '1 second'",
          [],
        ),
      ).toBe("payment_refund_resolution_state_check");
      expect(
        await attempt(
          "status='succeeded', resolution_outcome='succeeded', resolution_evidence_reference='WFP_case.2026:11-30', resolved_at=now()",
          [],
        ),
      ).toBe("accepted");
      expect(
        await attempt(
          "status='failed', failure_code='operator_not_accepted', resolution_outcome='not_accepted', resolution_evidence_reference='a'||repeat('b',127), resolved_at=now()",
          [],
        ),
      ).toBe("accepted");
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  it("keeps the evidence when the resolving admin is deleted and refuses a populated downgrade", async () => {
    const down = await readFile(`${folder}/${tag}.down.sql`, "utf8");
    const client = await pool.connect();
    try {
      await client.query("begin");
      const { refundId } = await unresolvedRefund(client);
      const adminId = randomUUID();
      await client.query(
        "insert into admin_user(id,email,password_hash,role) values($1,$2,'test','owner')",
        [adminId, `${adminId}@example.test`],
      );
      await client.query(
        `update payment_refund set status='succeeded', resolution_outcome='succeeded', resolution_evidence_reference='CASE-7',
        resolution_actor_admin_id=$2, resolved_at=now() where id=$1`,
        [refundId, adminId],
      );
      await client.query("delete from admin_user where id=$1", [adminId]);
      const kept = await client.query(
        "select resolution_outcome, resolution_evidence_reference, resolution_actor_admin_id, resolved_at is not null as resolved from payment_refund where id=$1",
        [refundId],
      );
      expect(kept.rows).toEqual([
        {
          resolution_outcome: "succeeded",
          resolution_evidence_reference: "CASE-7",
          resolution_actor_admin_id: null,
          resolved: true,
        },
      ]);
      await expect(client.query(down)).rejects.toThrow(/stored refund resolutions exist/);
    } finally {
      await client.query("rollback");
      client.release();
    }
    expect(await addedColumns()).toEqual(ADDED_COLUMNS);
  });
});
