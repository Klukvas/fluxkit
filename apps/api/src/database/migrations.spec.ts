import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireTestDatabaseUrl } from "../test/env.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

/** Same value in every spec that needs the migrated schema: they run in parallel workers on one database. */
const SCHEMA_LOCK_KEY = 7_426_001;
const FULL_MIGRATION_COUNT = 37; // 0000 through 0036, inclusive.

const catalogTables = [
  "attribute",
  "attribute_option",
  "option",
  "option_value",
  "product_type",
  "product_type_attribute",
  "product_type_option",
  "category",
  "brand",
  "product",
  "product_category",
  "product_option",
  "product_option_value",
  "variant",
  "variant_option_value",
  "media",
] as const;

const adminAuthTables = ["admin_user", "admin_session"] as const;

// Creation order of 0003 (the drop order is the reverse).
const pricingInventoryTables = [
  "location",
  "price",
  "inventory_level",
  "stock_movement",
  "reservation",
] as const;

// Creation order of 0004 (the drop order is the reverse).
const cartCustomersOrdersTables = [
  "customer",
  "customer_session",
  "cart",
  "cart_item",
  "sales_order",
  "order_item",
  "order_adjustment",
  "order_status_change",
  "order_item_reservation",
  "domain_event",
] as const;

// Migration 0005 (ADR 0028): one table.
const mediaTables = ["media_upload"] as const;

const cartCustomersOrdersFunctions = [
  "order_item_immutable",
  "order_adjustment_append_only",
  "order_status_change_append_only",
] as const;

// Creation order of 0006 (ADR 0029; the drop order is the reverse).
const shippingTables = [
  "shipping_method",
  "shipping_provider_setting",
  "order_shipping",
  "shipment",
  "shipment_status_change",
] as const;

const shippingFunctions = [
  "order_shipping_immutable",
  "shipment_status_change_append_only",
] as const;

// Creation order of 0007 (ADR 0031; the drop order is the reverse). No functions or triggers.
const emailTables = ["customer_auth_token", "email_message"] as const;

// Migration 0017 (ADR 0056): shared safety state, independent of customer/outbox rows.
const emailSuppressionTables = ["email_suppression", "email_webhook_receipt"] as const;

// Creation order of 0019 (ADR 0058; the drop order is the reverse).
const integrationTables = [
  "integration_revision",
  "integration",
  "integration_credential_version",
  "integration_secret",
  "integration_merchant_baseline",
] as const;

// Creation order of 0008 (ADR 0032; the drop order is the reverse).
const paymentTables = ["payment", "payment_event", "payment_refund"] as const;

const paymentFunctions = ["payment_event_append_only"] as const;

// Creation order of 0009 (ADR 0033); it also adds sales_order.contact_erased_at and makes four contact columns nullable.
const privacyTables = ["admin_audit_event", "privacy_request"] as const;

const privacyFunctions = ["admin_audit_event_append_only"] as const;

// Creation order of 0010 (ADR 0034; the drop order is the reverse), plus the sequence of search_sync_queue.change_seq.
const searchTables = ["search_index_state", "search_sync_queue", "search_synonym_group"] as const;

// Migration 0011: a BEFORE TRUNCATE trigger on each append-only table, and the two payment list indexes.
const TRUNCATE_GUARDED_TABLES = [
  "admin_audit_event",
  "order_adjustment",
  "order_item",
  "order_shipping",
  "order_status_change",
  "payment_event",
  "shipment_status_change",
  "stock_movement",
] as const;

const PAYMENT_LIST_INDEXES = ["payment_attention_created_at_id_idx", "payment_created_at_id_idx"];

// Creation order of 0012 (ADR 0046; the drop order is the reverse).
const bannerTables = ["banner", "banner_image"] as const;

const NULLABLE_CONTACT = {
  contact_erased_at: "YES",
  email: "YES",
  first_name: "YES",
  last_name: "YES",
  phone: "YES",
};
const REQUIRED_CONTACT = { email: "NO", first_name: "NO", last_name: "NO", phone: "NO" };

