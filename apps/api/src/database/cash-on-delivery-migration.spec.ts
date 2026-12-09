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
const tag = "0029_cash_on_delivery";
const variantLimitTag = "0036_variant_max_order_quantity";
const guestOrderAttachTag = "0035_guest_order_attach";
const addressTag = "0034_customer_address";
const optionalNamesTag = "0033_customer_optional_names";
const manualTag = "0032_manual_cod";
const bankPinsTag = "0031_cod_bank_profile_pins";
const bankProfileTag = "0030_cod_bank_profile_version";

const CHECK_VIOLATION = "23514";
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";

// The three status CHECKs exactly as 0004 created them: the down script must restore them byte-for-byte.
const LEGACY_STATUS_CHECKS = {
  sales_order_status_check:
    "CHECK ((status = ANY (ARRAY['awaiting_payment'::text, 'paid'::text, 'fulfilled'::text, 'cancelled'::text, 'expired'::text])))",
  order_status_change_from_status_check:
    "CHECK (((from_status IS NULL) OR (from_status = ANY (ARRAY['awaiting_payment'::text, 'paid'::text, 'fulfilled'::text, 'cancelled'::text, 'expired'::text]))))",
  order_status_change_to_status_check:
    "CHECK ((to_status = ANY (ARRAY['awaiting_payment'::text, 'paid'::text, 'fulfilled'::text, 'cancelled'::text, 'expired'::text])))",
};

const ADDED_COLUMNS = [
  "reservation.expiry_held",
  "sales_order.cod_closure_disposition",
  "sales_order.cod_closure_evidence",
  "sales_order.cod_shipment_id",
  "shipment.cod_amount",
  "shipment.cod_confirmed_amount",
  "shipment.cod_confirmed_currency",
  "shipment.cod_currency",
  "shipment.operation",
  "shipment.operation_claimed_at",
  "shipment.operation_token",
  "shipment_status_change.reason",
  "shipping_method.cod_enabled",
];

const ADDED_CONSTRAINTS = [
  "reservation_expiry_held_check",
  "sales_order_cod_closure_disposition_check",
  "sales_order_cod_closure_evidence_check",
  "sales_order_cod_closure_state_check",
  "sales_order_cod_closure_unpaid_check",
  "sales_order_cod_paid_status_check",
  "sales_order_cod_shipment_check",
  "sales_order_cod_shipment_id_fkey",
  "sales_order_cod_shipment_method_check",
  "sales_order_fulfilled_at_check",
  "sales_order_fulfilled_unpaid_paid_at_check",
  "sales_order_paid_at_check",
  "shipment_cod_amount_check",
  "shipment_cod_confirmed_amount_check",
  "shipment_operation_check",
  "shipment_operation_claim_check",
  "shipment_operation_cod_check",
  "shipment_order_id_id_key",
  "shipment_status_change_reason_check",
  "shipping_method_cod_enabled_check",
];

// The hand-written trigger functions; each trigger has its function's name. cod_payout's triggers go with the table,
// sales_order's by name. cod_payout_no_truncate uses 0011's shared append_only_refuse_truncate().
const ADDED_FUNCTIONS = [
  "cod_payout_immutable",
  "cod_payout_requires_cod_order",
  "sales_order_cod_payout_pinned",
];
const ADDED_TRIGGERS = [
  "cod_payout_immutable",
  "cod_payout_no_truncate",
  "cod_payout_requires_cod_order",
  "sales_order_cod_payout_pinned",
];

// shipment_order_id_active_key as 0006 created it, and as 0029 recreates it: a COD shipment in `returned` no longer
// holds its order (step 3 review); the down script must restore the 0006 definition byte-for-byte.
const LEGACY_ACTIVE_KEY =
  "CREATE UNIQUE INDEX shipment_order_id_active_key ON public.shipment USING btree (order_id) WHERE (status <> ALL (ARRAY['cancelled'::text, 'failed'::text]))";
const APPLIED_ACTIVE_KEY =
  "CREATE UNIQUE INDEX shipment_order_id_active_key ON public.shipment USING btree (order_id) WHERE ((status <> ALL (ARRAY['cancelled'::text, 'failed'::text])) AND (NOT ((status = 'returned'::text) AND (cod_amount IS NOT NULL))))";

interface SchemaState {
  tables: string[];
  columns: string[];
  constraints: string[];
  functions: string[];
  triggers: string[];
  indexes: string[];
  activeKey: string | undefined;
  statusChecks: Record<string, string>;
}

type Executor = pg.Pool | pg.PoolClient;