describe("migrations", () => {
  // Destructive: drops the drizzle schema and every table. requireTestDatabaseUrl refuses non-"_test" databases.
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  let lockClient: pg.PoolClient;

  async function tableExists(name: string): Promise<boolean> {
    const result = await pool.query("select to_regclass($1) as name", [`public.${name}`]);
    return result.rows[0].name !== null;
  }

  async function existingCatalogTables(): Promise<string[]> {
    const present: string[] = [];
    for (const name of catalogTables) {
      if (await tableExists(name)) present.push(name);
    }
    return present;
  }

  async function existingAdminAuthTables(): Promise<string[]> {
    const present: string[] = [];
    for (const name of adminAuthTables) {
      if (await tableExists(name)) present.push(name);
    }
    return present;
  }

  async function existingPricingInventoryTables(): Promise<string[]> {
    const present: string[] = [];
    for (const name of pricingInventoryTables) {
      if (await tableExists(name)) present.push(name);
    }
    return present;
  }

  async function existingCartCustomersOrdersTables(): Promise<string[]> {
    const present: string[] = [];
    for (const name of cartCustomersOrdersTables) {
      if (await tableExists(name)) present.push(name);
    }
    return present;
  }

  async function existingMediaTables(): Promise<string[]> {
    const present: string[] = [];
    for (const name of mediaTables) {
      if (await tableExists(name)) present.push(name);
    }
    return present;
  }

  async function existingShippingTables(): Promise<string[]> {
    const present: string[] = [];
    for (const name of shippingTables) {
      if (await tableExists(name)) present.push(name);
    }
    return present;
  }

  async function existingEmailTables(): Promise<string[]> {
    const present: string[] = [];
    for (const name of emailTables) {
      if (await tableExists(name)) present.push(name);
    }
    return present;
  }

  async function existingPaymentTables(): Promise<string[]> {
    const present: string[] = [];
    for (const name of paymentTables) {
      if (await tableExists(name)) present.push(name);
    }
    return present;
  }

  async function existingPrivacyTables(): Promise<string[]> {
    const present: string[] = [];
    for (const name of privacyTables) {
      if (await tableExists(name)) present.push(name);
    }
    return present;
  }

  async function existingSearchTables(): Promise<string[]> {
    const present: string[] = [];
    for (const name of searchTables) {
      if (await tableExists(name)) present.push(name);
    }
    return present;
  }

  async function existingBannerTables(): Promise<string[]> {
    const present: string[] = [];
    for (const name of bannerTables) {
      if (await tableExists(name)) present.push(name);
    }
    return present;
  }

  /** Whether `product_type` has the nullable guide page column of 0013. */
  async function optionGuidePageColumn(): Promise<boolean> {
    const result = await pool.query(
      `select count(*)::int as count from information_schema.columns
       where table_schema = 'public' and table_name = 'product_type' and column_name = 'option_guide_page'`,
    );
    return result.rows[0].count === 1;
  }

  async function searchSequenceExists(): Promise<boolean> {
    const result = await pool.query("select to_regclass('public.search_sync_seq') as name");
    return result.rows[0].name !== null;
  }

  async function existingPrivacyFunctions(): Promise<string[]> {
    const result = await pool.query(
      "select proname from pg_proc where proname = any($1) order by proname",
      [[...privacyFunctions]],
    );
    return result.rows.map((row: { proname: string }) => row.proname);
  }

  /** The BEFORE TRUNCATE triggers of 0011 (statement level, tgtype bit 32) and their function. */
  async function truncateGuards(): Promise<{ triggers: string[]; functions: string[] }> {
    const triggers = await pool.query(
      `select t.tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid
       where not t.tgisinternal and (t.tgtype & 32) <> 0 and c.relname <> 'integration_merchant_baseline' order by 1`,
    );
    const functions = await pool.query(
      "select proname from pg_proc where proname = 'append_only_refuse_truncate'",
    );
    return {
      triggers: triggers.rows.map((row: { tgname: string }) => row.tgname),
      functions: functions.rows.map((row: { proname: string }) => row.proname),
    };
  }

  async function paymentListIndexes(): Promise<string[]> {
    const result = await pool.query(
      `select indexname from pg_indexes where schemaname = 'public'
         and indexname in ('payment_attention_created_at_id_idx', 'payment_created_at_id_idx') order by 1`,
    );
    return result.rows.map((row: { indexname: string }) => row.indexname);
  }

  /** contact_erased_at and the nullability of the four contact columns of sales_order. */
  async function orderContactShape(): Promise<Record<string, string>> {
    const result = await pool.query(
      `select column_name, is_nullable from information_schema.columns
       where table_schema = 'public' and table_name = 'sales_order'
         and column_name in ('email', 'phone', 'first_name', 'last_name', 'contact_erased_at')
       order by column_name`,
    );
    return Object.fromEntries(
      result.rows.map((row: { column_name: string; is_nullable: string }) => [
        row.column_name,
        row.is_nullable,
      ]),
    );
  }

  async function existingPaymentFunctions(): Promise<string[]> {
    const result = await pool.query(
      "select proname from pg_proc where proname = any($1) order by proname",
      [[...paymentFunctions]],
    );
    return result.rows.map((row: { proname: string }) => row.proname);
  }

  async function existingShippingFunctions(): Promise<string[]> {
    const result = await pool.query(
      "select proname from pg_proc where proname = any($1) order by proname",
      [[...shippingFunctions]],
    );
    return result.rows.map((row: { proname: string }) => row.proname);
  }

  async function existingCartCustomersOrdersFunctions(): Promise<string[]> {
    const result = await pool.query(
      "select proname from pg_proc where proname = any($1) order by proname",
      [[...cartCustomersOrdersFunctions]],
    );
    return result.rows.map((row: { proname: string }) => row.proname);
  }

  async function variantStockColumns(): Promise<string[]> {
    const result = await pool.query(
      `select column_name from information_schema.columns
       where table_schema = 'public' and table_name = 'variant'
         and column_name in ('track_inventory', 'allow_backorder') order by column_name`,
    );
    return result.rows.map((row: { column_name: string }) => row.column_name);
  }

  async function triggerFunctionExists(): Promise<boolean> {
    const result = await pool.query(
      "select count(*)::int as count from pg_proc where proname = 'stock_movement_append_only'",
    );
    return result.rows[0].count > 0;
  }

  async function auditActions(targetId: string): Promise<string[]> {
    const result = await pool.query(
      'select "action" from "admin_audit_event" where "target_id" = $1 order by "created_at"',
      [targetId],
    );
    return result.rows.map((row: { action: string }) => row.action);
  }

  async function journalRowCount(createdAt: number): Promise<number> {
    const result = await pool.query(
      'select count(*)::int as count from "drizzle"."__drizzle_migrations" where created_at = $1',
      [createdAt],
    );
    return result.rows[0].count;
  }

  async function appliedMigrationCount(): Promise<number> {
    const result = await pool.query(
      'select count(*)::int as count from "drizzle"."__drizzle_migrations"',
    );
    return result.rows[0].count;
  }

  /** "when" of a journal entry: the down script of that migration deletes exactly that bookkeeping row. */
  async function journalWhen(tag: string): Promise<number> {
    const journal = JSON.parse(
      await readFile(`${migrationsFolder}/meta/_journal.json`, "utf8"),
    ) as { entries: { tag: string; when: number }[] };
    const when = journal.entries.find((entry) => entry.tag === tag)?.when;
    if (when === undefined) throw new Error(`${tag} is missing in the journal`);
    return when;
  }

  async function rollback(file: string): Promise<void> {
    // 0019's down script also removes 0020. 0021 has its own down script and is not folded into the
    // released 0019 or 0020 files. An older file run on its own (the "refuses to drop" cases) must
    // change nothing, so it gets no chain.
    if (
      file === "0016_email_provider_pin.down.sql" ||
      file === "0017_email_suppression.down.sql" ||
      file === "0018_email_provider_routing.down.sql"
    ) {
      const variantLimitWhen = await journalWhen("0036_variant_max_order_quantity");
      if ((await journalRowCount(variantLimitWhen)) > 0) {
        await pool.query(
          await readFile(`${migrationsFolder}/0036_variant_max_order_quantity.down.sql`, "utf8"),
        );
      }
      const guestOrderAttachWhen = await journalWhen("0035_guest_order_attach");
      if ((await journalRowCount(guestOrderAttachWhen)) > 0) {
        await pool.query(
          await readFile(`${migrationsFolder}/0035_guest_order_attach.down.sql`, "utf8"),
        );
      }
      const addressWhen = await journalWhen("0034_customer_address");
      if ((await journalRowCount(addressWhen)) > 0) {
        await pool.query(
          await readFile(`${migrationsFolder}/0034_customer_address.down.sql`, "utf8"),
        );
      }
      const optionalNamesWhen = await journalWhen("0033_customer_optional_names");
      if ((await journalRowCount(optionalNamesWhen)) > 0) {
        await pool.query(
          await readFile(`${migrationsFolder}/0033_customer_optional_names.down.sql`, "utf8"),
        );
      }
      const manualWhen = await journalWhen("0032_manual_cod");
      if ((await journalRowCount(manualWhen)) > 0) {
        await pool.query(await readFile(`${migrationsFolder}/0032_manual_cod.down.sql`, "utf8"));
      }
      const bankPinsWhen = await journalWhen("0031_cod_bank_profile_pins");
      if ((await journalRowCount(bankPinsWhen)) > 0) {
        await pool.query(
          await readFile(`${migrationsFolder}/0031_cod_bank_profile_pins.down.sql`, "utf8"),
        );
      }
      const bankProfileWhen = await journalWhen("0030_cod_bank_profile_version");
      if ((await journalRowCount(bankProfileWhen)) > 0) {
        await pool.query(
          await readFile(`${migrationsFolder}/0030_cod_bank_profile_version.down.sql`, "utf8"),
        );
      }
      const cashOnDeliveryWhen = await journalWhen("0029_cash_on_delivery");
      if ((await journalRowCount(cashOnDeliveryWhen)) > 0) {
        await pool.query(
          await readFile(`${migrationsFolder}/0029_cash_on_delivery.down.sql`, "utf8"),
        );
      }
      const orderDiscountsWhen = await journalWhen("0028_order_discounts");
      if ((await journalRowCount(orderDiscountsWhen)) > 0) {
        await pool.query(
          await readFile(`${migrationsFolder}/0028_order_discounts.down.sql`, "utf8"),
        );
      }
      const refundResolutionWhen = await journalWhen("0027_payment_refund_resolution");
      if ((await journalRowCount(refundResolutionWhen)) > 0) {
        await pool.query(
          await readFile(`${migrationsFolder}/0027_payment_refund_resolution.down.sql`, "utf8"),
        );
      }
      const paymentMethodWhen = await journalWhen("0026_checkout_payment_method");
      if ((await journalRowCount(paymentMethodWhen)) > 0) {
        await pool.query(
          await readFile(`${migrationsFolder}/0026_checkout_payment_method.down.sql`, "utf8"),
        );
      }
      const baselineRewrapWhen = await journalWhen("0025_integration_baseline_rewrap");
      if ((await journalRowCount(baselineRewrapWhen)) > 0) {
        await pool.query(
          await readFile(`${migrationsFolder}/0025_integration_baseline_rewrap.down.sql`, "utf8"),
        );
      }
      const managedShippingWhen = await journalWhen("0024_managed_shipping_credentials");
      if ((await journalRowCount(managedShippingWhen)) > 0) {
        await pool.query(
          await readFile(`${migrationsFolder}/0024_managed_shipping_credentials.down.sql`, "utf8"),
        );
      }
      const managedPaymentWhen = await journalWhen("0023_managed_payment_credentials");
      if ((await journalRowCount(managedPaymentWhen)) > 0) {
        await pool.query(
          await readFile(`${migrationsFolder}/0023_managed_payment_credentials.down.sql`, "utf8"),
        );
      }
      const environmentWhen = await journalWhen("0022_integration_credential_environment");
      if ((await journalRowCount(environmentWhen)) > 0) {
        await pool.query(
          await readFile(
            `${migrationsFolder}/0022_integration_credential_environment.down.sql`,
            "utf8",
          ),
        );
      }
      const routeWhen = await journalWhen("0021_email_route_mode");
      if ((await journalRowCount(routeWhen)) > 0) {
        await pool.query(
          await readFile(`${migrationsFolder}/0021_email_route_mode.down.sql`, "utf8"),
        );
      }
      const integrationsWhen = await journalWhen("0019_integration_credentials");
      if ((await journalRowCount(integrationsWhen)) > 0) {
        await pool.query(
          await readFile(`${migrationsFolder}/0019_integration_credentials.down.sql`, "utf8"),
        );
      }
    }
    if (file === "0016_email_provider_pin.down.sql" || file === "0017_email_suppression.down.sql") {
      const routingWhen = await journalWhen("0018_email_provider_routing");
      if ((await journalRowCount(routingWhen)) > 0) {
        await pool.query(
          await readFile(`${migrationsFolder}/0018_email_provider_routing.down.sql`, "utf8"),
        );
      }
    }
    // Every older rollback chain starts with 0016. Remove the newer schema/journal first, so a later migrate cannot
    // skip 0016 because 0017's bookkeeping row survived. Respect 0017's non-empty-state refusal without cleanup.
    if (file === "0016_email_provider_pin.down.sql") {
      const suppressionWhen = await journalWhen("0017_email_suppression");
      if ((await journalRowCount(suppressionWhen)) > 0) {
        await pool.query(
          await readFile(`${migrationsFolder}/0017_email_suppression.down.sql`, "utf8"),
        );
      }
    }
    await pool.query(await readFile(`${migrationsFolder}/${file}`, "utf8"));
  }

  async function dropEverything(): Promise<void> {
    await pool.query('drop schema if exists "drizzle" cascade');
    // 0020 points email_message and integration at a credential version. Drop those links first: the tables form a cycle.
    await pool.query(
      'alter table if exists "email_message" drop constraint if exists "email_message_integration_credential_version_id_fkey"',
    );
    await pool.query(
      'alter table if exists "integration" drop constraint if exists "integration_active_outbound_version_id_fkey"',
    );
    await pool.query(
      'alter table if exists "payment" drop constraint if exists "payment_integration_credential_version_id_fkey"',
    );
    await pool.query(
      'alter table if exists "shipment" drop constraint if exists "shipment_integration_credential_version_id_fkey"',
    );
    await pool.query(
      'alter table if exists "sales_order" drop constraint if exists "sales_order_cod_bank_profile_version_id_fkey"',
    );
    await pool.query(
      'alter table if exists "shipment" drop constraint if exists "shipment_cod_bank_profile_version_id_fkey"',
    );
    await pool.query('drop table if exists "cod_bank_profile_version"');
    await pool.query('drop function if exists "cod_bank_profile_version_immutable"()');
    // Migration 0029 (ADR 0063) points sales_order at its pinned COD shipment: drop that link and the COD tables first.
    await pool.query(
      'alter table if exists "sales_order" drop constraint if exists "sales_order_cod_shipment_id_fkey"',
    );
    await pool.query('drop table if exists "cod_attention"');
    await pool.query('drop table if exists "cod_payout"');
    await pool.query('drop function if exists "cod_payout_requires_cod_order"()');
    await pool.query('drop function if exists "cod_payout_immutable"()');
    // Migration 0028 (discounts plan section 7) references order_adjustment and sales_order: it goes first.
    await pool.query('drop table if exists "order_discount"');
    await pool.query('drop function if exists "order_discount_immutable"()');
    for (const name of [...integrationTables].reverse()) {
      await pool.query(`drop table if exists "${name}"`);
    }
    await pool.query('drop table if exists "email_route_setting"');
    await pool.query('drop table if exists "email_provider_state"');
    for (const name of [...emailSuppressionTables].reverse()) {
      await pool.query(`drop table if exists "${name}"`);
    }
    for (const name of [...bannerTables].reverse()) {
      await pool.query(`drop table if exists "${name}"`);
    }
    // Reverse dependency order, no CASCADE: leftovers of a failed run must not hide a broken down script.
    for (const name of [...searchTables].reverse()) {
      await pool.query(`drop table if exists "${name}"`);
    }
    await pool.query('drop sequence if exists "search_sync_seq"');
    for (const name of [...privacyTables].reverse()) {
      await pool.query(`drop table if exists "${name}"`);
    }
    for (const name of privacyFunctions) {
      await pool.query(`drop function if exists "${name}"()`);
    }
    for (const name of [...paymentTables].reverse()) {
      await pool.query(`drop table if exists "${name}"`);
    }
    for (const name of paymentFunctions) {
      await pool.query(`drop function if exists "${name}"()`);
    }
    for (const name of [...emailTables].reverse()) {
      await pool.query(`drop table if exists "${name}"`);
    }
    for (const name of [...shippingTables].reverse()) {
      await pool.query(`drop table if exists "${name}"`);
    }
    for (const name of shippingFunctions) {
      await pool.query(`drop function if exists "${name}"()`);
    }
    for (const name of [...mediaTables].reverse()) {
      await pool.query(`drop table if exists "${name}"`);
    }
    // Migration 0034's address book depends on customer, but is not part of 0004.
    await pool.query('drop table if exists "customer_address"');
    for (const name of [...cartCustomersOrdersTables].reverse()) {
      await pool.query(`drop table if exists "${name}"`);
    }
    for (const name of cartCustomersOrdersFunctions) {
      await pool.query(`drop function if exists "${name}"()`);
    }
    // Migration 0029's order-side trigger function (free once sales_order is gone).
    await pool.query('drop function if exists "sales_order_cod_payout_pinned"()');
    for (const name of [...pricingInventoryTables].reverse()) {
      await pool.query(`drop table if exists "${name}"`);
    }
    await pool.query('drop function if exists "stock_movement_append_only"()');
    for (const name of [...adminAuthTables].reverse()) {
      await pool.query(`drop table if exists "${name}"`);
    }
    for (const name of [...catalogTables].reverse()) {
      await pool.query(`drop table if exists "${name}"`);
    }
    await pool.query('drop table if exists "health_check"');
    // Used by triggers on tables of 0003 to 0009 (migration 0011), so it can only go once they are gone.
    await pool.query('drop function if exists "append_only_refuse_truncate"()');
    await pool.query('drop function if exists "public"."sales_order_cod_bank_pin_guard"()');
    await pool.query('drop function if exists "public"."shipment_cod_bank_pin_guard"()');
  }

  beforeAll(async () => {
    lockClient = await pool.connect();
    await lockClient.query("select pg_advisory_lock($1)", [SCHEMA_LOCK_KEY]);
    await dropEverything();
  }, 120_000);

  afterAll(async () => {
    try {
      await dropEverything();
    } finally {
      await lockClient.query("select pg_advisory_unlock($1)", [SCHEMA_LOCK_KEY]);
      lockClient.release();
      await pool.end();
    }
  });

  it("0017 creates empty suppression/receipt tables and runs up/down/up/down with its exact journal row", async () => {
    const when = await journalWhen("0017_email_suppression");
    const previousWhen = await journalWhen("0016_email_provider_pin");
    for (let pass = 1; pass <= 2; pass += 1) {
      await migrate(drizzle(pool), { migrationsFolder });
      expect(await appliedMigrationCount(), `0017 pass ${pass}: up`).toBe(FULL_MIGRATION_COUNT);
      expect(await journalRowCount(when), `0017 pass ${pass}: up journal`).toBe(1);
      for (const [table, columns] of [
        [
          "email_suppression",
          ["id", "to_address", "reason", "source_provider", "first_seen_at", "last_seen_at"],
        ],
        [
          "email_webhook_receipt",
          ["provider_code", "event_key", "to_address", "event_at", "received_at"],
        ],
      ] as const) {
        expect(await tableExists(table), `0017 pass ${pass}: ${table}`).toBe(true);
        expect((await pool.query(`select count(*)::int total from "${table}"`)).rows).toEqual([
          { total: 0 },
        ]);
        const found = await pool.query<{ column_name: string }>(
          "select column_name from information_schema.columns where table_schema='public' and table_name=$1 order by ordinal_position",
          [table],
        );
        expect(found.rows.map((row) => row.column_name)).toEqual([...columns]);
      }
      await rollback("0017_email_suppression.down.sql");
      expect(await appliedMigrationCount(), `0017 pass ${pass}: down`).toBe(17);
      expect(await journalRowCount(when), `0017 pass ${pass}: down journal`).toBe(0);
      expect(await journalRowCount(previousWhen), `0017 pass ${pass}: preserves 0016 journal`).toBe(
        1,
      );
      for (const table of emailSuppressionTables) expect(await tableExists(table)).toBe(false);
      const targetCheck = await pool.query<{ definition: string }>(
        "select pg_get_constraintdef(oid) definition from pg_constraint where conname='admin_audit_event_target_kind_check'",
      );
      expect(targetCheck.rows[0]?.definition).not.toContain("email_suppression");
    }
  });

  it("0016 backfills conservatively, refuses unsafe rollback, and runs up/down/up/down", async () => {
    await migrate(drizzle(pool), { migrationsFolder });
    const when = await journalWhen("0016_email_provider_pin");
    const id = randomUUID();
    const unattemptedId = randomUUID();
    const finalId = randomUUID();
    const ids = [id, unattemptedId, finalId];
    const legacyRows = async () =>
      (
        await pool.query(
          `select to_jsonb(t) - 'pinned_provider_code' - 'pinned_at' - 'route_provider_code'
             - 'integration_credential_version_id' - 'assigned_provider_code' as row
           from email_message t where id = any($1) order by id`,
          [ids],
        )
      ).rows;
    const rejectDown = async (message: string) => {
      const client = await pool.connect();
      try {
        await expect(
          client.query(
            await readFile(`${migrationsFolder}/0016_email_provider_pin.down.sql`, "utf8"),
          ),
        ).rejects.toMatchObject({ code: "P0001", message });
      } finally {
        await client.query("rollback");
        client.release();
      }
    };
    try {
      await rollback("0016_email_provider_pin.down.sql");
      for (let pass = 0; pass < 2; pass++) {
        await pool.query(
          `insert into email_message (id, template_key, template_version, locale, to_address,
          recipient_kind, variables, attempts, provider_code, created_at, updated_at, deadline_at)
          values ($1, 'admin.test', 1, 'en', 'migration@example.net', 'admin', '{}', 1, null,
          '2030-01-01T10:00:00Z', '2030-01-01T10:01:00Z', '2030-01-01T22:00:00Z')`,
          [id],
        );
        await pool.query(
          `insert into email_message (id, template_key, template_version, locale, to_address,
           recipient_kind, variables, status, attempts, provider_code, created_at, deadline_at)
           values ($1, 'admin.test', 1, 'en', 'migration@example.net', 'admin', '{}',
             'pending', 0, 'fake', '2030-01-01T10:00:00Z', '2030-01-01T22:00:00Z'),
             ($2, 'admin.test', 1, 'en', 'migration@example.net', 'admin', '{}',
             'cancelled', 1, null, '2030-01-01T10:00:00Z', '2030-01-01T22:00:00Z')`,
          [unattemptedId, finalId],
        );
        // Cover both kinds of open attempted mail; the old schema requires a lease for sending.
        if (pass === 1) {
          await pool.query(
            "update email_message set status = 'sending', lease_until = '2030-01-01T10:03:00Z' where id = $1",
            [id],
          );
        }
        const beforeRefusal = await legacyRows();
        await expect(migrate(drizzle(pool), { migrationsFolder })).rejects.toMatchObject({
          cause: { code: "P0001", message: "email_pin_backfill_provider_missing" },
        });
        expect(await journalRowCount(when)).toBe(0);
        expect(await appliedMigrationCount()).toBe(16);
        expect(await legacyRows()).toEqual(beforeRefusal);
        await pool.query("update email_message set provider_code = 'fake' where id = $1", [id]);
        const beforeUp = await legacyRows();
        await migrate(drizzle(pool), { migrationsFolder });
        expect(await journalRowCount(when)).toBe(1);
        expect(await appliedMigrationCount()).toBe(FULL_MIGRATION_COUNT);
        expect(await legacyRows()).toEqual(beforeUp);
        const row = await pool.query(
          "select pinned_provider_code, pinned_at from email_message where id = $1",
          [id],
        );
        expect(row.rows).toEqual([
          { pinned_provider_code: "fake", pinned_at: new Date("2030-01-01T10:01:00Z") },
        ]);
        expect(
          (
            await pool.query(
              "select pinned_provider_code, pinned_at from email_message where id = any($1)",
              [[unattemptedId, finalId]],
            )
          ).rows,
        ).toEqual([
          { pinned_provider_code: null, pinned_at: null },
          { pinned_provider_code: null, pinned_at: null },
        ]);
        expect(
          (
            await pool.query(
              "select integration_credential_version_id from email_message where id = any($1) order by id",
              [ids],
            )
          ).rows,
        ).toEqual([
          { integration_credential_version_id: null },
          { integration_credential_version_id: null },
          { integration_credential_version_id: null },
        ]);
        const beforeDownRefusal = await legacyRows();
        await rejectDown("email_pin_rollback_incompatible");
        expect(await journalRowCount(when)).toBe(1);
        expect(await legacyRows()).toEqual(beforeDownRefusal);
        await pool.query(
          "update email_message set status = 'sent', lease_until = null, sent_at = now(), provider_message_id = '<Opaque@SMTP.example>' where id = $1",
          [id],
        );
        const beforeIdRefusal = await legacyRows();
        await rejectDown("provider_message_id_rollback_incompatible");
        expect(await journalRowCount(when)).toBe(1);
        expect(await legacyRows()).toEqual(beforeIdRefusal);
        await pool.query(
          "update email_message set provider_message_id = 'legacy-id' where id = $1",
          [id],
        );
        const beforeDown = await legacyRows();
        await rollback("0016_email_provider_pin.down.sql");
        expect(await journalRowCount(when)).toBe(0);
        expect(await appliedMigrationCount()).toBe(16);
        expect(await legacyRows()).toEqual(beforeDown);
        expect(
          (
            await pool.query(
              `select column_name from information_schema.columns where table_schema = 'public'
               and table_name = 'email_message' and column_name in ('pinned_at', 'pinned_provider_code')`,
            )
          ).rows,
        ).toEqual([]);
        const retained = await pool.query(
          "select provider_message_id from email_message where id = $1",
          [id],
        );
        expect(retained.rows).toEqual([{ provider_message_id: "legacy-id" }]);
        await pool.query("delete from email_message where id = any($1)", [ids]);
      }
    } finally {
      await pool.query("delete from email_message where id = any($1)", [ids]);
      await migrate(drizzle(pool), { migrationsFolder });
    }
  });

  it("bounds reserved at one billion and restores the old check through up, down, up, down", async () => {
    await migrate(drizzle(pool), { migrationsFolder });
    try {
      const type = await pool.query<{ id: string }>(
        `insert into "product_type" (code, name) values ('reserved_bound', '{"uk":"Type"}') returning id`,
      );
      const product = await pool.query<{ id: string }>(
        `insert into "product" (product_type_id, slug, title) values ($1, 'reserved-bound', '{"uk":"Product"}') returning id`,
        [type.rows[0]?.id],
      );
      const variant = await pool.query<{ id: string }>(
        `insert into "variant" (product_id, sku, option_signature) values ($1, 'RESERVED-BOUND', '') returning id`,
        [product.rows[0]?.id],
      );
      await pool.query(
        `insert into "inventory_level" (variant_id, location_id, on_hand, reserved)
         select $1, id, 0, 1000000000 from "location" where code = 'main'`,
        [variant.rows[0]?.id],
      );
      const setReserved = (quantity: number) =>
        pool.query(`update "inventory_level" set reserved = $1 where variant_id = $2`, [
          quantity,
          variant.rows[0]?.id,
        ]);
      for (let pass = 1; pass <= 2; pass += 1) {
        await expect(setReserved(1000000001)).rejects.toMatchObject({
          code: "23514",
          constraint: "inventory_level_reserved_check",
        });
        await expect(setReserved(-1)).rejects.toMatchObject({ code: "23514" });
        await setReserved(1000000000);
        const when = await journalWhen("0015_inventory_reserved_upper_bound");
        expect(await journalRowCount(when)).toBe(1);
        await rollback("0016_email_provider_pin.down.sql");
        await rollback("0015_inventory_reserved_upper_bound.down.sql");
        expect(await journalRowCount(when)).toBe(0);
        expect(await appliedMigrationCount()).toBe(15);
        await setReserved(1000000001);
        await expect(migrate(drizzle(pool), { migrationsFolder })).rejects.toMatchObject({
          cause: {
            code: "P0001",
            message:
              "Cannot apply 0015_inventory_reserved_upper_bound: inventory_level.reserved exceeds 1000000000; reconcile inventory before retrying.",
          },
        });
        expect(await journalRowCount(when)).toBe(0);
        expect(await appliedMigrationCount()).toBe(15);
        const preserved = await pool.query<{ reserved: number }>(
          `select reserved from "inventory_level" where variant_id = $1`,
          [variant.rows[0]?.id],
        );
        expect(preserved.rows).toEqual([{ reserved: 1000000001 }]);
        await expect(setReserved(-1)).rejects.toMatchObject({ code: "23514" });
        await setReserved(1000000000);
        if (pass === 1) await migrate(drizzle(pool), { migrationsFolder });
      }
    } finally {
      await dropEverything();
    }
  });

  // Eighteen migrations applied and rolled back twice with data: it needs about 20 s on a slow runner, which was the default limit (CI "deleted" matrix jobs failed on it).
  it("applies 0000 to 0017, rolls back 0017 then 0016 then 0015 then 0014 before 0013 (twice, with data), 0012 (twice, with data), 0011 (twice, with data), 0010, 0009, 0008, 0007, 0006, 0005, 0004, 0003, 0002, 0001 then 0000, applies again and rolls back again", async () => {
    expect(await tableExists("health_check")).toBe(false);
    expect(await existingCatalogTables()).toEqual([]);
    expect(await existingAdminAuthTables()).toEqual([]);
    expect(await existingPricingInventoryTables()).toEqual([]);
    expect(await existingCartCustomersOrdersTables()).toEqual([]);

    // "when" of the journal entries: each down script must delete exactly its own bookkeeping row.
    const journal = JSON.parse(
      await readFile(`${migrationsFolder}/meta/_journal.json`, "utf8"),
    ) as {
      entries: { tag: string; when: number }[];
    };
    const whenOf = (tag: string): number => {
      const when = journal.entries.find((entry) => entry.tag === tag)?.when;
      if (when === undefined) throw new Error(`${tag} is missing in the journal`);
      return when;
    };
    const adminAuthWhen = whenOf("0002_admin_auth");
    const pricingInventoryWhen = whenOf("0003_pricing_inventory");
    const cartCustomersOrdersWhen = whenOf("0004_cart_customers_orders");
    const mediaWhen = whenOf("0005_media_upload");
    const shippingWhen = whenOf("0006_shipping");
    const emailWhen = whenOf("0007_email");
    const paymentWhen = whenOf("0008_payments");
    const privacyWhen = whenOf("0009_privacy");
    const searchWhen = whenOf("0010_search");
    const truncateWhen = whenOf("0011_append_only_truncate_payment_list");
    const bannerWhen = whenOf("0012_banner");
    const optionGuideWhen = whenOf("0013_product_type_option_guide_page");
    // Every migration applied: 0011's guards plus the one 0028 adds to its own order_discount table.
    const TRUNCATE_GUARDS = {
      triggers: [
        ...TRUNCATE_GUARDED_TABLES,
        "order_discount",
        "cod_payout",
        "cod_bank_profile_version",
      ]
        .map((table) => `${table}_no_truncate`)
        .sort(),
      functions: ["append_only_refuse_truncate"],
    };

    for (let round = 1; round <= 2; round += 1) {
      await migrate(drizzle(pool), { migrationsFolder });
      expect(await tableExists("health_check"), `round ${round}: up`).toBe(true);
      expect(await existingCatalogTables(), `round ${round}: up`).toEqual([...catalogTables]);
      expect(await existingAdminAuthTables(), `round ${round}: up`).toEqual([...adminAuthTables]);
      expect(await existingPricingInventoryTables(), `round ${round}: up`).toEqual([
        ...pricingInventoryTables,
      ]);
      expect(await existingCartCustomersOrdersTables(), `round ${round}: up`).toEqual([
        ...cartCustomersOrdersTables,
      ]);
      expect(await tableExists("customer_address"), `round ${round}: up`).toBe(true);
      expect(await existingCartCustomersOrdersFunctions(), `round ${round}: up`).toEqual(
        [...cartCustomersOrdersFunctions].sort(),
      );
      expect(await variantStockColumns(), `round ${round}: up`).toEqual([
        "allow_backorder",
        "track_inventory",
      ]);
      expect(await appliedMigrationCount(), `round ${round}: up`).toBe(FULL_MIGRATION_COUNT);
      expect(await tableExists("cod_bank_profile_version")).toBe(true);
      expect(await journalRowCount(cartCustomersOrdersWhen), `round ${round}: up`).toBe(1);
      expect(await existingMediaTables(), `round ${round}: up`).toEqual([...mediaTables]);
      expect(await journalRowCount(mediaWhen), `round ${round}: up`).toBe(1);
      expect(await existingShippingTables(), `round ${round}: up`).toEqual([...shippingTables]);
      expect(await existingShippingFunctions(), `round ${round}: up`).toEqual(
        [...shippingFunctions].sort(),
      );
      expect(await journalRowCount(shippingWhen), `round ${round}: up`).toBe(1);
      expect(await existingEmailTables(), `round ${round}: up`).toEqual([...emailTables]);
      for (const table of emailSuppressionTables)
        expect(await tableExists(table), `round ${round}: up ${table}`).toBe(true);
      expect(await journalRowCount(emailWhen), `round ${round}: up`).toBe(1);
      expect(await existingPaymentTables(), `round ${round}: up`).toEqual([...paymentTables]);
      expect(await existingPaymentFunctions(), `round ${round}: up`).toEqual([...paymentFunctions]);
      expect(await journalRowCount(paymentWhen), `round ${round}: up`).toBe(1);
      expect(await existingPrivacyTables(), `round ${round}: up`).toEqual([...privacyTables]);
      expect(await existingPrivacyFunctions(), `round ${round}: up`).toEqual([...privacyFunctions]);
      expect(await orderContactShape(), `round ${round}: up`).toEqual(NULLABLE_CONTACT);
      expect(await journalRowCount(privacyWhen), `round ${round}: up`).toBe(1);
      expect(await existingSearchTables(), `round ${round}: up`).toEqual([...searchTables]);
      expect(await searchSequenceExists(), `round ${round}: up`).toBe(true);
      expect(await journalRowCount(searchWhen), `round ${round}: up`).toBe(1);
      expect(await truncateGuards(), `round ${round}: up`).toEqual(TRUNCATE_GUARDS);
      expect(await paymentListIndexes(), `round ${round}: up`).toEqual(PAYMENT_LIST_INDEXES);
      expect(await journalRowCount(truncateWhen), `round ${round}: up`).toBe(1);
      expect(await existingBannerTables(), `round ${round}: up`).toEqual([...bannerTables]);
      expect(await journalRowCount(bannerWhen), `round ${round}: up`).toBe(1);
      expect(await optionGuidePageColumn(), `round ${round}: up`).toBe(true);
      expect(await journalRowCount(optionGuideWhen), `round ${round}: up`).toBe(1);

      // Down 0013 only, with data present: a product type with a guide page. The column, its CHECK and the journal row
      // go; the type stays. Then up again (the type comes back without a guide page, and the CHECK is back).
      for (let pass = 1; pass <= 2; pass += 1) {
        const typeCode = `guide_probe_${round}_${pass}`;
        await pool.query(
          `insert into "product_type" ("code", "name", "option_guide_page") values ($1, '{"uk":"Тип"}'::jsonb, 'size-guide')`,
          [typeCode],
        );
        const label = `round ${round}: down 0013 (pass ${pass})`;
        await rollback("0016_email_provider_pin.down.sql");
        await rollback("0015_inventory_reserved_upper_bound.down.sql");
        await rollback("0014_split_listing.down.sql");
        await rollback("0013_product_type_option_guide_page.down.sql");
        expect(await optionGuidePageColumn(), label).toBe(false);
        expect(await appliedMigrationCount(), label).toBe(13);
        expect(await journalRowCount(optionGuideWhen), label).toBe(0);
        expect(await journalRowCount(bannerWhen), label).toBe(1);
        const kept = await pool.query(
          `select count(*)::int as count from "product_type" where "code" = $1`,
          [typeCode],
        );
        expect(kept.rows[0].count, label).toBe(1);

        // Up again: only 0013 through 0017 may run. This fails if the down script forgot its bookkeeping row.
        await migrate(drizzle(pool), { migrationsFolder });
        const reUp = `round ${round}: re-up 0013 (pass ${pass})`;
        expect(await optionGuidePageColumn(), reUp).toBe(true);
        expect(await appliedMigrationCount(), reUp).toBe(FULL_MIGRATION_COUNT);
        const restored = await pool.query<{ page: string | null }>(
          `select "option_guide_page" as page from "product_type" where "code" = $1`,
          [typeCode],
        );
        expect(restored.rows[0]?.page, reUp).toBeNull();
        await expect(
          pool.query(
            `update "product_type" set "option_guide_page" = 'Size Guide' where "code" = $1`,
            [typeCode],
          ),
          reUp,
        ).rejects.toMatchObject({ code: "23514" });
        await pool.query(`delete from "product_type" where "code" = $1`, [typeCode]);
      }

      // Down 0012 only, with data present: a banner with its default picture and a locale picture. Both tables and the
      // journal row go (banner_image first: it references banner); the uploads stay, still attached. Then up again.
      const uploads = await pool.query<{ id: string }>(
        `insert into "media_upload" ("storage_key", "content_type", "byte_size", "width", "height", "sha256", "first_attached_at")
         select md5(random()::text) || '.png', 'image/png', 10, 2, 1, repeat('a', 64), now() from generate_series(1, 2)
         returning "id"`,
      );
      const uploadIds = uploads.rows.map((row) => row.id);
      for (let pass = 1; pass <= 2; pass += 1) {
        const banner = await pool.query<{ id: string }>(
          `insert into "banner" ("title", "image_upload_id", "link", "position", "is_active")
           values ('{"uk":"Банер"}'::jsonb, $1, '/catalog', 0, true) returning "id"`,
          [uploadIds[0]],
        );
        await pool.query(
          `insert into "banner_image" ("banner_id", "locale", "image_upload_id") values ($1, 'en', $2)`,
          [banner.rows[0]?.id, uploadIds[1]],
        );
        const label = `round ${round}: down 0012 (pass ${pass})`;
        await rollback("0016_email_provider_pin.down.sql");
        await rollback("0015_inventory_reserved_upper_bound.down.sql");
        await rollback("0014_split_listing.down.sql");
        await rollback("0013_product_type_option_guide_page.down.sql");
        await rollback("0012_banner.down.sql");
        expect(await existingBannerTables(), label).toEqual([]);
        expect(await appliedMigrationCount(), label).toBe(12);
        expect(await journalRowCount(bannerWhen), label).toBe(0);
        expect(await journalRowCount(truncateWhen), label).toBe(1);
        const kept = await pool.query(
          `select count(*)::int as count from "media_upload" where "id" = any($1) and "first_attached_at" is not null`,
          [uploadIds],
        );
        expect(kept.rows[0].count, label).toBe(2);

        // Up again: only 0012 may run. This fails if the down script forgot its bookkeeping row.
        await migrate(drizzle(pool), { migrationsFolder });
        expect(await existingBannerTables(), `round ${round}: re-up 0012 (pass ${pass})`).toEqual([
          ...bannerTables,
        ]);
        expect(await appliedMigrationCount(), `round ${round}: re-up 0012 (pass ${pass})`).toBe(
          FULL_MIGRATION_COUNT,
        );
      }
      await pool.query(`delete from "banner"`);
      await pool.query(`delete from "media_upload" where "id" = any($1)`, [uploadIds]);

      // Down 0011 only, with data present: an audit event of the new action admin_user.activated and a payment journal
      // row. The triggers, their function, the two indexes and the journal row go; every row stays. Then up and down
      // again (the down script refuses nothing: 0011 added no CHECK value).
      const auditTarget = randomUUID();
      await pool.query(
        `insert into "admin_audit_event" ("action", "target_kind", "target_id", "detail")
         values ('admin_user.activated', 'admin_user', $1, '{}'::jsonb)`,
        [auditTarget],
      );
      for (let pass = 1; pass <= 2; pass += 1) {
        const label = `round ${round}: down 0011 (pass ${pass})`;
        await rollback("0016_email_provider_pin.down.sql");
        await rollback("0015_inventory_reserved_upper_bound.down.sql");
        await rollback("0014_split_listing.down.sql");
        await rollback("0013_product_type_option_guide_page.down.sql");
        await rollback("0012_banner.down.sql");
        await rollback("0011_append_only_truncate_payment_list.down.sql");
        expect(await truncateGuards(), label).toEqual({ triggers: [], functions: [] });
        expect(await paymentListIndexes(), label).toEqual([]);
        expect(await appliedMigrationCount(), label).toBe(11);
        expect(await journalRowCount(truncateWhen), label).toBe(0);
        expect(await journalRowCount(searchWhen), label).toBe(1);
        expect(await auditActions(auditTarget), label).toEqual(["admin_user.activated"]);

        // Up again: only 0011 may run. This fails if the down script forgot its bookkeeping row.
        await migrate(drizzle(pool), { migrationsFolder });
        expect(await truncateGuards(), `round ${round}: re-up 0011 (pass ${pass})`).toEqual(
          TRUNCATE_GUARDS,
        );
        expect(await paymentListIndexes(), `round ${round}: re-up 0011 (pass ${pass})`).toEqual(
          PAYMENT_LIST_INDEXES,
        );
        expect(await appliedMigrationCount(), `round ${round}: re-up 0011 (pass ${pass})`).toBe(
          FULL_MIGRATION_COUNT,
        );
        expect(
          await auditActions(auditTarget),
          `round ${round}: re-up 0011 (pass ${pass})`,
        ).toEqual(["admin_user.activated"]);
      }

      // Down 0010 (after 0011): its tables, sequence and journal row are gone, 0009 stays applied.
      await rollback("0016_email_provider_pin.down.sql");
      await rollback("0015_inventory_reserved_upper_bound.down.sql");
      await rollback("0014_split_listing.down.sql");
      await rollback("0013_product_type_option_guide_page.down.sql");
      await rollback("0012_banner.down.sql");
      await rollback("0011_append_only_truncate_payment_list.down.sql");
      await rollback("0010_search.down.sql");
      expect(await existingSearchTables(), `round ${round}: down 0010`).toEqual([]);
      expect(await searchSequenceExists(), `round ${round}: down 0010`).toBe(false);
      expect(await existingPrivacyTables(), `round ${round}: down 0010`).toEqual([
        ...privacyTables,
      ]);
      expect(await appliedMigrationCount(), `round ${round}: down 0010`).toBe(10);
      expect(await journalRowCount(searchWhen), `round ${round}: down 0010`).toBe(0);
      expect(await journalRowCount(privacyWhen), `round ${round}: down 0010`).toBe(1);

      // Up again: only 0010 and the later ones rolled back with it may run. This fails if the down script forgot its bookkeeping row.
      await migrate(drizzle(pool), { migrationsFolder });
      expect(await existingSearchTables(), `round ${round}: re-up 0010`).toEqual([...searchTables]);
      expect(await searchSequenceExists(), `round ${round}: re-up 0010`).toBe(true);
      expect(await appliedMigrationCount(), `round ${round}: re-up 0010`).toBe(
        FULL_MIGRATION_COUNT,
      );
      expect(await journalRowCount(searchWhen), `round ${round}: re-up 0010`).toBe(1);

      // Down 0009 only: its tables, function, column and journal row are gone, the contact columns are NOT NULL again.
      await rollback("0016_email_provider_pin.down.sql");
      await rollback("0015_inventory_reserved_upper_bound.down.sql");
      await rollback("0014_split_listing.down.sql");
      await rollback("0013_product_type_option_guide_page.down.sql");
      await rollback("0012_banner.down.sql");
      await rollback("0011_append_only_truncate_payment_list.down.sql");
      await rollback("0010_search.down.sql");
      await rollback("0009_privacy.down.sql");
      expect(await existingPrivacyTables(), `round ${round}: down 0009`).toEqual([]);
      expect(await existingPrivacyFunctions(), `round ${round}: down 0009`).toEqual([]);
      expect(await orderContactShape(), `round ${round}: down 0009`).toEqual(REQUIRED_CONTACT);
      expect(await existingPaymentTables(), `round ${round}: down 0009`).toEqual([
        ...paymentTables,
      ]);
      expect(await existingPaymentFunctions(), `round ${round}: down 0009`).toEqual([
        ...paymentFunctions,
      ]);
      expect(await appliedMigrationCount(), `round ${round}: down 0009`).toBe(9);
      expect(await journalRowCount(privacyWhen), `round ${round}: down 0009`).toBe(0);
      expect(await journalRowCount(paymentWhen), `round ${round}: down 0009`).toBe(1);

      // Up again: only 0009 and the later ones rolled back with it may run. This fails if the down script forgot its bookkeeping row.
      await migrate(drizzle(pool), { migrationsFolder });
      expect(await existingPrivacyTables(), `round ${round}: re-up 0009`).toEqual([
        ...privacyTables,
      ]);
      expect(await orderContactShape(), `round ${round}: re-up 0009`).toEqual(NULLABLE_CONTACT);
      expect(await appliedMigrationCount(), `round ${round}: re-up 0009`).toBe(
        FULL_MIGRATION_COUNT,
      );
      expect(await journalRowCount(privacyWhen), `round ${round}: re-up 0009`).toBe(1);

      // Down 0008 only: its tables, function and journal row are gone, everything else stays applied.
      await rollback("0016_email_provider_pin.down.sql");
      await rollback("0015_inventory_reserved_upper_bound.down.sql");
      await rollback("0014_split_listing.down.sql");
      await rollback("0013_product_type_option_guide_page.down.sql");
      await rollback("0012_banner.down.sql");
      await rollback("0011_append_only_truncate_payment_list.down.sql");
      await rollback("0010_search.down.sql");
      await rollback("0009_privacy.down.sql");
      await rollback("0008_payments.down.sql");
      expect(await existingPaymentTables(), `round ${round}: down 0008`).toEqual([]);
      expect(await existingPaymentFunctions(), `round ${round}: down 0008`).toEqual([]);
      expect(await existingEmailTables(), `round ${round}: down 0008`).toEqual([...emailTables]);
      expect(await existingCartCustomersOrdersTables(), `round ${round}: down 0008`).toEqual([
        ...cartCustomersOrdersTables,
      ]);
      expect(await existingCartCustomersOrdersFunctions(), `round ${round}: down 0008`).toEqual(
        [...cartCustomersOrdersFunctions].sort(),
      );
      expect(await existingShippingFunctions(), `round ${round}: down 0008`).toEqual(
        [...shippingFunctions].sort(),
      );
      expect(await appliedMigrationCount(), `round ${round}: down 0008`).toBe(8);
      expect(await journalRowCount(paymentWhen), `round ${round}: down 0008`).toBe(0);
      expect(await journalRowCount(emailWhen), `round ${round}: down 0008`).toBe(1);

      // Up again: only 0008 and the later ones rolled back with it may run. This fails if the down script forgot its bookkeeping row.
      await migrate(drizzle(pool), { migrationsFolder });
      expect(await existingPaymentTables(), `round ${round}: re-up 0008`).toEqual([
        ...paymentTables,
      ]);
      expect(await existingPaymentFunctions(), `round ${round}: re-up 0008`).toEqual([
        ...paymentFunctions,
      ]);
      expect(await appliedMigrationCount(), `round ${round}: re-up 0008`).toBe(
        FULL_MIGRATION_COUNT,
      );
      expect(await journalRowCount(paymentWhen), `round ${round}: re-up 0008`).toBe(1);

      // Down 0007 (after 0008): its tables and journal row are gone, everything else stays applied.
      await rollback("0016_email_provider_pin.down.sql");
      await rollback("0015_inventory_reserved_upper_bound.down.sql");
      await rollback("0014_split_listing.down.sql");
      await rollback("0013_product_type_option_guide_page.down.sql");
      await rollback("0012_banner.down.sql");
      await rollback("0011_append_only_truncate_payment_list.down.sql");
      await rollback("0010_search.down.sql");
      await rollback("0009_privacy.down.sql");
      await rollback("0008_payments.down.sql");
      await rollback("0007_email.down.sql");
      expect(await existingEmailTables(), `round ${round}: down 0007`).toEqual([]);
      expect(await existingShippingTables(), `round ${round}: down 0007`).toEqual([
        ...shippingTables,
      ]);
      expect(await existingShippingFunctions(), `round ${round}: down 0007`).toEqual(
        [...shippingFunctions].sort(),
      );
      expect(await existingCartCustomersOrdersTables(), `round ${round}: down 0007`).toEqual([
        ...cartCustomersOrdersTables,
      ]);
      expect(await existingAdminAuthTables(), `round ${round}: down 0007`).toEqual([
        ...adminAuthTables,
      ]);
      expect(await appliedMigrationCount(), `round ${round}: down 0007`).toBe(7);
      expect(await journalRowCount(emailWhen), `round ${round}: down 0007`).toBe(0);
      expect(await journalRowCount(shippingWhen), `round ${round}: down 0007`).toBe(1);

      // Up again: only 0007 and the later ones rolled back with it may run. This fails if the down script forgot its bookkeeping row.
      await migrate(drizzle(pool), { migrationsFolder });
      expect(await existingEmailTables(), `round ${round}: re-up 0007`).toEqual([...emailTables]);
      expect(await appliedMigrationCount(), `round ${round}: re-up 0007`).toBe(
        FULL_MIGRATION_COUNT,
      );
      expect(await journalRowCount(emailWhen), `round ${round}: re-up 0007`).toBe(1);

      // Down 0006 (after 0007): its tables, functions and journal row are gone, everything else stays applied.
      await rollback("0016_email_provider_pin.down.sql");
      await rollback("0015_inventory_reserved_upper_bound.down.sql");
      await rollback("0014_split_listing.down.sql");
      await rollback("0013_product_type_option_guide_page.down.sql");
      await rollback("0012_banner.down.sql");
      await rollback("0011_append_only_truncate_payment_list.down.sql");
      await rollback("0010_search.down.sql");
      await rollback("0009_privacy.down.sql");
      await rollback("0008_payments.down.sql");
      await rollback("0007_email.down.sql");
      await rollback("0006_shipping.down.sql");
      expect(await existingShippingTables(), `round ${round}: down 0006`).toEqual([]);
      expect(await existingShippingFunctions(), `round ${round}: down 0006`).toEqual([]);
      expect(await existingMediaTables(), `round ${round}: down 0006`).toEqual([...mediaTables]);
      expect(await existingCartCustomersOrdersTables(), `round ${round}: down 0006`).toEqual([
        ...cartCustomersOrdersTables,
      ]);
      expect(await existingCartCustomersOrdersFunctions(), `round ${round}: down 0006`).toEqual(
        [...cartCustomersOrdersFunctions].sort(),
      );
      expect(await appliedMigrationCount(), `round ${round}: down 0006`).toBe(6);
      expect(await journalRowCount(shippingWhen), `round ${round}: down 0006`).toBe(0);
      expect(await journalRowCount(mediaWhen), `round ${round}: down 0006`).toBe(1);

      // Up again: only 0006 and 0007 may run. This fails if the down script forgot its bookkeeping row.
      await migrate(drizzle(pool), { migrationsFolder });
      expect(await existingShippingTables(), `round ${round}: re-up 0006`).toEqual([
        ...shippingTables,
      ]);
      expect(await existingShippingFunctions(), `round ${round}: re-up 0006`).toEqual(
        [...shippingFunctions].sort(),
      );
      expect(await appliedMigrationCount(), `round ${round}: re-up 0006`).toBe(
        FULL_MIGRATION_COUNT,
      );
      expect(await journalRowCount(shippingWhen), `round ${round}: re-up 0006`).toBe(1);
      expect(await existingEmailTables(), `round ${round}: re-up 0006`).toEqual([...emailTables]);

      // Down 0005 (after 0007 and 0006): its table and its journal row are gone, everything else stays applied.
      await rollback("0016_email_provider_pin.down.sql");
      await rollback("0015_inventory_reserved_upper_bound.down.sql");
      await rollback("0014_split_listing.down.sql");
      await rollback("0013_product_type_option_guide_page.down.sql");
      await rollback("0012_banner.down.sql");
      await rollback("0011_append_only_truncate_payment_list.down.sql");
      await rollback("0010_search.down.sql");
      await rollback("0009_privacy.down.sql");
      await rollback("0008_payments.down.sql");
      await rollback("0007_email.down.sql");
      await rollback("0006_shipping.down.sql");
      await rollback("0005_media_upload.down.sql");
      expect(await existingMediaTables(), `round ${round}: down 0005`).toEqual([]);
      expect(await existingAdminAuthTables(), `round ${round}: down 0005`).toEqual([
        ...adminAuthTables,
      ]);
      expect(await existingCatalogTables(), `round ${round}: down 0005`).toEqual([
        ...catalogTables,
      ]);
      expect(await existingCartCustomersOrdersTables(), `round ${round}: down 0005`).toEqual([
        ...cartCustomersOrdersTables,
      ]);
      expect(await appliedMigrationCount(), `round ${round}: down 0005`).toBe(5);
      expect(await journalRowCount(mediaWhen), `round ${round}: down 0005`).toBe(0);
      expect(await journalRowCount(cartCustomersOrdersWhen), `round ${round}: down 0005`).toBe(1);

      // Up again: only 0005, 0006 and 0007 may run. This fails if the down script forgot its bookkeeping row.
      await migrate(drizzle(pool), { migrationsFolder });
      expect(await existingMediaTables(), `round ${round}: re-up 0005`).toEqual([...mediaTables]);
      expect(await appliedMigrationCount(), `round ${round}: re-up 0005`).toBe(
        FULL_MIGRATION_COUNT,
      );
      expect(await journalRowCount(mediaWhen), `round ${round}: re-up 0005`).toBe(1);

      // Down 0004 only: its tables and functions and its journal row are gone, the rest stays applied.
      await rollback("0016_email_provider_pin.down.sql");
      await rollback("0015_inventory_reserved_upper_bound.down.sql");
      await rollback("0014_split_listing.down.sql");
      await rollback("0013_product_type_option_guide_page.down.sql");
      await rollback("0012_banner.down.sql");
      await rollback("0011_append_only_truncate_payment_list.down.sql");
      await rollback("0010_search.down.sql");
      await rollback("0009_privacy.down.sql");
      await rollback("0008_payments.down.sql");
      await rollback("0007_email.down.sql");
      await rollback("0006_shipping.down.sql");
      await rollback("0005_media_upload.down.sql");
      await rollback("0004_cart_customers_orders.down.sql");
      expect(await existingCartCustomersOrdersTables(), `round ${round}: down 0004`).toEqual([]);
      expect(await existingCartCustomersOrdersFunctions(), `round ${round}: down 0004`).toEqual([]);
      expect(await existingPricingInventoryTables(), `round ${round}: down 0004`).toEqual([
        ...pricingInventoryTables,
      ]);
      expect(await triggerFunctionExists(), `round ${round}: down 0004`).toBe(true);
      expect(await appliedMigrationCount(), `round ${round}: down 0004`).toBe(4);
      expect(await journalRowCount(cartCustomersOrdersWhen), `round ${round}: down 0004`).toBe(0);

      // Up again: only 0004 and the later ones rolled back with it may run. This fails if the down script forgot its bookkeeping row.
      await migrate(drizzle(pool), { migrationsFolder });
      expect(await existingCartCustomersOrdersTables(), `round ${round}: re-up 0004`).toEqual([
        ...cartCustomersOrdersTables,
      ]);
      expect(await appliedMigrationCount(), `round ${round}: re-up 0004`).toBe(
        FULL_MIGRATION_COUNT,
      );

      await rollback("0016_email_provider_pin.down.sql");

      await rollback("0015_inventory_reserved_upper_bound.down.sql");
      await rollback("0014_split_listing.down.sql");
      await rollback("0013_product_type_option_guide_page.down.sql");
      await rollback("0012_banner.down.sql");
      await rollback("0011_append_only_truncate_payment_list.down.sql");

      await rollback("0010_search.down.sql");

      await rollback("0009_privacy.down.sql");
      await rollback("0008_payments.down.sql");

      await rollback("0007_email.down.sql");
      await rollback("0006_shipping.down.sql");
      await rollback("0005_media_upload.down.sql");
      await rollback("0004_cart_customers_orders.down.sql");

      // Down 0003: its tables, function, variant columns and journal row are gone, the rest stays applied.
      await rollback("0003_pricing_inventory.down.sql");
      expect(await existingPricingInventoryTables(), `round ${round}: down 0003`).toEqual([]);
      expect(await variantStockColumns(), `round ${round}: down 0003`).toEqual([]);
      expect(await triggerFunctionExists(), `round ${round}: down 0003`).toBe(false);
      expect(await existingAdminAuthTables(), `round ${round}: down 0003`).toEqual([
        ...adminAuthTables,
      ]);
      expect(await existingCatalogTables(), `round ${round}: down 0003`).toEqual([
        ...catalogTables,
      ]);
      expect(await appliedMigrationCount(), `round ${round}: down 0003`).toBe(3);
      expect(await journalRowCount(pricingInventoryWhen), `round ${round}: down 0003`).toBe(0);

      // Up again: 0003 and 0004 run.
      await migrate(drizzle(pool), { migrationsFolder });
      expect(await existingPricingInventoryTables(), `round ${round}: re-up 0003`).toEqual([
        ...pricingInventoryTables,
      ]);
      expect(await existingCartCustomersOrdersTables(), `round ${round}: re-up 0003`).toEqual([
        ...cartCustomersOrdersTables,
      ]);
      expect(await appliedMigrationCount(), `round ${round}: re-up 0003`).toBe(
        FULL_MIGRATION_COUNT,
      );

      await rollback("0016_email_provider_pin.down.sql");

      await rollback("0015_inventory_reserved_upper_bound.down.sql");
      await rollback("0014_split_listing.down.sql");
      await rollback("0013_product_type_option_guide_page.down.sql");
      await rollback("0012_banner.down.sql");
      await rollback("0011_append_only_truncate_payment_list.down.sql");

      await rollback("0010_search.down.sql");

      await rollback("0009_privacy.down.sql");
      await rollback("0008_payments.down.sql");

      await rollback("0007_email.down.sql");
      await rollback("0006_shipping.down.sql");
      await rollback("0005_media_upload.down.sql");
      await rollback("0004_cart_customers_orders.down.sql");
      await rollback("0003_pricing_inventory.down.sql");

      // Down 0002: the admin tables and their journal row are gone, 0001 and 0000 stay applied.
      await rollback("0002_admin_auth.down.sql");
      expect(await existingAdminAuthTables(), `round ${round}: down 0002`).toEqual([]);
      expect(await existingCatalogTables(), `round ${round}: down 0002`).toEqual([
        ...catalogTables,
      ]);
      expect(await tableExists("health_check"), `round ${round}: down 0002`).toBe(true);
      expect(await appliedMigrationCount(), `round ${round}: down 0002`).toBe(2);
      expect(await journalRowCount(adminAuthWhen), `round ${round}: down 0002`).toBe(0);

      // Up again from the half-rolled-back state: 0002, 0003 and 0004 run.
      await migrate(drizzle(pool), { migrationsFolder });
      expect(await existingAdminAuthTables(), `round ${round}: re-up 0002`).toEqual([
        ...adminAuthTables,
      ]);
      expect(await appliedMigrationCount(), `round ${round}: re-up 0002`).toBe(
        FULL_MIGRATION_COUNT,
      );

      await rollback("0016_email_provider_pin.down.sql");

      await rollback("0015_inventory_reserved_upper_bound.down.sql");
      await rollback("0014_split_listing.down.sql");
      await rollback("0013_product_type_option_guide_page.down.sql");
      await rollback("0012_banner.down.sql");
      await rollback("0011_append_only_truncate_payment_list.down.sql");

      await rollback("0010_search.down.sql");

      await rollback("0009_privacy.down.sql");
      await rollback("0008_payments.down.sql");

      await rollback("0007_email.down.sql");
      await rollback("0006_shipping.down.sql");
      await rollback("0005_media_upload.down.sql");
      await rollback("0004_cart_customers_orders.down.sql");
      await rollback("0003_pricing_inventory.down.sql");
      await rollback("0002_admin_auth.down.sql");

      // Down 0001: the catalog is gone, the earlier migration stays applied.
      await rollback("0001_catalog.down.sql");
      expect(await existingCatalogTables(), `round ${round}: down 0001`).toEqual([]);
      expect(await tableExists("health_check"), `round ${round}: down 0001`).toBe(true);
      expect(await appliedMigrationCount(), `round ${round}: down 0001`).toBe(1);

      // Up again: 0001 to 0004 run, 0000 must not run twice.
      await migrate(drizzle(pool), { migrationsFolder });
      expect(await existingCatalogTables(), `round ${round}: re-up 0001`).toEqual([
        ...catalogTables,
      ]);
      expect(await existingAdminAuthTables(), `round ${round}: re-up 0001`).toEqual([
        ...adminAuthTables,
      ]);
      expect(await existingPricingInventoryTables(), `round ${round}: re-up 0001`).toEqual([
        ...pricingInventoryTables,
      ]);
      expect(await existingCartCustomersOrdersTables(), `round ${round}: re-up 0001`).toEqual([
        ...cartCustomersOrdersTables,
      ]);
      expect(await appliedMigrationCount(), `round ${round}: re-up 0001`).toBe(
        FULL_MIGRATION_COUNT,
      );

      await rollback("0016_email_provider_pin.down.sql");

      await rollback("0015_inventory_reserved_upper_bound.down.sql");
      await rollback("0014_split_listing.down.sql");
      await rollback("0013_product_type_option_guide_page.down.sql");
      await rollback("0012_banner.down.sql");
      await rollback("0011_append_only_truncate_payment_list.down.sql");

      await rollback("0010_search.down.sql");

      await rollback("0009_privacy.down.sql");
      await rollback("0008_payments.down.sql");

      await rollback("0007_email.down.sql");
      await rollback("0006_shipping.down.sql");
      await rollback("0005_media_upload.down.sql");
      await rollback("0004_cart_customers_orders.down.sql");
      await rollback("0003_pricing_inventory.down.sql");
      await rollback("0002_admin_auth.down.sql");
      await rollback("0001_catalog.down.sql");
      await rollback("0000_health_check.down.sql");
      expect(await existingCatalogTables(), `round ${round}: full down`).toEqual([]);
      expect(await existingAdminAuthTables(), `round ${round}: full down`).toEqual([]);
      expect(await existingPricingInventoryTables(), `round ${round}: full down`).toEqual([]);
      expect(await existingCartCustomersOrdersTables(), `round ${round}: full down`).toEqual([]);
      expect(await tableExists("customer_address"), `round ${round}: full down`).toBe(false);
      expect(await existingCartCustomersOrdersFunctions(), `round ${round}: full down`).toEqual([]);
      expect(await existingShippingTables(), `round ${round}: full down`).toEqual([]);
      expect(await existingShippingFunctions(), `round ${round}: full down`).toEqual([]);
      expect(await existingEmailTables(), `round ${round}: full down`).toEqual([]);
      for (const table of emailSuppressionTables)
        expect(await tableExists(table), `round ${round}: full down ${table}`).toBe(false);
      expect(await existingPaymentTables(), `round ${round}: full down`).toEqual([]);
      expect(await existingPaymentFunctions(), `round ${round}: full down`).toEqual([]);
      expect(await existingPrivacyTables(), `round ${round}: full down`).toEqual([]);
      expect(await existingPrivacyFunctions(), `round ${round}: full down`).toEqual([]);
      expect(await tableExists("health_check"), `round ${round}: full down`).toBe(false);
      expect(await appliedMigrationCount(), `round ${round}: full down`).toBe(0);
    }
  }, 120_000);

  it("refuses to drop a table that still has dependents (no CASCADE in the down script)", async () => {
    await migrate(drizzle(pool), { migrationsFolder });
    // An object that depends on a catalog table must make the down script fail loudly instead of being dropped silently.
    await pool.query('create view "catalog_down_probe" as select id from "product"');
    try {
      // 0008 to 0002 are rolled back first: 0004, 0003 and 0002 hold foreign keys to variant.
      await rollback("0016_email_provider_pin.down.sql");
      await rollback("0015_inventory_reserved_upper_bound.down.sql");
      await rollback("0014_split_listing.down.sql");
      await rollback("0013_product_type_option_guide_page.down.sql");
      await rollback("0012_banner.down.sql");
      await rollback("0011_append_only_truncate_payment_list.down.sql");
      await rollback("0010_search.down.sql");
      await rollback("0009_privacy.down.sql");
      await rollback("0008_payments.down.sql");
      await rollback("0007_email.down.sql");
      await rollback("0006_shipping.down.sql");
      await rollback("0005_media_upload.down.sql");
      await rollback("0004_cart_customers_orders.down.sql");
      await rollback("0003_pricing_inventory.down.sql");
      await rollback("0002_admin_auth.down.sql");
      await expect(rollback("0001_catalog.down.sql")).rejects.toMatchObject({ code: "2BP01" });
    } finally {
      await pool.query('drop view if exists "catalog_down_probe"');
    }
    await rollback("0001_catalog.down.sql");
    await rollback("0000_health_check.down.sql");
    expect(await existingCatalogTables()).toEqual([]);
  });

  it("refuses to drop an order table that has a dependent object, and changes nothing", async () => {
    await migrate(drizzle(pool), { migrationsFolder });
    await pool.query('create view "orders_down_probe" as select id from "sales_order"');
    try {
      await expect(rollback("0004_cart_customers_orders.down.sql")).rejects.toMatchObject({
        code: "2BP01",
      });
      // The script runs as one multi-statement query, so it is atomic: nothing was dropped, the journal row is still there.
      expect(await existingCartCustomersOrdersTables()).toEqual([...cartCustomersOrdersTables]);
      expect(await existingCartCustomersOrdersFunctions()).toEqual(
        [...cartCustomersOrdersFunctions].sort(),
      );
      expect(await appliedMigrationCount()).toBe(FULL_MIGRATION_COUNT);
    } finally {
      await pool.query('drop view if exists "orders_down_probe"');
    }
    await rollback("0016_email_provider_pin.down.sql");
    await rollback("0015_inventory_reserved_upper_bound.down.sql");
    await rollback("0014_split_listing.down.sql");
    await rollback("0013_product_type_option_guide_page.down.sql");
    await rollback("0012_banner.down.sql");
    await rollback("0011_append_only_truncate_payment_list.down.sql");
    await rollback("0010_search.down.sql");
    await rollback("0009_privacy.down.sql");
    await rollback("0008_payments.down.sql");
    await rollback("0007_email.down.sql");
    await rollback("0006_shipping.down.sql");
    await rollback("0005_media_upload.down.sql");
    await rollback("0004_cart_customers_orders.down.sql");
    await rollback("0003_pricing_inventory.down.sql");
    await rollback("0002_admin_auth.down.sql");
    await rollback("0001_catalog.down.sql");
    await rollback("0000_health_check.down.sql");
  });

  it("refuses to drop media_upload when it has a dependent object, and changes nothing", async () => {
    await migrate(drizzle(pool), { migrationsFolder });
    await pool.query('create view "media_down_probe" as select id from "media_upload"');
    try {
      await expect(rollback("0005_media_upload.down.sql")).rejects.toMatchObject({
        code: "2BP01",
      });
      expect(await existingMediaTables()).toEqual([...mediaTables]);
      expect(await appliedMigrationCount()).toBe(FULL_MIGRATION_COUNT);
    } finally {
      await pool.query('drop view if exists "media_down_probe"');
    }
    await rollback("0016_email_provider_pin.down.sql");
    await rollback("0015_inventory_reserved_upper_bound.down.sql");
    await rollback("0014_split_listing.down.sql");
    await rollback("0013_product_type_option_guide_page.down.sql");
    await rollback("0012_banner.down.sql");
    await rollback("0011_append_only_truncate_payment_list.down.sql");
    await rollback("0010_search.down.sql");
    await rollback("0009_privacy.down.sql");
    await rollback("0008_payments.down.sql");
    await rollback("0007_email.down.sql");
    await rollback("0006_shipping.down.sql");
    await rollback("0005_media_upload.down.sql");
    await rollback("0004_cart_customers_orders.down.sql");
    await rollback("0003_pricing_inventory.down.sql");
    await rollback("0002_admin_auth.down.sql");
    await rollback("0001_catalog.down.sql");
    await rollback("0000_health_check.down.sql");
    expect(await existingMediaTables()).toEqual([]);
  });

  it("refuses to drop a shipping table that has a dependent object, and changes nothing", async () => {
    await migrate(drizzle(pool), { migrationsFolder });
    await pool.query('create view "shipping_down_probe" as select id from "shipping_method"');
    try {
      await expect(rollback("0006_shipping.down.sql")).rejects.toMatchObject({ code: "2BP01" });
      // One multi-statement query is atomic: the tables dropped before shipping_method are back, the journal row stays.
      expect(await existingShippingTables()).toEqual([...shippingTables]);
      expect(await existingShippingFunctions()).toEqual([...shippingFunctions].sort());
      expect(await appliedMigrationCount()).toBe(FULL_MIGRATION_COUNT);
    } finally {
      await pool.query('drop view if exists "shipping_down_probe"');
    }
    await rollback("0016_email_provider_pin.down.sql");
    await rollback("0015_inventory_reserved_upper_bound.down.sql");
    await rollback("0014_split_listing.down.sql");
    await rollback("0013_product_type_option_guide_page.down.sql");
    await rollback("0012_banner.down.sql");
    await rollback("0011_append_only_truncate_payment_list.down.sql");
    await rollback("0010_search.down.sql");
    await rollback("0009_privacy.down.sql");
    await rollback("0008_payments.down.sql");
    await rollback("0007_email.down.sql");
    await rollback("0006_shipping.down.sql");
    await rollback("0005_media_upload.down.sql");
    await rollback("0004_cart_customers_orders.down.sql");
    await rollback("0003_pricing_inventory.down.sql");
    await rollback("0002_admin_auth.down.sql");
    await rollback("0001_catalog.down.sql");
    await rollback("0000_health_check.down.sql");
    expect(await existingShippingTables()).toEqual([]);
  });

  it("refuses to drop an email table that has a dependent object, and changes nothing", async () => {
    await migrate(drizzle(pool), { migrationsFolder });
    // customer_auth_token is dropped last, so email_message is already dropped when the script fails.
    await pool.query('create view "email_down_probe" as select id from "customer_auth_token"');
    await rollback("0016_email_provider_pin.down.sql");
    await rollback("0015_inventory_reserved_upper_bound.down.sql");
    await rollback("0014_split_listing.down.sql");
    await rollback("0013_product_type_option_guide_page.down.sql");
    await rollback("0012_banner.down.sql");
    await rollback("0011_append_only_truncate_payment_list.down.sql");
    await rollback("0010_search.down.sql");
    await rollback("0009_privacy.down.sql");
    await rollback("0008_payments.down.sql");
    try {
      await expect(rollback("0007_email.down.sql")).rejects.toMatchObject({ code: "2BP01" });
      // One multi-statement query is atomic: email_message is back, the journal row stays.
      expect(await existingEmailTables()).toEqual([...emailTables]);
      expect(await appliedMigrationCount()).toBe(8);
    } finally {
      await pool.query('drop view if exists "email_down_probe"');
    }
    await rollback("0007_email.down.sql");
    await rollback("0006_shipping.down.sql");
    await rollback("0005_media_upload.down.sql");
    await rollback("0004_cart_customers_orders.down.sql");
    await rollback("0003_pricing_inventory.down.sql");
    await rollback("0002_admin_auth.down.sql");
    await rollback("0001_catalog.down.sql");
    await rollback("0000_health_check.down.sql");
    expect(await existingEmailTables()).toEqual([]);
  });

  it("refuses to drop a payment table that has a dependent object, and changes nothing", async () => {
    await migrate(drizzle(pool), { migrationsFolder });
    // payment is dropped last, so payment_refund and payment_event are already dropped when the script fails.
    await pool.query('create view "payment_down_probe" as select id from "payment"');
    await rollback("0016_email_provider_pin.down.sql");
    await rollback("0015_inventory_reserved_upper_bound.down.sql");
    await rollback("0014_split_listing.down.sql");
    await rollback("0013_product_type_option_guide_page.down.sql");
    await rollback("0012_banner.down.sql");
    await rollback("0011_append_only_truncate_payment_list.down.sql");
    await rollback("0010_search.down.sql");
    await rollback("0009_privacy.down.sql");
    try {
      await expect(rollback("0008_payments.down.sql")).rejects.toMatchObject({ code: "2BP01" });
      // One multi-statement query is atomic: the other tables and the function are back, the journal row stays.
      expect(await existingPaymentTables()).toEqual([...paymentTables]);
      expect(await existingPaymentFunctions()).toEqual([...paymentFunctions]);
      expect(await appliedMigrationCount()).toBe(9);
    } finally {
      await pool.query('drop view if exists "payment_down_probe"');
    }
    await rollback("0008_payments.down.sql");
    await rollback("0007_email.down.sql");
    await rollback("0006_shipping.down.sql");
    await rollback("0005_media_upload.down.sql");
    await rollback("0004_cart_customers_orders.down.sql");
    await rollback("0003_pricing_inventory.down.sql");
    await rollback("0002_admin_auth.down.sql");
    await rollback("0001_catalog.down.sql");
    await rollback("0000_health_check.down.sql");
    expect(await existingPaymentTables()).toEqual([]);
  });

  it("refuses to drop a privacy table that has a dependent object, and changes nothing", async () => {
    await migrate(drizzle(pool), { migrationsFolder });
    await pool.query('create view "privacy_down_probe" as select id from "privacy_request"');
    try {
      await rollback("0016_email_provider_pin.down.sql");
      await rollback("0015_inventory_reserved_upper_bound.down.sql");
      await rollback("0014_split_listing.down.sql");
      await rollback("0013_product_type_option_guide_page.down.sql");
      await rollback("0012_banner.down.sql");
      await rollback("0011_append_only_truncate_payment_list.down.sql");
      await rollback("0010_search.down.sql");
      await expect(rollback("0009_privacy.down.sql")).rejects.toMatchObject({ code: "2BP01" });
      // One multi-statement query is atomic: admin_audit_event (dropped first) is back, the columns and the row stay.
      expect(await existingPrivacyTables()).toEqual([...privacyTables]);
      expect(await existingPrivacyFunctions()).toEqual([...privacyFunctions]);
      expect(await orderContactShape()).toEqual(NULLABLE_CONTACT);
      expect(await appliedMigrationCount()).toBe(10);
    } finally {
      await pool.query('drop view if exists "privacy_down_probe"');
    }
    await rollback("0009_privacy.down.sql");
    await rollback("0008_payments.down.sql");
    await rollback("0007_email.down.sql");
    await rollback("0006_shipping.down.sql");
    await rollback("0005_media_upload.down.sql");
    await rollback("0004_cart_customers_orders.down.sql");
    await rollback("0003_pricing_inventory.down.sql");
    await rollback("0002_admin_auth.down.sql");
    await rollback("0001_catalog.down.sql");
    await rollback("0000_health_check.down.sql");
    expect(await existingPrivacyTables()).toEqual([]);
  });

  it("refuses to drop a banner table that has a dependent object, and changes nothing", async () => {
    await migrate(drizzle(pool), { migrationsFolder });
    await pool.query('create view "banner_down_probe" as select id from "banner"');
    try {
      await expect(rollback("0012_banner.down.sql")).rejects.toMatchObject({ code: "2BP01" });
      // One multi-statement query is atomic: banner_image (dropped first) is back, the journal row stays.
      expect(await existingBannerTables()).toEqual([...bannerTables]);
      expect(await appliedMigrationCount()).toBe(FULL_MIGRATION_COUNT);
    } finally {
      await pool.query('drop view if exists "banner_down_probe"');
    }
    await rollback("0016_email_provider_pin.down.sql");
    await rollback("0015_inventory_reserved_upper_bound.down.sql");
    await rollback("0014_split_listing.down.sql");
    await rollback("0013_product_type_option_guide_page.down.sql");
    await rollback("0012_banner.down.sql");
    expect(await existingBannerTables()).toEqual([]);
    for (const file of [
      "0011_append_only_truncate_payment_list",
      "0010_search",
      "0009_privacy",
      "0008_payments",
      "0007_email",
      "0006_shipping",
      "0005_media_upload",
      "0004_cart_customers_orders",
      "0003_pricing_inventory",
      "0002_admin_auth",
      "0001_catalog",
      "0000_health_check",
    ]) {
      await rollback(`${file}.down.sql`);
    }
  });

  it("refuses to drop a search table that has a dependent object, and changes nothing", async () => {
    await migrate(drizzle(pool), { migrationsFolder });
    await pool.query(
      'create view "search_down_probe" as select product_id from "search_sync_queue"',
    );
    try {
      await expect(rollback("0010_search.down.sql")).rejects.toMatchObject({ code: "2BP01" });
      // One multi-statement query is atomic: search_synonym_group (dropped first) is back, the journal row stays.
      expect(await existingSearchTables()).toEqual([...searchTables]);
      expect(await searchSequenceExists()).toBe(true);
      expect(await appliedMigrationCount()).toBe(FULL_MIGRATION_COUNT);
    } finally {
      await pool.query('drop view if exists "search_down_probe"');
    }
    await rollback("0016_email_provider_pin.down.sql");
    await rollback("0015_inventory_reserved_upper_bound.down.sql");
    await rollback("0014_split_listing.down.sql");
    await rollback("0013_product_type_option_guide_page.down.sql");
    await rollback("0012_banner.down.sql");
    await rollback("0011_append_only_truncate_payment_list.down.sql");
    await rollback("0010_search.down.sql");
    expect(await existingSearchTables()).toEqual([]);
    expect(await searchSequenceExists()).toBe(false);
    await rollback("0009_privacy.down.sql");
    await rollback("0008_payments.down.sql");
    await rollback("0007_email.down.sql");
    await rollback("0006_shipping.down.sql");
    await rollback("0005_media_upload.down.sql");
    await rollback("0004_cart_customers_orders.down.sql");
    await rollback("0003_pricing_inventory.down.sql");
    await rollback("0002_admin_auth.down.sql");
    await rollback("0001_catalog.down.sql");
    await rollback("0000_health_check.down.sql");
  });

  it("upgrades a database with orders to 0009 without touching them, refuses the down script while an order is erased, and the down script leaves live orders intact", async () => {
    // A database exactly as release 0008 left it: everything applied, then 0009 rolled back.
    await migrate(drizzle(pool), { migrationsFolder });
    await rollback("0016_email_provider_pin.down.sql");
    await rollback("0015_inventory_reserved_upper_bound.down.sql");
    await rollback("0014_split_listing.down.sql");
    await rollback("0013_product_type_option_guide_page.down.sql");
    await rollback("0012_banner.down.sql");
    await rollback("0011_append_only_truncate_payment_list.down.sql");
    await rollback("0010_search.down.sql");
    await rollback("0009_privacy.down.sql");
    expect(await appliedMigrationCount()).toBe(9);

    const orders = await pool.query(
      `insert into "sales_order" (number, status, email, phone, first_name, last_name, locale, currency,
         subtotal_amount, shipping_total, discount_total, tax_total, total_amount, idempotency_key,
         request_fingerprint, expires_at, paid_at, fulfilled_at, shipping_address)
       values
         ('0000-0010', 'fulfilled', 'upgrade-privacy@example.com', '+380501234567', 'A', 'B', 'uk', 'UAH',
          20000, 0, 0, 0, 20000, gen_random_uuid(), repeat('a', 64), '2099-01-01T00:00:00Z', now(), now(),
          '{"countryCode":"UA","city":"Kyiv","line1":"Street 1"}'),
         ('0000-0011', 'fulfilled', 'upgrade-privacy@example.com', '+380501234567', 'A', 'B', 'uk', 'UAH',
          15000, 0, 0, 0, 15000, gen_random_uuid(), repeat('b', 64), '2099-01-01T00:00:00Z', now(), now(), null)
       returning id`,
    );
    const keptOrderId = orders.rows[0].id as string;
    const erasedOrderId = orders.rows[1].id as string;

    async function keptOrder(): Promise<unknown> {
      const result = await pool.query(
        `select jsonb_build_object('customer_attached_at', null, 'payment_method', null, 'cod_shipment_id', null, 'cod_closure_disposition', null, 'cod_closure_evidence', null, 'cod_bank_profile_version_id', null, 'cod_collection', null) || to_jsonb(t) as row from "sales_order" t where t.id = $1`,
        [keptOrderId],
      );
      return result.rows[0].row;
    }
    const before = (await keptOrder()) as Record<string, unknown>;
    expect(before.email).toBe("upgrade-privacy@example.com");

    // The real migrator applies only 0009; the existing rows are untouched apart from the new NULL column.
    await migrate(drizzle(pool), { migrationsFolder });
    expect(await appliedMigrationCount()).toBe(FULL_MIGRATION_COUNT);
    expect(await keptOrder()).toEqual({ ...before, contact_erased_at: null });

    // Anonymise one order and use the new tables.
    await pool.query(
      `update "sales_order" set email = null, phone = null, first_name = null, last_name = null,
         contact_erased_at = now() where id = $1`,
      [erasedOrderId],
    );
    await pool.query(
      `insert into "privacy_request" (kind, subject_kind, subject_email_hash, channel, status, due_at)
       values ('erasure', 'email', repeat('e', 64), 'admin', 'received', now() + interval '30 days')`,
    );
    await pool.query(
      `insert into "admin_audit_event" (action, target_kind, target_id) values ('privacy.erased', 'order', $1)`,
      [erasedOrderId],
    );

    // The down script refuses: the erased contact cannot be restored. Nothing changed.
    await rollback("0016_email_provider_pin.down.sql");
    await rollback("0015_inventory_reserved_upper_bound.down.sql");
    await rollback("0014_split_listing.down.sql");
    await rollback("0013_product_type_option_guide_page.down.sql");
    await rollback("0012_banner.down.sql");
    await rollback("0011_append_only_truncate_payment_list.down.sql");
    await rollback("0010_search.down.sql");
    await expect(rollback("0009_privacy.down.sql")).rejects.toMatchObject({ code: "23001" });
    expect(await existingPrivacyTables()).toEqual([...privacyTables]);
    expect(await orderContactShape()).toEqual(NULLABLE_CONTACT);
    expect(await appliedMigrationCount()).toBe(10);
    expect(await journalRowCount(await journalWhen("0009_privacy"))).toBe(1);

    // Without an erased order (here: deleted, it has no payment or shipment) the down script runs and live orders stay.
    await pool.query(`delete from "sales_order" where id = $1`, [erasedOrderId]);
    await rollback("0009_privacy.down.sql");
    expect(await existingPrivacyTables()).toEqual([]);
    expect(await orderContactShape()).toEqual(REQUIRED_CONTACT);
    expect(await appliedMigrationCount()).toBe(9);
    expect(await keptOrder()).toEqual(before);

    await rollback("0008_payments.down.sql");
    await rollback("0007_email.down.sql");
    await rollback("0006_shipping.down.sql");
    await rollback("0005_media_upload.down.sql");
    await rollback("0004_cart_customers_orders.down.sql");
    await rollback("0003_pricing_inventory.down.sql");
    await rollback("0002_admin_auth.down.sql");
    await rollback("0001_catalog.down.sql");
    await rollback("0000_health_check.down.sql");
  });

  it("upgrades a database that already holds orders, their journal and mails to 0008 without touching them, and the down script leaves them intact", async () => {
    // A database exactly as release 0007 left it: everything applied, then 0008 rolled back.
    await migrate(drizzle(pool), { migrationsFolder });
    await rollback("0016_email_provider_pin.down.sql");
    await rollback("0015_inventory_reserved_upper_bound.down.sql");
    await rollback("0014_split_listing.down.sql");
    await rollback("0013_product_type_option_guide_page.down.sql");
    await rollback("0012_banner.down.sql");
    await rollback("0011_append_only_truncate_payment_list.down.sql");
    await rollback("0010_search.down.sql");
    await rollback("0009_privacy.down.sql");
    await rollback("0008_payments.down.sql");
    expect(await appliedMigrationCount()).toBe(8);

    const admin = await pool.query(
      `insert into "admin_user" (email, password_hash, role) values ('upgrade-pay@example.com', 'scrypt$x', 'owner')
       returning id`,
    );
    const adminId = admin.rows[0].id as string;
    const orders = await pool.query(
      `insert into "sales_order" (number, status, email, phone, first_name, last_name, locale, currency,
         subtotal_amount, shipping_total, discount_total, tax_total, total_amount, idempotency_key,
         request_fingerprint, expires_at, payment_reference, paid_at)
       values
         ('0000-0008', 'paid', 'upgrade-pay@example.com', '+380501234567', 'A', 'B', 'uk', 'UAH',
          20000, 0, 0, 0, 20000, gen_random_uuid(), repeat('a', 64), '2099-01-01T00:00:00Z', 'bank:1', now()),
         ('0000-0009', 'awaiting_payment', 'upgrade-pay@example.com', '+380501234567', 'A', 'B', 'uk', 'UAH',
          15000, 0, 0, 0, 15000, gen_random_uuid(), repeat('b', 64), '2099-01-01T00:00:00Z', null, null)
       returning id`,
    );
    const paidOrderId = orders.rows[0].id as string;
    const openOrderId = orders.rows[1].id as string;
    await pool.query(
      `insert into "order_status_change" (order_id, from_status, to_status, actor_type, actor_admin_id)
       values ($1, null, 'awaiting_payment', 'guest', null), ($1, 'awaiting_payment', 'paid', 'admin', $2)`,
      [paidOrderId, adminId],
    );
    await pool.query(
      `insert into "email_message" (template_key, template_version, locale, to_address, recipient_kind, order_id,
         variables, deadline_at)
       values ('order.paid', 1, 'uk', 'upgrade-pay@example.com', 'guest', $1, '{"number":"0000-0008"}',
         now() + interval '12 hours')`,
      [paidOrderId],
    );

    async function ordersSnapshot(): Promise<unknown> {
      const result = await pool.query(
        `select
           (select coalesce(jsonb_agg((jsonb_build_object('customer_attached_at', null, 'payment_method', null, 'cod_shipment_id', null, 'cod_closure_disposition', null, 'cod_closure_evidence', null, 'cod_bank_profile_version_id', null, 'cod_collection', null) || to_jsonb(t)) - 'contact_erased_at' order by t.id), '[]') from "sales_order" t) as orders,
           (select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]') from "order_status_change" t) as changes,
           (select coalesce(jsonb_agg(to_jsonb(t) - 'pinned_at' - 'pinned_provider_code' - 'route_provider_code' - 'integration_credential_version_id' - 'assigned_provider_code' order by t.id), '[]') from "email_message" t) as mails,
           (select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]') from "admin_user" t) as admins`,
      );
      return result.rows[0];
    }
    const before = await ordersSnapshot();
    expect(JSON.stringify(before)).toContain("0000-0008");
    expect(JSON.stringify(before)).toContain("bank:1");

    // The real migrator applies 0008 and all later migrations; every legacy value is untouched.
    await migrate(drizzle(pool), { migrationsFolder });
    expect(await appliedMigrationCount()).toBe(FULL_MIGRATION_COUNT);
    expect(await existingPaymentTables()).toEqual([...paymentTables]);
    expect(await ordersSnapshot()).toEqual(before);
    expect(
      (
        await pool.query(
          "select pinned_at, pinned_provider_code, integration_credential_version_id from email_message",
        )
      ).rows,
    ).toEqual([
      { pinned_at: null, pinned_provider_code: null, integration_credential_version_id: null },
    ]);

    // Use the new tables against the old orders: a live attempt, a succeeded one with a journal row and a refund.
    await pool.query(
      `insert into "payment" (order_id, provider_code, amount, currency, status, expires_at, next_check_at,
         idempotency_key, created_by)
       values ($1, 'fake', 15000, 'UAH', 'creating', now() + interval '20 minutes', now() + interval '1 minute',
         gen_random_uuid(), 'guest')`,
      [openOrderId],
    );
    const paid = await pool.query(
      `insert into "payment" (order_id, provider_code, provider_payment_id, amount, currency, status, expires_at,
         idempotency_key, created_by, order_outcome, needs_attention, attention_code)
       values ($1, 'fake', 'inv_upgrade', 20000, 'UAH', 'succeeded', now() + interval '20 minutes',
         gen_random_uuid(), 'customer', 'reference_conflict', true, 'duplicate_payment') returning id`,
      [paidOrderId],
    );
    const paymentId = paid.rows[0].id as string;
    await pool.query(
      `insert into "payment_event" (payment_id, source, dedupe_key, provider_status, provider_modified_at, amount,
         final_amount, currency, applied, from_status, to_status)
       values ($1, 'webhook', 'webhook:' || repeat('e', 64), 'success', now(), 20000, 20000, 'UAH', true,
         'creating', 'succeeded')`,
      [paymentId],
    );
    await pool.query(
      `insert into "payment_refund" (payment_id, amount, currency, payment_amount, reason)
       values ($1, 20000, 'UAH', 20000, 'duplicate_payment')`,
      [paymentId],
    );
    // An order with payments is not deleted.
    await expect(
      pool.query(`delete from "sales_order" where id = $1`, [openOrderId]),
    ).rejects.toMatchObject({ code: "23503" });

    // Down 0008: the payment rows are gone; every order, journal, mail and admin row is exactly as before.
    await rollback("0016_email_provider_pin.down.sql");
    await rollback("0015_inventory_reserved_upper_bound.down.sql");
    await rollback("0014_split_listing.down.sql");
    await rollback("0013_product_type_option_guide_page.down.sql");
    await rollback("0012_banner.down.sql");
    await rollback("0011_append_only_truncate_payment_list.down.sql");
    await rollback("0010_search.down.sql");
    await rollback("0009_privacy.down.sql");
    await rollback("0008_payments.down.sql");
    expect(await existingPaymentTables()).toEqual([]);
    expect(await existingPaymentFunctions()).toEqual([]);
    expect(await appliedMigrationCount()).toBe(8);
    expect(await ordersSnapshot()).toEqual(before);

    await rollback("0007_email.down.sql");
    await rollback("0006_shipping.down.sql");
    await rollback("0005_media_upload.down.sql");
    await rollback("0004_cart_customers_orders.down.sql");
    await rollback("0003_pricing_inventory.down.sql");
    await rollback("0002_admin_auth.down.sql");
    await rollback("0001_catalog.down.sql");
    await rollback("0000_health_check.down.sql");
  });

  it("upgrades a database that already holds customers, orders and admin users to 0007 without touching them, and the down script leaves them intact", async () => {
    // A database exactly as release 0006 left it: everything applied, then 0008 and 0007 rolled back.
    await migrate(drizzle(pool), { migrationsFolder });
    await rollback("0016_email_provider_pin.down.sql");
    await rollback("0015_inventory_reserved_upper_bound.down.sql");
    await rollback("0014_split_listing.down.sql");
    await rollback("0013_product_type_option_guide_page.down.sql");
    await rollback("0012_banner.down.sql");
    await rollback("0011_append_only_truncate_payment_list.down.sql");
    await rollback("0010_search.down.sql");
    await rollback("0009_privacy.down.sql");
    await rollback("0008_payments.down.sql");
    await rollback("0007_email.down.sql");
    expect(await appliedMigrationCount()).toBe(7);

    const customer = await pool.query(
      `insert into "customer" (email, password_hash, first_name, last_name, email_verified_at)
       values ('upgrade-email@example.com', 'scrypt$x', 'A', 'B', '2026-10-01T00:00:00Z') returning id`,
    );
    const customerId = customer.rows[0].id as string;
    await pool.query(
      `insert into "customer_session" (customer_id, token_hash, expires_at)
       values ($1, repeat('c', 64), '2099-01-01T00:00:00Z')`,
      [customerId],
    );
    const admin = await pool.query(
      `insert into "admin_user" (email, password_hash, role) values ('upgrade-admin@example.com', 'scrypt$x', 'owner')
       returning id`,
    );
    const adminId = admin.rows[0].id as string;
    const order = await pool.query(
      `insert into "sales_order" (number, status, customer_id, email, phone, first_name, last_name, locale, currency,
         subtotal_amount, shipping_total, discount_total, tax_total, total_amount, idempotency_key,
         request_fingerprint, expires_at, paid_at)
       values ('0000-0007', 'paid', $1, 'upgrade-email@example.com', '+380501234567', 'A', 'B', 'uk', 'UAH',
         20000, 0, 0, 0, 20000, gen_random_uuid(), repeat('a', 64), '2099-01-01T00:00:00Z', now()) returning id`,
      [customerId],
    );
    const orderId = order.rows[0].id as string;

    async function accountsSnapshot(): Promise<unknown> {
      const result = await pool.query(
        `select
           (select coalesce(jsonb_agg(jsonb_build_object('email_confirmed_in_session_at', null) || to_jsonb(t) order by t.id), '[]') from "customer" t) as customers,
           (select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]') from "customer_session" t) as sessions,
           (select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]') from "admin_user" t) as admins,
           (select coalesce(jsonb_agg((jsonb_build_object('customer_attached_at', null, 'payment_method', null, 'cod_shipment_id', null, 'cod_closure_disposition', null, 'cod_closure_evidence', null, 'cod_bank_profile_version_id', null, 'cod_collection', null) || to_jsonb(t)) - 'contact_erased_at' order by t.id), '[]') from "sales_order" t) as orders`,
      );
      return result.rows[0];
    }
    const before = await accountsSnapshot();
    expect(JSON.stringify(before)).toContain("0000-0007");
    expect(JSON.stringify(before)).toContain("upgrade-admin@example.com");

    // The real migrator applies only 0007 and 0008; the existing rows are untouched.
    await migrate(drizzle(pool), { migrationsFolder });
    expect(await appliedMigrationCount()).toBe(FULL_MIGRATION_COUNT);
    expect(await existingEmailTables()).toEqual([...emailTables]);
    expect(await accountsSnapshot()).toEqual(before);

    // Use the new tables against the old rows: a reset token with its mail, an order mail and a test send.
    const token = await pool.query(
      `insert into "customer_auth_token" (customer_id, purpose, token_hash, email, expires_at)
       values ($1, 'password_reset', repeat('d', 64), 'upgrade-email@example.com', now() + interval '1 hour')
       returning id`,
      [customerId],
    );
    await pool.query(
      `insert into "email_message" (template_key, template_version, locale, to_address, recipient_kind, customer_id,
         order_id, admin_user_id, variables, deadline_at)
       values
         ('customer.password_reset', 1, 'uk', 'upgrade-email@example.com', 'customer', $1, null, null,
          jsonb_build_object('tokenId', $3::text), now() + interval '1 hour'),
         ('order.paid', 1, 'uk', 'upgrade-email@example.com', 'customer', $1, $2, null, '{"number":"0000-0007"}',
          now() + interval '12 hours'),
         ('admin.test', 1, 'uk', 'upgrade-admin@example.com', 'admin', null, null, $4, '{}', now() + interval '12 hours')`,
      [customerId, orderId, token.rows[0].id, adminId],
    );

    // Down 0007: the mails and tokens are gone; every customer, session, admin and order row is exactly as before.
    await rollback("0016_email_provider_pin.down.sql");
    await rollback("0015_inventory_reserved_upper_bound.down.sql");
    await rollback("0014_split_listing.down.sql");
    await rollback("0013_product_type_option_guide_page.down.sql");
    await rollback("0012_banner.down.sql");
    await rollback("0011_append_only_truncate_payment_list.down.sql");
    await rollback("0010_search.down.sql");
    await rollback("0009_privacy.down.sql");
    await rollback("0008_payments.down.sql");
    await rollback("0007_email.down.sql");
    expect(await existingEmailTables()).toEqual([]);
    expect(await appliedMigrationCount()).toBe(7);
    expect(await accountsSnapshot()).toEqual(before);

    await rollback("0006_shipping.down.sql");
    await rollback("0005_media_upload.down.sql");
    await rollback("0004_cart_customers_orders.down.sql");
    await rollback("0003_pricing_inventory.down.sql");
    await rollback("0002_admin_auth.down.sql");
    await rollback("0001_catalog.down.sql");
    await rollback("0000_health_check.down.sql");
  });

  it("upgrades a database that already holds orders to 0006 without touching them, and the down script leaves them intact", async () => {
    // A database exactly as release 0005 left it: everything applied, then 0008 to 0006 rolled back.
    await migrate(drizzle(pool), { migrationsFolder });
    await rollback("0016_email_provider_pin.down.sql");
    await rollback("0015_inventory_reserved_upper_bound.down.sql");
    await rollback("0014_split_listing.down.sql");
    await rollback("0013_product_type_option_guide_page.down.sql");
    await rollback("0012_banner.down.sql");
    await rollback("0011_append_only_truncate_payment_list.down.sql");
    await rollback("0010_search.down.sql");
    await rollback("0009_privacy.down.sql");
    await rollback("0008_payments.down.sql");
    await rollback("0007_email.down.sql");
    await rollback("0006_shipping.down.sql");
    expect(await appliedMigrationCount()).toBe(6);

    const order = await pool.query(
      `insert into "sales_order" (number, status, email, phone, first_name, last_name, locale, currency,
         subtotal_amount, shipping_total, discount_total, tax_total, total_amount, idempotency_key,
         request_fingerprint, expires_at, paid_at, shipping_address)
       values ('0000-0006', 'paid', 'upgrade@example.com', '+380501234567', 'A', 'B', 'uk', 'UAH',
         20000, 500, 0, 0, 20500, gen_random_uuid(), repeat('a', 64), '2099-01-01T00:00:00Z', now(),
         '{"countryCode":"UA","city":"Kyiv","line1":"Branch 1"}') returning id`,
    );
    const orderId = order.rows[0].id as string;
    await pool.query(
      `insert into "order_adjustment" (order_id, kind, code, label, amount, included_in_price)
       values ($1, 'shipping', 'courier', '{"uk":"c"}', 500, false)`,
      [orderId],
    );
    await pool.query(
      `insert into "order_status_change" (order_id, from_status, to_status, actor_type)
       values ($1, null, 'awaiting_payment', 'guest')`,
      [orderId],
    );

    async function ordersSnapshot(): Promise<unknown> {
      const result = await pool.query(
        `select
           (select coalesce(jsonb_agg((jsonb_build_object('customer_attached_at', null, 'payment_method', null, 'cod_shipment_id', null, 'cod_closure_disposition', null, 'cod_closure_evidence', null, 'cod_bank_profile_version_id', null, 'cod_collection', null) || to_jsonb(t)) - 'contact_erased_at' order by t.id), '[]') from "sales_order" t) as orders,
           (select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]') from "order_adjustment" t) as adjustments,
           (select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]') from "order_status_change" t) as changes`,
      );
      return result.rows[0];
    }
    const before = await ordersSnapshot();
    expect(JSON.stringify(before)).toContain("0000-0006");

    // The real migrator applies only 0006 to 0008; the existing order rows are untouched.
    await migrate(drizzle(pool), { migrationsFolder });
    expect(await appliedMigrationCount()).toBe(FULL_MIGRATION_COUNT);
    expect(await existingShippingTables()).toEqual([...shippingTables]);
    expect(await ordersSnapshot()).toEqual(before);

    // Use the new tables against the old order: a snapshot, a shipment and its journal.
    const method = await pool.query(
      `insert into "shipping_method" (code, title, kind, pricing, currency, country_codes)
       values ('courier', '{"uk":"c"}', 'address', '{"type":"flat","amount":500}', 'UAH', '{UA}') returning id`,
    );
    await pool.query(
      `insert into "order_shipping" (order_id, method_id, method_code, kind, title, amount, currency, payer)
       values ($1, $2, 'courier', 'address', '{"uk":"c"}', 500, 'UAH', 'shop_charge')`,
      [orderId, method.rows[0].id],
    );
    const shipment = await pool.query(
      `insert into "shipment" (order_id, provider_code, status, client_reference, declared_value_amount, currency,
         payer, weight_grams, length_mm, width_mm, height_mm)
       values ($1, 'fake', 'pending', '0000-0006', 20000, 'UAH', 'recipient', 500, 100, 100, 100) returning id`,
      [orderId],
    );
    await pool.query(
      `insert into "shipment_status_change" (shipment_id, from_status, to_status, actor_type)
       values ($1, null, 'pending', 'admin')`,
      [shipment.rows[0].id],
    );
    // A shipped order is not deleted under its shipment.
    await expect(
      pool.query(`delete from "sales_order" where id = $1`, [orderId]),
    ).rejects.toMatchObject({ code: "23503" });

    // Down 0007 and 0006: the shipping rows are gone; every order row is exactly as before.
    await rollback("0016_email_provider_pin.down.sql");
    await rollback("0015_inventory_reserved_upper_bound.down.sql");
    await rollback("0014_split_listing.down.sql");
    await rollback("0013_product_type_option_guide_page.down.sql");
    await rollback("0012_banner.down.sql");
    await rollback("0011_append_only_truncate_payment_list.down.sql");
    await rollback("0010_search.down.sql");
    await rollback("0009_privacy.down.sql");
    await rollback("0008_payments.down.sql");
    await rollback("0007_email.down.sql");
    await rollback("0006_shipping.down.sql");
    expect(await existingShippingTables()).toEqual([]);
    expect(await appliedMigrationCount()).toBe(6);
    expect(await ordersSnapshot()).toEqual(before);

    await rollback("0005_media_upload.down.sql");
    await rollback("0004_cart_customers_orders.down.sql");
    await rollback("0003_pricing_inventory.down.sql");
    await rollback("0002_admin_auth.down.sql");
    await rollback("0001_catalog.down.sql");
    await rollback("0000_health_check.down.sql");
  });

  it("upgrades a database that already holds 0003 data without touching it, and the down script leaves it intact", async () => {
    // A database exactly as release 0003 left it: everything applied, then 0004 rolled back (tables and bookkeeping row).
    await migrate(drizzle(pool), { migrationsFolder });
    await rollback("0016_email_provider_pin.down.sql");
    await rollback("0015_inventory_reserved_upper_bound.down.sql");
    await rollback("0014_split_listing.down.sql");
    await rollback("0013_product_type_option_guide_page.down.sql");
    await rollback("0012_banner.down.sql");
    await rollback("0011_append_only_truncate_payment_list.down.sql");
    await rollback("0010_search.down.sql");
    await rollback("0009_privacy.down.sql");
    await rollback("0008_payments.down.sql");
    await rollback("0007_email.down.sql");
    await rollback("0006_shipping.down.sql");
    await rollback("0005_media_upload.down.sql");
    await rollback("0004_cart_customers_orders.down.sql");
    expect(await appliedMigrationCount()).toBe(4);

    const productType = await pool.query(
      `insert into "product_type" (code, name) values ('upgrade_type', '{"uk":"t"}') returning id`,
    );
    const product = await pool.query(
      `insert into "product" (product_type_id, slug, title) values ($1, 'upgrade-product', '{"uk":"p"}') returning id`,
      [productType.rows[0].id],
    );
    const variant = await pool.query(
      `insert into "variant" (product_id, sku, option_signature) values ($1, 'UPGRADE-1', '') returning id`,
      [product.rows[0].id],
    );
    const variantId = variant.rows[0].id as string;
    const location = await pool.query(`select id from "location" where code = 'main'`);
    const locationId = location.rows[0].id as string;
    await pool.query(
      `insert into "price" (variant_id, currency, amount, compare_at_amount) values ($1, 'UAH', 10000, 12000)`,
      [variantId],
    );
    await pool.query(
      `insert into "inventory_level" (variant_id, location_id, on_hand, reserved) values ($1, $2, 7, 2)`,
      [variantId, locationId],
    );
    await pool.query(
      `insert into "stock_movement" (variant_id, location_id, delta, kind, on_hand_after, reason)
       values ($1, $2, 7, 'receipt', 7, 'upgrade test')`,
      [variantId, locationId],
    );
    const reservation = await pool.query(
      `insert into "reservation" (variant_id, location_id, quantity, status, expires_at, reference)
       values ($1, $2, 2, 'active', '2099-01-01T00:00:00Z', 'upgrade-ref') returning id`,
      [variantId, locationId],
    );
    const reservationId = reservation.rows[0].id as string;

    async function pricingInventorySnapshot(): Promise<unknown> {
      const result = await pool.query(
        `select
           (select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]') from "price" t) as price,
           (select coalesce(jsonb_agg(to_jsonb(t) order by t.variant_id), '[]') from "inventory_level" t) as level,
           (select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]') from "stock_movement" t) as movement,
           (select coalesce(jsonb_agg(jsonb_build_object('expiry_held', false) || to_jsonb(t) order by t.id), '[]') from "reservation" t) as reservation,
           (select coalesce(jsonb_agg(to_jsonb(t) order by t.code), '[]') from "location" t) as location,
           (select coalesce(jsonb_agg(jsonb_build_object('max_order_quantity', null) || to_jsonb(t) order by t.id), '[]') from "variant" t) as variant`,
      );
      return result.rows[0];
    }
    const before = await pricingInventorySnapshot();
    expect(JSON.stringify(before)).toContain("upgrade-ref");

    // The real migrator applies only 0004 to 0008 to this database.
    await migrate(drizzle(pool), { migrationsFolder });
    expect(await appliedMigrationCount()).toBe(FULL_MIGRATION_COUNT);
    expect(await existingCartCustomersOrdersTables()).toEqual([...cartCustomersOrdersTables]);
    expect(await pricingInventorySnapshot()).toEqual(before);

    // Use the new tables against the old data: an order line holds the old reservation.
    const order = await pool.query(
      `insert into "sales_order" (number, status, email, phone, first_name, last_name, locale, currency,
         subtotal_amount, shipping_total, discount_total, tax_total, total_amount, idempotency_key,
         request_fingerprint, expires_at)
       values ('0000-0001', 'awaiting_payment', 'upgrade@example.com', '+380501234567', 'A', 'B', 'uk', 'UAH',
         20000, 0, 0, 0, 20000, gen_random_uuid(), repeat('a', 64), '2099-01-01T00:00:00Z') returning id`,
    );
    const item = await pool.query(
      `insert into "order_item" (order_id, position, product_id, variant_id, sku, product_title, option_values,
         unit_amount, quantity, line_total, currency, requires_shipping)
       values ($1, 0, $2, $3, 'UPGRADE-1', '{"uk":"p"}', '[]', 10000, 2, 20000, 'UAH', true) returning id`,
      [order.rows[0].id, product.rows[0].id, variantId],
    );
    await pool.query(
      `insert into "order_item_reservation" (order_item_id, reservation_id) values ($1, $2)`,
      [item.rows[0].id, reservationId],
    );
    // The old reservation is now held by an order line.
    await expect(
      pool.query(`delete from "reservation" where id = $1`, [reservationId]),
    ).rejects.toMatchObject({ code: "23503" });

    // Down 0004: the new tables and their data are gone; every 0003 row is exactly as before.
    await rollback("0016_email_provider_pin.down.sql");
    await rollback("0015_inventory_reserved_upper_bound.down.sql");
    await rollback("0014_split_listing.down.sql");
    await rollback("0013_product_type_option_guide_page.down.sql");
    await rollback("0012_banner.down.sql");
    await rollback("0011_append_only_truncate_payment_list.down.sql");
    await rollback("0010_search.down.sql");
    await rollback("0009_privacy.down.sql");
    await rollback("0008_payments.down.sql");
    await rollback("0007_email.down.sql");
    await rollback("0006_shipping.down.sql");
    await rollback("0005_media_upload.down.sql");
    await rollback("0004_cart_customers_orders.down.sql");
    expect(await existingCartCustomersOrdersTables()).toEqual([]);
    expect(await appliedMigrationCount()).toBe(4);
    expect(await pricingInventorySnapshot()).toEqual(before);

    await rollback("0003_pricing_inventory.down.sql");
    await rollback("0002_admin_auth.down.sql");
    await rollback("0001_catalog.down.sql");
    await rollback("0000_health_check.down.sql");
  });
});