describe("cash-on-delivery migration 0029 (ADR 0063 §10, real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  let sequence = 0;

  beforeAll(async () => {
    await ensureMigrated([], { reset: true });
  });
  afterAll(async () => {
    await migrate(drizzle(pool), { migrationsFolder: folder });
    await pool.end();
  });

  async function rollBackLaterMigrations(): Promise<void> {
    await pool.query(await readFile(`${folder}/${variantLimitTag}.down.sql`, "utf8"));
    await pool.query(await readFile(`${folder}/${guestOrderAttachTag}.down.sql`, "utf8"));
    await pool.query(await readFile(`${folder}/${addressTag}.down.sql`, "utf8"));
    await pool.query(await readFile(`${folder}/${optionalNamesTag}.down.sql`, "utf8"));
    await pool.query(await readFile(`${folder}/${manualTag}.down.sql`, "utf8"));
    await pool.query(await readFile(`${folder}/${bankPinsTag}.down.sql`, "utf8"));
    await pool.query(await readFile(`${folder}/${bankProfileTag}.down.sql`, "utf8"));
  }

  async function state(): Promise<SchemaState> {
    const tables = await pool.query<{ name: string }>(
      "select tablename as name from pg_tables where schemaname='public' and tablename in ('cod_payout','cod_attention') order by 1",
    );
    const columns = await pool.query<{ name: string }>(
      `select table_name || '.' || column_name as name from information_schema.columns
       where table_schema='public' and table_name || '.' || column_name = any($1) order by 1`,
      [ADDED_COLUMNS],
    );
    const constraints = await pool.query<{ name: string }>(
      "select conname as name from pg_constraint where conname = any($1) order by 1",
      [ADDED_CONSTRAINTS],
    );
    const functions = await pool.query<{ name: string }>(
      "select proname as name from pg_proc where proname = any($1) order by 1",
      [ADDED_FUNCTIONS],
    );
    const triggers = await pool.query<{ name: string }>(
      "select tgname as name from pg_trigger where tgname = any($1) order by 1",
      [ADDED_TRIGGERS],
    );
    const indexes = await pool.query<{ name: string }>(
      "select indexname as name from pg_indexes where schemaname='public' and indexname = 'shipment_operation_claimed_at_idx'",
    );
    const activeKey = await pool.query<{ definition: string }>(
      "select indexdef as definition from pg_indexes where schemaname='public' and indexname = 'shipment_order_id_active_key'",
    );
    const checks = await pool.query<{ name: string; definition: string }>(
      "select conname as name, pg_get_constraintdef(oid) as definition from pg_constraint where conname = any($1) order by 1",
      [Object.keys(LEGACY_STATUS_CHECKS)],
    );
    return {
      tables: tables.rows.map((row) => row.name),
      columns: columns.rows.map((row) => row.name),
      constraints: constraints.rows.map((row) => row.name),
      functions: functions.rows.map((row) => row.name),
      triggers: triggers.rows.map((row) => row.name),
      indexes: indexes.rows.map((row) => row.name),
      activeKey: activeKey.rows[0]?.definition,
      statusChecks: Object.fromEntries(checks.rows.map((row) => [row.name, row.definition])),
    };
  }

  async function journal(): Promise<number[]> {
    const rows = await pool.query<{ created_at: string }>(
      "select created_at from drizzle.__drizzle_migrations order by created_at",
    );
    return rows.rows.map((row) => Number(row.created_at));
  }

  async function journalWhen(migration = tag): Promise<number> {
    const entries = (
      JSON.parse(await readFile(`${folder}/meta/_journal.json`, "utf8")) as {
        entries: { tag: string; when: number }[];
      }
    ).entries;
    const when = entries.find((entry) => entry.tag === migration)?.when;
    if (when === undefined) throw new Error(`${migration} is missing in the journal`);
    return when;
  }

  const down = () => readFile(`${folder}/${tag}.down.sql`, "utf8");

  function nextOrderNumber(): string {
    sequence += 1;
    const digits = String(sequence).padStart(8, "0");
    return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  }

  /** An order with an erased contact (no personal data needed); `awaiting_payment` unless overridden. */
  async function insertOrder(
    db: Executor,
    extra: Record<string, unknown> = {},
    hasCollection = true,
  ): Promise<string> {
    const row: Record<string, unknown> = {
      id: randomUUID(),
      number: nextOrderNumber(),
      status: "awaiting_payment",
      locale: "uk",
      currency: "UAH",
      subtotal_amount: 2500,
      shipping_total: 0,
      discount_total: 0,
      tax_total: 0,
      total_amount: 2500,
      contact_erased_at: new Date(),
      idempotency_key: randomUUID(),
      request_fingerprint: "a".repeat(64),
      expires_at: new Date(Date.now() + 3_600_000),
      ...(hasCollection && extra["payment_method"] === "cod" ? { cod_collection: "carrier" } : {}),
      ...extra,
    };
    const columns = Object.keys(row);
    await db.query(
      `insert into sales_order (${columns.join(",")}) values (${columns.map((_, index) => `$${String(index + 1)}`).join(",")})`,
      Object.values(row),
    );
    return row.id as string;
  }

  async function insertShipment(
    db: Executor,
    orderId: string,
    extra: Record<string, unknown> = {},
  ): Promise<string> {
    const row: Record<string, unknown> = {
      id: randomUUID(),
      order_id: orderId,
      provider_code: "fake",
      status: "created",
      tracking_number: `TN${String(sequence)}${randomUUID().slice(0, 8)}`,
      client_reference: "0000-0001",
      declared_value_amount: 2500,
      currency: "UAH",
      payer: "sender",
      weight_grams: 1,
      length_mm: 1,
      width_mm: 1,
      height_mm: 1,
      ...extra,
    };
    const columns = Object.keys(row);
    await db.query(
      `insert into shipment (${columns.join(",")}) values (${columns.map((_, index) => `$${String(index + 1)}`).join(",")})`,
      Object.values(row),
    );
    return row.id as string;
  }

  const COD_SHIPMENT = { cod_amount: 2500, cod_currency: "UAH" };

  /** A COD order dispatched on its own COD shipment (`fulfilled_unpaid`). */
  async function dispatchedCodOrder(
    db: Executor,
    order: Record<string, unknown> = {},
  ): Promise<{ orderId: string; shipmentId: string }> {
    const orderId = await insertOrder(db, { payment_method: "cod", ...order });
    const shipmentId = await insertShipment(db, orderId, COD_SHIPMENT);
    await db.query(
      "update sales_order set status='fulfilled_unpaid', fulfilled_at=now(), cod_shipment_id=$2 where id=$1",
      [orderId, shipmentId],
    );
    return { orderId, shipmentId };
  }

  async function insertPayout(
    db: Executor,
    orderId: string,
    shipmentId: string,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    const row: Record<string, unknown> = {
      order_id: orderId,
      shipment_id: shipmentId,
      carrier: "fake",
      waybill: `WB${randomUUID().slice(0, 8)}`,
      payout_reference: "BATCH-1",
      gross_amount: 2500,
      currency: "UAH",
      ...extra,
    };
    const columns = Object.keys(row);
    await db.query(
      `insert into cod_payout (${columns.join(",")}) values (${columns.map((_, index) => `$${String(index + 1)}`).join(",")})`,
      Object.values(row),
    );
  }

  async function insertAttention(
    db: Executor,
    orderId: string,
    extra: Record<string, unknown>,
  ): Promise<string> {
    const row: Record<string, unknown> = { id: randomUUID(), order_id: orderId, ...extra };
    const columns = Object.keys(row);
    await db.query(
      `insert into cod_attention (${columns.join(",")}) values (${columns.map((_, index) => `$${String(index + 1)}`).join(",")})`,
      Object.values(row),
    );
    return row.id as string;
  }

  /** A variant at the seeded `main` location, for reservation rows. */
  async function insertVariantAtMain(
    db: Executor,
  ): Promise<{ variantId: string; locationId: string }> {
    const suffix = randomUUID().slice(0, 8);
    const productType = await db.query<{ id: string }>(
      `insert into product_type (code, name) values ($1, '{"uk":"t"}') returning id`,
      [`cod_type_${suffix}`],
    );
    const product = await db.query<{ id: string }>(
      `insert into product (product_type_id, slug, title) values ($1, $2, '{"uk":"p"}') returning id`,
      [productType.rows[0]?.id, `cod-product-${suffix}`],
    );
    const variant = await db.query<{ id: string }>(
      `insert into variant (product_id, sku, option_signature) values ($1, $2, '') returning id`,
      [product.rows[0]?.id, `COD-${suffix.toUpperCase()}`],
    );
    const location = await db.query<{ id: string }>("select id from location where code = 'main'");
    const variantId = variant.rows[0]?.id;
    const locationId = location.rows[0]?.id;
    if (variantId === undefined || locationId === undefined) {
      throw new Error("Test setup bug: no variant or no main location");
    }
    return { variantId, locationId };
  }

  /** Runs `work` in a transaction that is always rolled back, so nothing it inserts survives. */
  async function inRolledBackTransaction<T>(
    work: (client: pg.PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("begin");
      return await work(client);
    } finally {
      await client.query("rollback");
      client.release();
    }
  }

  /**
   * The down script against evidence `prepare` inserted, inside a transaction the spec rolls back. Only for a refusal: the
   * script's own COMMIT would commit this transaction if it got that far.
   */
  async function refusedDown(prepare: (client: pg.PoolClient) => Promise<void>): Promise<unknown> {
    const script = await down();
    return inRolledBackTransaction(async (client) => {
      await prepare(client);
      return client.query(script).then(
        () => undefined,
        (error: unknown) => error,
      );
    });
  }

  /** One statement that must fail with `code` (and `constraint`, when given); undone through a savepoint. */
  async function expectRefused(
    client: pg.PoolClient,
    run: () => Promise<unknown>,
    code: string,
    constraint?: string,
  ): Promise<pg.DatabaseError> {
    await client.query("savepoint refused");
    const error = await run().then(
      () => undefined,
      (reason: unknown) => reason,
    );
    await client.query("rollback to savepoint refused");
    expect(error, `expected ${constraint ?? code}`).toBeInstanceOf(pg.DatabaseError);
    if (!(error instanceof pg.DatabaseError)) throw new Error("unreachable");
    expect(error.code, constraint ?? code).toBe(code);
    if (constraint !== undefined) expect(error.constraint).toBe(constraint);
    return error;
  }

  /** One statement that must succeed; undone through a savepoint so the next case starts clean. */
  async function expectAccepted(client: pg.PoolClient, run: () => Promise<unknown>): Promise<void> {
    await client.query("savepoint accepted");
    try {
      await run();
    } finally {
      await client.query("rollback to savepoint accepted");
    }
  }

  const APPLIED_STATUS_CHECKS = {
    sales_order_status_check:
      "CHECK ((status = ANY (ARRAY['awaiting_payment'::text, 'paid'::text, 'fulfilled'::text, 'cancelled'::text, 'expired'::text, 'fulfilled_unpaid'::text])))",
    order_status_change_from_status_check:
      "CHECK (((from_status IS NULL) OR (from_status = ANY (ARRAY['awaiting_payment'::text, 'paid'::text, 'fulfilled'::text, 'cancelled'::text, 'expired'::text, 'fulfilled_unpaid'::text]))))",
    order_status_change_to_status_check:
      "CHECK ((to_status = ANY (ARRAY['awaiting_payment'::text, 'paid'::text, 'fulfilled'::text, 'cancelled'::text, 'expired'::text, 'fulfilled_unpaid'::text])))",
  };
  const APPLIED: SchemaState = {
    tables: ["cod_attention", "cod_payout"],
    columns: ADDED_COLUMNS,
    constraints: ADDED_CONSTRAINTS,
    functions: ADDED_FUNCTIONS,
    triggers: ADDED_TRIGGERS,
    indexes: ["shipment_operation_claimed_at_idx"],
    activeKey: APPLIED_ACTIVE_KEY,
    statusChecks: APPLIED_STATUS_CHECKS,
  };
  const REMOVED: SchemaState = {
    tables: [],
    columns: [],
    constraints: [],
    functions: [],
    triggers: [],
    indexes: [],
    activeKey: LEGACY_ACTIVE_KEY,
    statusChecks: LEGACY_STATUS_CHECKS,
  };

  it("runs up, down, up, down and removes only its own objects and bookkeeping row", async () => {
    const when = await journalWhen();
    const variantLimitWhen = await journalWhen(variantLimitTag);
    const guestOrderAttachWhen = await journalWhen(guestOrderAttachTag);
    const addressWhen = await journalWhen(addressTag);
    const optionalNamesWhen = await journalWhen(optionalNamesTag);
    const manualWhen = await journalWhen(manualTag);
    const bankPinsWhen = await journalWhen(bankPinsTag);
    const bankProfileWhen = await journalWhen(bankProfileTag);
    const script = await down();
    expect(script).toContain(`created_at = ${String(when)}`);
    const applied = await journal();
    expect(applied).toContain(when);
    expect(await state(), "up").toEqual(APPLIED);

    for (let pass = 1; pass <= 2; pass += 1) {
      await rollBackLaterMigrations();
      await pool.query(script);
      expect(await state(), `pass ${String(pass)}: down`).toEqual(REMOVED);
      expect(await journal(), `pass ${String(pass)}: down journal`).toEqual(
        applied.filter(
          (createdAt) =>
            createdAt !== when &&
            createdAt !== bankProfileWhen &&
            createdAt !== bankPinsWhen &&
            createdAt !== manualWhen &&
            createdAt !== optionalNamesWhen &&
            createdAt !== guestOrderAttachWhen &&
            createdAt !== variantLimitWhen &&
            createdAt !== addressWhen,
        ),
      );
      await migrate(drizzle(pool), { migrationsFolder: folder });
      expect(await state(), `pass ${String(pass)}: up`).toEqual(APPLIED);
      expect(await journal(), `pass ${String(pass)}: up journal`).toEqual(applied);
    }
  });

  it("refuses to go up while a legacy order breaks a status invariant, and applies once the rows are repaired", async () => {
    await rollBackLaterMigrations();
    await pool.query(await down());
    const paidWithoutPaidAt = await insertOrder(pool, { status: "paid" });
    const fulfilledWithoutFulfilledAt = await insertOrder(pool, {
      status: "fulfilled",
      paid_at: new Date(),
    });
    // payment_method exists since 0026: a fork may have stored a `cod` order as `paid`.
    const codPaid = await insertOrder(
      pool,
      {
        status: "paid",
        paid_at: new Date(),
        payment_method: "cod",
      },
      false,
    );
    const before = await journal();
    await expect(migrate(drizzle(pool), { migrationsFolder: folder })).rejects.toMatchObject({
      cause: expect.objectContaining({
        message: expect.stringMatching(/^Migration 0029 refused: 3 sales_order row\(s\) break/),
      }),
    });
    // Nothing of 0029 was applied and no row was repaired.
    expect(await state()).toEqual(REMOVED);
    expect(await journal()).toEqual(before);
    const kept = await pool.query(
      "select status, paid_at is null as no_paid_at, fulfilled_at is null as no_fulfilled_at from sales_order where id = any($1) order by status",
      [[paidWithoutPaidAt, fulfilledWithoutFulfilledAt]],
    );
    expect(kept.rows).toEqual([
      { status: "fulfilled", no_paid_at: false, no_fulfilled_at: true },
      { status: "paid", no_paid_at: true, no_fulfilled_at: true },
    ]);

    // The documented remedy: set the missing times by hand (here simply now), then migrate again.
    await pool.query("update sales_order set paid_at = now() where id = $1", [paidWithoutPaidAt]);
    await pool.query("update sales_order set fulfilled_at = now() where id = $1", [
      fulfilledWithoutFulfilledAt,
    ]);
    // Here the goods went out and the money arrived: the order is `fulfilled`.
    await pool.query(
      "update sales_order set status = 'fulfilled', fulfilled_at = now() where id = $1",
      [codPaid],
    );
    await migrate(drizzle(pool), { migrationsFolder: folder });
    expect(await state()).toEqual(APPLIED);
    await pool.query("delete from sales_order where id = any($1)", [
      [paidWithoutPaidAt, fulfilledWithoutFulfilledAt, codPaid],
    ]);
  });

  describe("the down script refuses while COD state exists (one case per guard)", () => {
    const cases: {
      name: string;
      message: RegExp;
      prepare: (client: pg.PoolClient) => Promise<void>;
    }[] = [
      {
        name: "a fulfilled_unpaid order",
        message: /fulfilled_unpaid order or journal row exists/,
        prepare: async (client) => {
          await dispatchedCodOrder(client);
        },
      },
      {
        name: "a fulfilled_unpaid journal row",
        message: /fulfilled_unpaid order or journal row exists/,
        prepare: async (client) => {
          const orderId = await insertOrder(client, { payment_method: "cod" });
          await client.query(
            "insert into order_status_change (order_id, from_status, to_status, actor_type) values ($1, 'awaiting_payment', 'fulfilled_unpaid', 'admin')",
            [orderId],
          );
        },
      },
      {
        name: "a payout line",
        message: /COD payout lines exist/,
        prepare: async (client) => {
          // Settled, so the fulfilled_unpaid guard (checked first) does not answer instead.
          const { orderId, shipmentId } = await dispatchedCodOrder(client);
          await insertPayout(client, orderId, shipmentId);
          await client.query(
            "update sales_order set status='fulfilled', paid_at=now(), payment_reference='BATCH-1' where id=$1",
            [orderId],
          );
        },
      },
      {
        name: "an attention item",
        message: /COD attention items exist/,
        prepare: async (client) => {
          const orderId = await insertOrder(client, { payment_method: "cod" });
          const shipmentId = await insertShipment(client, orderId);
          await insertAttention(client, orderId, {
            code: "stale_carrier_answer",
            shipment_id: shipmentId,
          });
        },
      },
      {
        name: "a pinned COD shipment",
        message: /an order pins a COD shipment/,
        prepare: async (client) => {
          const orderId = await insertOrder(client, { payment_method: "cod" });
          const shipmentId = await insertShipment(client, orderId);
          await client.query("update sales_order set cod_shipment_id = $2 where id = $1", [
            orderId,
            shipmentId,
          ]);
        },
      },
      {
        name: "a stored closure disposition and evidence",
        message: /closure disposition or evidence is stored/,
        prepare: async (client) => {
          await insertOrder(client, {
            payment_method: "cod",
            status: "cancelled",
            cancelled_at: new Date(),
            fulfilled_at: new Date(),
            cod_closure_disposition: "lost",
            cod_closure_evidence: "CARRIER-LOSS-1",
          });
        },
      },
      {
        name: "a held reservation",
        message: /a reservation is held/,
        prepare: async (client) => {
          const { variantId, locationId } = await insertVariantAtMain(client);
          await client.query(
            "insert into reservation (variant_id, location_id, quantity, status, expires_at, expiry_held) values ($1, $2, 1, 'active', now() + interval '1 hour', true)",
            [variantId, locationId],
          );
        },
      },
      {
        name: "an open operation claim",
        message: /shipment operation claim is open/,
        prepare: async (client) => {
          const orderId = await insertOrder(client, { payment_method: "cod" });
          await insertShipment(client, orderId, {
            ...COD_SHIPMENT,
            status: "pending",
            tracking_number: null,
            operation: "create",
            operation_token: randomUUID(),
            operation_claimed_at: new Date(),
          });
        },
      },
      {
        name: "a shipment with a COD amount",
        message: /a shipment has a COD amount/,
        prepare: async (client) => {
          const orderId = await insertOrder(client, { payment_method: "cod" });
          await insertShipment(client, orderId, COD_SHIPMENT);
        },
      },
      {
        name: "a shipment journal reason",
        message: /shipment journal reason is stored/,
        prepare: async (client) => {
          const orderId = await insertOrder(client);
          const shipmentId = await insertShipment(client, orderId);
          await client.query(
            "insert into shipment_status_change (shipment_id, from_status, to_status, actor_type, reason) values ($1, 'pending', 'failed', 'admin', 'Absent at the carrier')",
            [shipmentId],
          );
        },
      },
      {
        name: "a COD-enabled shipping method",
        message: /shipping method has COD enabled/,
        prepare: async (client) => {
          await client.query(
            `insert into shipping_method (code, title, kind, provider_code, pricing, currency, country_codes, cod_enabled)
             values ('cod_method', '{"uk":"m"}', 'address', 'fake', '{"type":"flat","amount":0}', 'UAH', '{UA}', true)`,
          );
        },
      },
    ];

    for (const testCase of cases) {
      it(`refuses with ${testCase.name}`, async () => {
        const error = await refusedDown(testCase.prepare);
        expect(error).toMatchObject({ message: expect.stringMatching(testCase.message) });
        expect(await state()).toEqual(APPLIED);
      });
    }

    it("goes down with COD-free rows of the same tables (no false refusal)", async () => {
      const orderId = await insertOrder(pool, { status: "paid", paid_at: new Date() });
      const shipmentId = await insertShipment(pool, orderId);
      await pool.query(
        "insert into shipment_status_change (shipment_id, from_status, to_status, actor_type) values ($1, null, 'created', 'admin')",
        [shipmentId],
      );
      await pool.query(
        "insert into order_status_change (order_id, from_status, to_status, actor_type) values ($1, 'awaiting_payment', 'paid', 'admin')",
        [orderId],
      );
      await rollBackLaterMigrations();
      await pool.query(await down());
      expect(await state()).toEqual(REMOVED);
      await migrate(drizzle(pool), { migrationsFolder: folder });
      expect(await state()).toEqual(APPLIED);
      // The journals go only with their shipment and order (cascade).
      await pool.query("delete from shipment where id = $1", [shipmentId]);
      await pool.query("delete from sales_order where id = $1", [orderId]);
    });
  });

  it("keeps the order status invariants of ADR 0063 §2", async () => {
    await inRolledBackTransaction(async (client) => {
      await expectRefused(
        client,
        () => insertOrder(client, { status: "paid" }),
        CHECK_VIOLATION,
        "sales_order_paid_at_check",
      );
      await expectRefused(
        client,
        () => insertOrder(client, { status: "fulfilled", fulfilled_at: new Date() }),
        CHECK_VIOLATION,
        "sales_order_paid_at_check",
      );
      await expectRefused(
        client,
        () => insertOrder(client, { status: "fulfilled", paid_at: new Date() }),
        CHECK_VIOLATION,
        "sales_order_fulfilled_at_check",
      );
      await expectRefused(
        client,
        () =>
          insertOrder(client, {
            status: "fulfilled_unpaid",
            payment_method: "cod",
            fulfilled_at: new Date(),
          }),
        CHECK_VIOLATION,
        "sales_order_cod_shipment_check",
      );
      const orderId = await insertOrder(client, { payment_method: "cod" });
      const shipmentId = await insertShipment(client, orderId, COD_SHIPMENT);
      await expectRefused(
        client,
        () =>
          client.query(
            "update sales_order set status='fulfilled_unpaid', cod_shipment_id=$2 where id=$1",
            [orderId, shipmentId],
          ),
        CHECK_VIOLATION,
        "sales_order_fulfilled_at_check",
      );
      await expectAccepted(client, () =>
        client.query(
          "update sales_order set status='fulfilled_unpaid', fulfilled_at=now(), cod_shipment_id=$2 where id=$1",
          [orderId, shipmentId],
        ),
      );
      // A settled COD order has both times.
      await expectAccepted(client, () =>
        client.query(
          "update sales_order set status='fulfilled', fulfilled_at=now(), paid_at=now(), payment_reference='BATCH-1', cod_shipment_id=$2 where id=$1",
          [orderId, shipmentId],
        ),
      );
      // A dispatched, unsettled COD order has no payment time.
      await expectRefused(
        client,
        () =>
          client.query(
            "update sales_order set status='fulfilled_unpaid', fulfilled_at=now(), paid_at=now(), cod_shipment_id=$2 where id=$1",
            [orderId, shipmentId],
          ),
        CHECK_VIOLATION,
        "sales_order_fulfilled_unpaid_paid_at_check",
      );
      // A COD order is never `paid`; any other method (or none) still is.
      await expectRefused(
        client,
        () =>
          client.query("update sales_order set status='paid', paid_at=now() where id=$1", [
            orderId,
          ]),
        CHECK_VIOLATION,
        "sales_order_cod_paid_status_check",
      );
      for (const paymentMethod of ["fake", null]) {
        await expectAccepted(client, () =>
          insertOrder(client, {
            status: "paid",
            paid_at: new Date(),
            payment_method: paymentMethod,
          }),
        );
      }

      // Only a COD order pins a shipment, and only one of its own.
      const onlineOrderId = await insertOrder(client, { payment_method: "fake" });
      const onlineShipmentId = await insertShipment(client, onlineOrderId);
      await expectRefused(
        client,
        () =>
          client.query("update sales_order set cod_shipment_id=$2 where id=$1", [
            onlineOrderId,
            onlineShipmentId,
          ]),
        CHECK_VIOLATION,
        "sales_order_cod_shipment_method_check",
      );
      await expectRefused(
        client,
        () =>
          client.query("update sales_order set cod_shipment_id=$2 where id=$1", [
            orderId,
            onlineShipmentId,
          ]),
        FOREIGN_KEY_VIOLATION,
        "sales_order_cod_shipment_id_fkey",
      );
      // The pinned shipment cannot be deleted (RESTRICT).
      await client.query("update sales_order set cod_shipment_id=$2 where id=$1", [
        orderId,
        shipmentId,
      ]);
      await expectRefused(
        client,
        () => client.query("delete from shipment where id=$1", [shipmentId]),
        FOREIGN_KEY_VIOLATION,
        "sales_order_cod_shipment_id_fkey",
      );
    });
  });

  it("allows a closure disposition only on a dispatched, unpaid, cancelled COD order", async () => {
    await inRolledBackTransaction(async (client) => {
      const closed = {
        payment_method: "cod",
        status: "cancelled",
        cancelled_at: new Date(),
        fulfilled_at: new Date(),
      };
      for (const disposition of ["returned", "lost"]) {
        await expectAccepted(client, () =>
          insertOrder(client, { ...closed, cod_closure_disposition: disposition }),
        );
      }
      await expectAccepted(client, () =>
        insertOrder(client, {
          ...closed,
          cod_closure_disposition: "lost",
          cod_closure_evidence: "x".repeat(500),
        }),
      );
      await expectRefused(
        client,
        () => insertOrder(client, { ...closed, cod_closure_disposition: "not_collected" }),
        CHECK_VIOLATION,
        "sales_order_cod_closure_disposition_check",
      );
      for (const [name, extra] of [
        ["not cancelled", { status: "awaiting_payment" }],
        ["not COD", { payment_method: "fake" }],
        ["never dispatched", { fulfilled_at: null }],
      ] as const) {
        const error = await expectRefused(
          client,
          () => insertOrder(client, { ...closed, ...extra, cod_closure_disposition: "returned" }),
          CHECK_VIOLATION,
          "sales_order_cod_closure_state_check",
        );
        expect(error.constraint, name).toBe("sales_order_cod_closure_state_check");
      }
      await expectRefused(
        client,
        () =>
          insertOrder(client, {
            ...closed,
            paid_at: new Date(),
            cod_closure_disposition: "returned",
          }),
        CHECK_VIOLATION,
        "sales_order_cod_closure_unpaid_check",
      );
      for (const evidence of ["", "x".repeat(501)]) {
        await expectRefused(
          client,
          () =>
            insertOrder(client, {
              ...closed,
              cod_closure_disposition: "lost",
              cod_closure_evidence: evidence,
            }),
          CHECK_VIOLATION,
          "sales_order_cod_closure_evidence_check",
        );
      }
      await expectRefused(
        client,
        () => insertOrder(client, { ...closed, cod_closure_evidence: "CARRIER-1" }),
        CHECK_VIOLATION,
        "sales_order_cod_closure_evidence_check",
      );
    });
  });

  it("checks the hold, the claim, the COD amounts, the journal reason and the COD method flag", async () => {
    await inRolledBackTransaction(async (client) => {
      const { variantId, locationId } = await insertVariantAtMain(client);
      const reservation = (status: string) =>
        client.query(
          "insert into reservation (variant_id, location_id, quantity, status, expires_at, expiry_held) values ($1, $2, 1, $3, now() + interval '1 hour', true)",
          [variantId, locationId, status],
        );
      await expectAccepted(client, () => reservation("active"));
      for (const status of ["committed", "released", "expired"]) {
        await expectRefused(
          client,
          () => reservation(status),
          CHECK_VIOLATION,
          "reservation_expiry_held_check",
        );
      }

      const orderId = await insertOrder(client, { payment_method: "cod" });
      const claim = {
        ...COD_SHIPMENT,
        status: "pending",
        tracking_number: null,
        operation: "create",
        operation_token: randomUUID(),
        operation_claimed_at: new Date(),
      };
      await expectAccepted(client, () => insertShipment(client, orderId, claim));
      await expectAccepted(client, () =>
        insertShipment(client, orderId, { ...claim, operation: "cancel" }),
      );
      await expectRefused(
        client,
        () => insertShipment(client, orderId, { ...claim, operation: "delete" }),
        CHECK_VIOLATION,
        "shipment_operation_check",
      );
      for (const missing of ["operation_token", "operation_claimed_at"]) {
        await expectRefused(
          client,
          () => insertShipment(client, orderId, { ...claim, [missing]: null }),
          CHECK_VIOLATION,
          "shipment_operation_claim_check",
        );
      }
      await expectRefused(
        client,
        () =>
          insertShipment(client, orderId, {
            ...claim,
            operation: null,
            operation_claimed_at: null,
          }),
        CHECK_VIOLATION,
        "shipment_operation_claim_check",
      );
      await expectRefused(
        client,
        () => insertShipment(client, orderId, { ...claim, cod_amount: null, cod_currency: null }),
        CHECK_VIOLATION,
        "shipment_operation_cod_check",
      );
      for (const amounts of [
        { cod_amount: 2500, cod_currency: null },
        { cod_amount: null, cod_currency: "UAH" },
        { cod_amount: 0, cod_currency: "UAH" },
        { cod_amount: 1_000_000_000_001, cod_currency: "UAH" },
        { cod_amount: 2500, cod_currency: "uah" },
      ]) {
        await expectRefused(
          client,
          () => insertShipment(client, orderId, amounts),
          CHECK_VIOLATION,
          "shipment_cod_amount_check",
        );
      }
      await expectAccepted(client, () =>
        insertShipment(client, orderId, {
          ...COD_SHIPMENT,
          cod_confirmed_amount: 2500,
          cod_confirmed_currency: "UAH",
        }),
      );
      for (const shipment of [
        { ...COD_SHIPMENT, cod_confirmed_amount: 2500, cod_confirmed_currency: null },
        { ...COD_SHIPMENT, cod_confirmed_amount: 0, cod_confirmed_currency: "UAH" },
        { ...COD_SHIPMENT, cod_confirmed_amount: 2500, cod_confirmed_currency: "uah" },
        // A confirmed amount without the requested one: not a COD shipment.
        { cod_confirmed_amount: 2500, cod_confirmed_currency: "UAH" },
      ]) {
        await expectRefused(
          client,
          () => insertShipment(client, orderId, shipment),
          CHECK_VIOLATION,
          "shipment_cod_confirmed_amount_check",
        );
      }

      const shipmentId = await insertShipment(client, orderId);
      const journalRow = (reason: string | null) =>
        client.query(
          "insert into shipment_status_change (shipment_id, from_status, to_status, actor_type, reason) values ($1, 'pending', 'failed', 'admin', $2)",
          [shipmentId, reason],
        );
      for (const reason of [null, "x", "x".repeat(500)]) {
        await expectAccepted(client, () => journalRow(reason));
      }
      for (const reason of ["", "x".repeat(501)]) {
        await expectRefused(
          client,
          () => journalRow(reason),
          CHECK_VIOLATION,
          "shipment_status_change_reason_check",
        );
      }

      const method = (kind: string, providerCode: string | null, code: string) =>
        client.query(
          `insert into shipping_method (code, title, kind, provider_code, pricing, currency, country_codes, cod_enabled)
           values ($1, '{"uk":"m"}', $2, $3, '{"type":"flat","amount":0}', 'UAH', '{UA}', true)`,
          [code, kind, providerCode],
        );
      await expectAccepted(client, () => method("address", "fake", "cod_address"));
      await expectAccepted(client, () => method("pickup_point", "fake", "cod_point"));
      await expectRefused(
        client,
        () => method("address", null, "cod_courier"),
        CHECK_VIOLATION,
        "shipping_method_cod_enabled_check",
      );
      await expectRefused(
        client,
        () => method("store_pickup", null, "cod_store"),
        CHECK_VIOLATION,
        "shipping_method_cod_enabled_check",
      );
      const defaulted = await client.query<{ cod_enabled: boolean }>(
        `insert into shipping_method (code, title, kind, pricing, currency, country_codes)
         values ('plain', '{"uk":"m"}', 'address', '{"type":"flat","amount":0}', 'UAH', '{UA}') returning cod_enabled`,
      );
      expect(defaulted.rows).toEqual([{ cod_enabled: false }]);
    });
  });

  it("admits a payout line only for a COD order, once per order and once per waybill", async () => {
    await inRolledBackTransaction(async (client) => {
      const { orderId, shipmentId } = await dispatchedCodOrder(client);
      const onlineOrderId = await insertOrder(client, { payment_method: "fake" });
      const onlineShipmentId = await insertShipment(client, onlineOrderId);
      const trigger = await expectRefused(
        client,
        () => insertPayout(client, onlineOrderId, onlineShipmentId),
        CHECK_VIOLATION,
      );
      expect(trigger.message).toBe("cod_payout is only for a cash-on-delivery order");
      const unsetOrderId = await insertOrder(client);
      const unsetShipmentId = await insertShipment(client, unsetOrderId);
      await expectRefused(
        client,
        () => insertPayout(client, unsetOrderId, unsetShipmentId),
        CHECK_VIOLATION,
      );
      // A missing order is the foreign key's refusal, not the trigger's.
      await expectRefused(
        client,
        () => insertPayout(client, randomUUID(), shipmentId),
        FOREIGN_KEY_VIOLATION,
      );

      // The line matches its order (step 2 review): gross = total, same currency, the pinned shipment. The trigger runs
      // before the CHECKs and the foreign keys, so these are its refusals.
      const exact = await dispatchedCodOrder(client, { subtotal_amount: 1000, total_amount: 1000 });
      const otherCod = await dispatchedCodOrder(client);
      // One active shipment per order: the other one is a cancelled earlier attempt.
      const unpinnedShipmentId = await insertShipment(client, exact.orderId, {
        ...COD_SHIPMENT,
        status: "cancelled",
      });
      for (const [name, payout, message] of [
        [
          "gross 999 on total 1000",
          { ...exact, extra: { gross_amount: 999 } },
          "cod_payout gross_amount must equal the order total_amount",
        ],
        [
          "gross 1001 on total 1000",
          { ...exact, extra: { gross_amount: 1001 } },
          "cod_payout gross_amount must equal the order total_amount",
        ],
        [
          "gross above the maximum",
          { ...exact, extra: { gross_amount: 1_000_000_000_001 } },
          "cod_payout gross_amount must equal the order total_amount",
        ],
        [
          "another currency",
          { ...exact, extra: { gross_amount: 1000, currency: "EUR" } },
          "cod_payout currency must equal the order currency",
        ],
        [
          "the order's other, unpinned shipment",
          { ...exact, shipmentId: unpinnedShipmentId, extra: { gross_amount: 1000 } },
          "cod_payout shipment_id must be the order's pinned cod_shipment_id",
        ],
        [
          "another order's shipment",
          { ...exact, shipmentId: otherCod.shipmentId, extra: { gross_amount: 1000 } },
          "cod_payout shipment_id must be the order's pinned cod_shipment_id",
        ],
      ] as const) {
        const error = await expectRefused(
          client,
          () => insertPayout(client, payout.orderId, payout.shipmentId, payout.extra),
          CHECK_VIOLATION,
        );
        expect(error.message, name).toBe(message);
      }
      await expectAccepted(client, () =>
        insertPayout(client, exact.orderId, exact.shipmentId, { gross_amount: 1000 }),
      );
      // The gross CHECK still guards a zero-total COD order, where the trigger's equality holds.
      const free = await dispatchedCodOrder(client, {
        subtotal_amount: 0,
        total_amount: 0,
      });
      await expectRefused(
        client,
        () => insertPayout(client, free.orderId, free.shipmentId, { gross_amount: 0 }),
        CHECK_VIOLATION,
        "cod_payout_gross_amount_check",
      );

      for (const [extra, constraint] of [
        [{ net_amount: -1 }, "cod_payout_net_amount_check"],
        [{ net_amount: 2501 }, "cod_payout_net_amount_check"],
        [{ payout_reference: "" }, "cod_payout_payout_reference_check"],
        [{ payout_reference: " BATCH" }, "cod_payout_payout_reference_check"],
        [{ payout_reference: "BATCH " }, "cod_payout_payout_reference_check"],
        [{ payout_reference: "x".repeat(129) }, "cod_payout_payout_reference_check"],
        [{ carrier: "Fake!" }, "cod_payout_carrier_check"],
        [{ waybill: "WB 1" }, "cod_payout_waybill_check"],
      ] as const) {
        await expectRefused(
          client,
          () => insertPayout(client, orderId, shipmentId, extra),
          CHECK_VIOLATION,
          constraint,
        );
      }
      for (const extra of [
        { net_amount: 0 },
        { net_amount: 2500 },
        { payout_reference: "x".repeat(128) },
      ]) {
        await expectAccepted(client, () => insertPayout(client, orderId, shipmentId, extra));
      }

      await insertPayout(client, orderId, shipmentId, { waybill: "WB-SHARED" });
      await expectRefused(
        client,
        () => insertPayout(client, orderId, shipmentId),
        UNIQUE_VIOLATION,
        "cod_payout_order_id_key",
      );
      // One batch reference may cover several waybills, but one waybill settles one order.
      await expectAccepted(client, () =>
        insertPayout(client, otherCod.orderId, otherCod.shipmentId, { waybill: "WB-OTHER" }),
      );
      await expectRefused(
        client,
        () => insertPayout(client, otherCod.orderId, otherCod.shipmentId, { waybill: "WB-SHARED" }),
        UNIQUE_VIOLATION,
        "cod_payout_carrier_waybill_key",
      );
      await expectRefused(
        client,
        () => client.query("delete from sales_order where id=$1", [orderId]),
        FOREIGN_KEY_VIOLATION,
      );
    });
  });

  it("lets a COD shipment in returned stop holding its order; every other shipment keeps the 0006 rule (step 3 review)", async () => {
    await inRolledBackTransaction(async (client) => {
      const codOrder = await insertOrder(client, { payment_method: "cod" });
      await insertShipment(client, codOrder, { ...COD_SHIPMENT, status: "returning" });
      await expectRefused(
        client,
        () => insertShipment(client, codOrder, COD_SHIPMENT),
        UNIQUE_VIOLATION,
        "shipment_order_id_active_key",
      );
      await client.query("update shipment set status = 'returned' where order_id = $1", [codOrder]);
      await expectAccepted(client, () => insertShipment(client, codOrder, COD_SHIPMENT));

      const plainOrder = await insertOrder(client, { status: "paid", paid_at: new Date() });
      await insertShipment(client, plainOrder, { status: "returned" });
      await expectRefused(
        client,
        () => insertShipment(client, plainOrder),
        UNIQUE_VIOLATION,
        "shipment_order_id_active_key",
      );
    });
  });

  it("keeps a payout line immutable, and its order's payment method and pinned shipment (step 2 review)", async () => {
    await inRolledBackTransaction(async (client) => {
      const RESTRICT_VIOLATION = "23001";
      const { orderId, shipmentId } = await dispatchedCodOrder(client);
      const spareShipmentId = await insertShipment(client, orderId, {
        ...COD_SHIPMENT,
        status: "cancelled",
      });
      // Without a payout line the order may still be re-pinned to another of its own shipments.
      await expectAccepted(client, () =>
        client.query("update sales_order set cod_shipment_id=$2 where id=$1", [
          orderId,
          spareShipmentId,
        ]),
      );

      await insertPayout(client, orderId, shipmentId);
      for (const update of [
        "update cod_payout set net_amount = 100 where order_id = $1",
        "update cod_payout set payout_reference = payout_reference where order_id = $1",
      ]) {
        const error = await expectRefused(
          client,
          () => client.query(update, [orderId]),
          RESTRICT_VIOLATION,
        );
        expect(error.message).toBe("cod_payout is immutable: UPDATE is not allowed");
      }
      for (const update of [
        ["update sales_order set cod_shipment_id=$2 where id=$1", [orderId, spareShipmentId]],
        [
          "update sales_order set payment_method='fake', cod_collection=null where id=$1",
          [orderId],
        ],
      ] as const) {
        const error = await expectRefused(
          client,
          () => client.query(update[0], [...update[1]]),
          RESTRICT_VIOLATION,
        );
        expect(error.message).toBe(
          "sales_order payment_method and cod_shipment_id cannot change while a cod_payout line exists",
        );
      }
      // Writing the same values, or other columns, is not a change of either.
      await expectAccepted(client, () =>
        client.query(
          "update sales_order set payment_method='cod', cod_collection='carrier', cod_shipment_id=$2, status='fulfilled', paid_at=now() where id=$1",
          [orderId, shipmentId],
        ),
      );
      // DELETE is refused too (step 3 review): the settlement record is never removed, not even by test cleanup.
      const deleted = await expectRefused(
        client,
        () => client.query("delete from cod_payout where order_id = $1", [orderId]),
        RESTRICT_VIOLATION,
      );
      expect(deleted.message).toBe("cod_payout is immutable: DELETE is not allowed");
      const nulled = await expectRefused(
        client,
        () =>
          client.query("update cod_payout set created_by = null where order_id = $1", [orderId]),
        RESTRICT_VIOLATION,
      );
      expect(nulled.message).toBe("cod_payout is immutable: UPDATE is not allowed");
    });
  });

  it("lets the foreign key null the creator of a payout line when that admin user is deleted, and nothing else", async () => {
    await inRolledBackTransaction(async (client) => {
      const admin = await client.query<{ id: string }>(
        `insert into admin_user (email, password_hash, role) values ($1, 'x', 'owner') returning id`,
        [`cod-payout-${randomUUID()}@example.test`],
      );
      const adminId = admin.rows[0]?.id;
      const { orderId, shipmentId } = await dispatchedCodOrder(client);
      await insertPayout(client, orderId, shipmentId, { created_by: adminId });
      await client.query("delete from admin_user where id = $1", [adminId]);
      const line = await client.query<{ created_by: string | null; payout_reference: string }>(
        "select created_by, payout_reference from cod_payout where order_id = $1",
        [orderId],
      );
      expect(line.rows).toEqual([{ created_by: null, payout_reference: "BATCH-1" }]);
    });
  });

  it("keeps at most one open attention item per order, code, payout reference and shipment", async () => {
    await inRolledBackTransaction(async (client) => {
      const { orderId, shipmentId } = await dispatchedCodOrder(client);
      const partial = {
        code: "partial_payout",
        payout_reference: "BATCH-1",
        amount: 1000,
        currency: "UAH",
      };
      const firstId = await insertAttention(client, orderId, partial);
      await expectRefused(
        client,
        () => insertAttention(client, orderId, partial),
        UNIQUE_VIOLATION,
        "cod_attention_open_key",
      );
      await expectAccepted(client, () =>
        insertAttention(client, orderId, { ...partial, payout_reference: "BATCH-2" }),
      );
      await expectAccepted(client, () =>
        insertAttention(client, orderId, { ...partial, code: "payout_after_closure" }),
      );
      const stale = { code: "stale_carrier_answer", shipment_id: shipmentId };
      await insertAttention(client, orderId, stale);
      await expectRefused(
        client,
        () => insertAttention(client, orderId, stale),
        UNIQUE_VIOLATION,
        "cod_attention_open_key",
      );
      await expectAccepted(client, () =>
        insertAttention(client, orderId, {
          code: "waybill_returned_before_dispatch",
          shipment_id: shipmentId,
        }),
      );

      // The amount is part of the key: the same reference with another amount is a new open item; an identical one is
      // deduplicated, also through the target-less ON CONFLICT DO NOTHING the repositories use.
      await expectAccepted(client, () =>
        insertAttention(client, orderId, { ...partial, amount: 1500 }),
      );
      const insertOpen = (amount: number) =>
        client.query(
          `insert into cod_attention (order_id, code, payout_reference, amount, currency)
           values ($1, 'partial_payout', 'BATCH-1', $2, 'UAH') on conflict do nothing`,
          [orderId, amount],
        );
      expect((await insertOpen(1000)).rowCount, "identical item").toBe(0);
      expect((await insertOpen(1500)).rowCount, "same reference, another amount").toBe(1);
      expect((await insertOpen(1500)).rowCount, "that one again").toBe(0);

      // Resolved items are history: a new open item of the same kind is allowed again.
      await client.query(
        "update cod_attention set resolved_at = now(), resolution_note = 'Paid out by hand' where id = $1",
        [firstId],
      );
      await expectAccepted(client, () => insertAttention(client, orderId, partial));

      for (const [extra, constraint] of [
        [{ code: "unknown" }, "cod_attention_code_check"],
        [{ code: "partial_payout", amount: 1000, currency: "UAH" }, "cod_attention_subject_check"],
        [{ code: "payout_after_closure", payout_reference: "B" }, "cod_attention_subject_check"],
        [{ code: "cod_amount_unconfirmed" }, "cod_attention_subject_check"],
        [{ code: "waybill_returned_before_dispatch" }, "cod_attention_subject_check"],
        [{ ...partial, amount: 0 }, "cod_attention_amount_check"],
        [{ ...partial, currency: null }, "cod_attention_amount_check"],
        [{ ...partial, payout_reference: " B" }, "cod_attention_payout_reference_check"],
        [{ ...stale, resolved_at: new Date() }, "cod_attention_resolution_check"],
        [{ ...stale, resolution_note: "note" }, "cod_attention_resolution_check"],
        [
          { ...stale, resolved_at: new Date(), resolution_note: "x".repeat(501) },
          "cod_attention_resolution_note_check",
        ],
      ] as const) {
        await expectRefused(
          client,
          () => insertAttention(client, orderId, { ...extra }),
          CHECK_VIOLATION,
          constraint,
        );
      }
      // The shipment of an item belongs to the same order.
      const other = await dispatchedCodOrder(client);
      await expectRefused(
        client,
        () => insertAttention(client, orderId, { ...stale, shipment_id: other.shipmentId }),
        FOREIGN_KEY_VIOLATION,
        "cod_attention_order_id_shipment_id_fkey",
      );
    });
  });
});
