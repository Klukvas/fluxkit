import { readFileSync } from "node:fs";
import { BASIS_POINTS_PER_UNIT, MAX_AMOUNT } from "@fluxkit/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COUPON_CODE_PATTERN } from "./code.js";
import { COUPON_CODE_SQL_PATTERN, SQL_BASIS_POINTS_PER_UNIT, SQL_MAX_AMOUNT } from "./schema.js";
import { insertCoupon } from "./test/coupon-rows.js";
import {
  COUPONS_DOWN_SQL,
  COUPONS_MIGRATIONS_TABLE,
  createScratchDatabase,
  migrateCore,
  migrateCoupons,
  type ScratchDatabase,
} from "./test/database.js";

const JOURNAL = JSON.parse(
  readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"),
) as { entries: { tag: string; when: number }[] };

const FEATURE_TABLES = [
  "coupon",
  "coupon_category",
  "coupon_currency",
  "coupon_product",
  "coupon_variant",
];

/*
 * Migration 0000_coupons (discounts plan 7, "Feature table"): up, down, up, down on a scratch `_test` database; every
 * row CHECK; the parent cascade; NO foreign key to the catalog (a target never blocks a catalog delete); the core schema
 * is the same before the migration and after its down script.
 */
describe("migration 0000_coupons", () => {
  let database: ScratchDatabase;
  const downSql = readFileSync(COUPONS_DOWN_SQL, "utf8");

  const query = <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
    database.pool.query<T>(text, values);

  async function featureTables(): Promise<string[]> {
    const { rows } = await query<{ name: string }>(
      `select tablename as name from pg_tables where schemaname = 'public' and tablename like 'coupon%' order by 1`,
    );
    return rows.map((row) => row.name);
  }

  /** Every public table, column, constraint and index outside the feature: the core schema's fingerprint. */
  async function coreSchema(): Promise<string[]> {
    const { rows } = await query<{ item: string }>(
      `select 'column ' || table_name || '.' || column_name || ' ' || data_type as item
         from information_schema.columns
        where table_schema = 'public' and table_name not like 'coupon%'
       union all
       select 'constraint ' || conrelid::regclass::text || ' ' || conname
         from pg_constraint join pg_namespace n on n.oid = connamespace
        where n.nspname = 'public' and conrelid::regclass::text not like 'coupon%'
       union all
       select 'index ' || indexname from pg_indexes
        where schemaname = 'public' and tablename not like 'coupon%'
       union all
       select 'migration ' || created_at::text from drizzle.__drizzle_migrations
       order by 1`,
    );
    return rows.map((row) => row.item);
  }

  async function recordedMigrations(): Promise<number[]> {
    const { rows } = await query<{ created_at: string }>(
      `select created_at::text from drizzle.${COUPONS_MIGRATIONS_TABLE} order by created_at`,
    );
    return rows.map((row) => Number(row.created_at));
  }

  async function foreignKeysOfFeature(): Promise<
    { table: string; references: string; onDelete: string }[]
  > {
    const { rows } = await query<{ tbl: string; ref: string; del: string }>(
      `select conrelid::regclass::text as tbl, confrelid::regclass::text as ref, confdeltype::text as del
         from pg_constraint where contype = 'f' and conrelid::regclass::text like 'coupon%' order by 1`,
    );
    return rows.map((row) => ({ table: row.tbl, references: row.ref, onDelete: row.del }));
  }

  let coreBefore: string[];

  beforeAll(async () => {
    database = await createScratchDatabase();
    await migrateCore(database.pool);
    coreBefore = await coreSchema();
  });

  afterAll(async () => {
    await database.drop();
  });

  it("has one journal entry, and the down script deletes exactly its row", () => {
    expect(JOURNAL.entries.map((entry) => entry.tag)).toEqual(["0000_coupons"]);
    const when = JOURNAL.entries[0]?.when;
    expect(downSql).toContain(
      `DELETE FROM "drizzle"."${COUPONS_MIGRATIONS_TABLE}" WHERE "created_at" = ${String(when)};`,
    );
  });

  it("goes up, down, up and down again, and the down leaves the core exactly as it was", async () => {
    const whens = JOURNAL.entries.map((entry) => entry.when);
    for (let round = 0; round < 2; round += 1) {
      await migrateCoupons(database.pool);
      expect(await featureTables()).toEqual(FEATURE_TABLES);
      expect(await recordedMigrations()).toEqual(whens);
      expect(await coreSchema()).toEqual(coreBefore);

      await query(downSql);
      expect(await featureTables()).toEqual([]);
      expect(await recordedMigrations()).toEqual([]);
      expect(await coreSchema()).toEqual(coreBefore);
    }
  });

  it("mirrors the code pattern and the core money limits", () => {
    expect(COUPON_CODE_SQL_PATTERN).toBe(COUPON_CODE_PATTERN.source);
    expect(SQL_MAX_AMOUNT).toBe(MAX_AMOUNT);
    expect(SQL_BASIS_POINTS_PER_UNIT).toBe(BASIS_POINTS_PER_UNIT);
  });

  describe("once up", () => {
    beforeAll(async () => {
      await migrateCoupons(database.pool);
    });

    it("has only the parent cascades as foreign keys, none to the catalog", async () => {
      // `c` = ON DELETE CASCADE.
      expect(await foreignKeysOfFeature()).toEqual([
        { table: "coupon_category", references: "coupon", onDelete: "c" },
        { table: "coupon_currency", references: "coupon", onDelete: "c" },
        { table: "coupon_product", references: "coupon", onDelete: "c" },
        { table: "coupon_variant", references: "coupon", onDelete: "c" },
      ]);
      const { rows } = await query<{ indexname: string }>(
        `select indexname from pg_indexes where tablename like 'coupon%' order by 1`,
      );
      expect(rows.map((row) => row.indexname)).toEqual([
        "coupon_category_category_id_idx",
        "coupon_category_pkey",
        "coupon_code_key",
        "coupon_currency_pkey",
        "coupon_pkey",
        "coupon_product_pkey",
        "coupon_product_product_id_idx",
        "coupon_updated_at_id_idx",
        "coupon_variant_pkey",
        "coupon_variant_variant_id_idx",
      ]);
    });

    it("defaults to inactive, no sale items, revision 1, and timestamps", async () => {
      const { rows } = await query<Record<string, unknown>>(
        `insert into coupon (code, type, basis_points, scope) values ('DEFAULTS', 'percentage', 500, 'order')
         returning active, allow_sale_items, revision, deleted_at, created_at is not null as created,
                   updated_at is not null as updated`,
      );
      expect(rows[0]).toEqual({
        active: false,
        allow_sale_items: false,
        revision: 1,
        deleted_at: null,
        created: true,
        updated: true,
      });
    });

    /** One `coupon` insert with the given columns over a valid whole-order 10 % row. */
    async function insertParent(columns: Record<string, unknown>): Promise<void> {
      const row: Record<string, unknown> = {
        code: `C${Math.random().toString(36).slice(2, 10).toUpperCase()}`,
        type: "percentage",
        basis_points: 1000,
        scope: "order",
        ...columns,
      };
      const names = Object.keys(row);
      await query(
        `insert into coupon (${names.join(", ")}) values (${names.map((_, i) => `$${String(i + 1)}`).join(", ")})`,
        Object.values(row),
      );
    }

    it.each([
      ["coupon_code_check", { code: "lower" }],
      ["coupon_code_check", { code: "AB" }],
      ["coupon_code_check", { code: "A".repeat(33) }],
      ["coupon_code_check", { code: "-ABC" }],
      ["coupon_code_check", { code: "AB C" }],
      ["coupon_type_check", { type: "bogo", basis_points: null }],
      ["coupon_scope_check", { scope: "brand" }],
      ["coupon_basis_points_check", { basis_points: null }],
      ["coupon_basis_points_check", { basis_points: 0 }],
      ["coupon_basis_points_check", { basis_points: 10_001 }],
      ["coupon_basis_points_check", { type: "fixed", basis_points: 100 }],
      ["coupon_basis_points_check", { type: "free_shipping", basis_points: 100 }],
      [
        "coupon_free_shipping_scope_check",
        { type: "free_shipping", basis_points: null, scope: "product" },
      ],
      [
        "coupon_dates_check",
        { starts_at: "2030-01-02T00:00:00Z", ends_at: "2030-01-01T00:00:00Z" },
      ],
      [
        "coupon_dates_check",
        { starts_at: "2030-01-01T00:00:00Z", ends_at: "2030-01-01T00:00:00Z" },
      ],
      ["coupon_total_limit_check", { total_limit: 0 }],
      ["coupon_per_customer_limit_check", { per_customer_limit: -1 }],
      ["coupon_revision_check", { revision: 0 }],
      ["coupon_deleted_inactive_check", { deleted_at: "2030-01-01T00:00:00Z", active: true }],
    ])("refuses a coupon row breaking %s (%j)", async (constraint, columns) => {
      await expect(insertParent(columns)).rejects.toThrow(new RegExp(constraint));
    });

    it("accepts the valid edges of each coupon check", async () => {
      for (const columns of [
        { basis_points: 1 },
        { basis_points: 10_000 },
        { type: "fixed", basis_points: null, scope: "variant" },
        { type: "free_shipping", basis_points: null },
        { starts_at: "2030-01-01T00:00:00Z", ends_at: "2030-01-01T00:00:00.001Z" },
        { starts_at: "2030-01-01T00:00:00Z" },
        { total_limit: 1, per_customer_limit: 1 },
        { deleted_at: "2030-01-01T00:00:00Z", active: false },
        { code: "A1_-".padEnd(32, "Z") },
      ]) {
        await expect(insertParent(columns), JSON.stringify(columns)).resolves.toBeUndefined();
      }
    });

    it("keeps codes unique for ever (a soft-deleted code stays reserved)", async () => {
      await insertCoupon(database.pool, { code: "RESERVED", deleted: true });
      await expect(insertCoupon(database.pool, { code: "RESERVED" })).rejects.toThrow(
        /coupon_code_key/,
      );
    });

    it.each([
      ["coupon_currency_currency_check", { currency: "uah", fixed_amount: 1 }],
      ["coupon_currency_terms_check", { fixed_amount: null, minimum_subtotal: null }],
      ["coupon_currency_fixed_amount_check", { fixed_amount: 0 }],
      ["coupon_currency_fixed_amount_check", { fixed_amount: MAX_AMOUNT + 1 }],
      ["coupon_currency_minimum_subtotal_check", { minimum_subtotal: -1 }],
      ["coupon_currency_minimum_subtotal_check", { minimum_subtotal: MAX_AMOUNT + 1 }],
    ])("refuses a currency row breaking %s (%j)", async (constraint, columns) => {
      const couponId = await insertCoupon(database.pool, {
        code: `CUR${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
      });
      const row: Record<string, unknown> = {
        coupon_id: couponId,
        currency: "UAH",
        fixed_amount: null,
        minimum_subtotal: null,
        ...columns,
      };
      await expect(
        query(
          "insert into coupon_currency (coupon_id, currency, fixed_amount, minimum_subtotal) values ($1, $2, $3, $4)",
          [row.coupon_id, row.currency, row.fixed_amount, row.minimum_subtotal],
        ),
      ).rejects.toThrow(new RegExp(constraint));
    });

    it("keeps one currency row per coupon and currency, and accepts the valid edges", async () => {
      const couponId = await insertCoupon(database.pool, { code: "EDGES" });
      await query(
        "insert into coupon_currency (coupon_id, currency, fixed_amount, minimum_subtotal) values ($1, 'UAH', $2, 0)",
        [couponId, MAX_AMOUNT],
      );
      await query(
        "insert into coupon_currency (coupon_id, currency, fixed_amount, minimum_subtotal) values ($1, 'EUR', 1, $2)",
        [couponId, MAX_AMOUNT],
      );
      await expect(
        query(
          "insert into coupon_currency (coupon_id, currency, minimum_subtotal) values ($1, 'UAH', 5)",
          [couponId],
        ),
      ).rejects.toThrow(/coupon_currency_pkey/);
      await expect(
        query(
          "insert into coupon_currency (coupon_id, currency, minimum_subtotal) values (gen_random_uuid(), 'UAH', 5)",
        ),
      ).rejects.toThrow(/coupon_currency_coupon_id_fkey/);
    });

    it("targets: one row per target, the parent must exist, and any UUID is accepted (no catalog check)", async () => {
      for (const [table, column] of [
        ["coupon_category", "category_id"],
        ["coupon_product", "product_id"],
        ["coupon_variant", "variant_id"],
      ] as const) {
        const couponId = await insertCoupon(database.pool, {
          code: `T${table.slice(7, 10).toUpperCase()}`,
        });
        await query(`insert into ${table} (coupon_id, ${column}) values ($1, gen_random_uuid())`, [
          couponId,
        ]);
        const target = "00000000-0000-4000-8000-000000000001";
        await query(`insert into ${table} (coupon_id, ${column}) values ($1, $2)`, [
          couponId,
          target,
        ]);
        await expect(
          query(`insert into ${table} (coupon_id, ${column}) values ($1, $2)`, [couponId, target]),
        ).rejects.toThrow(new RegExp(`${table}_pkey`));
        await expect(
          query(`insert into ${table} (coupon_id, ${column}) values (gen_random_uuid(), $1)`, [
            target,
          ]),
        ).rejects.toThrow(new RegExp(`${table}_coupon_id_fkey`));
      }
    });

    it("deleting a coupon cascades to its currency and target rows", async () => {
      const couponId = await insertCoupon(database.pool, {
        code: "CASCADE",
        scope: "product",
        targets: ["00000000-0000-4000-8000-000000000009"],
        currencies: [{ currency: "UAH", minimumSubtotal: 100 }],
      });
      await query("delete from coupon where id = $1", [couponId]);
      const { rows } = await query<{ count: number }>(
        `select (select count(*) from coupon_currency where coupon_id = $1)::int
              + (select count(*) from coupon_product where coupon_id = $1)::int as count`,
        [couponId],
      );
      expect(rows[0]?.count).toBe(0);
    });

    it("a targeted category, product and variant can still be deleted from the catalog; the target stays inert", async () => {
      const type = await query<{ id: string }>(
        `insert into product_type (code, name) values ('coupon_mig_type', '{"uk":"Тип"}') returning id`,
      );
      const product = await query<{ id: string }>(
        `insert into product (product_type_id, slug, title) values ($1, 'coupon-mig-product', '{"uk":"Товар"}') returning id`,
        [type.rows[0]?.id],
      );
      const productId = product.rows[0]?.id;
      const variant = await query<{ id: string }>(
        `insert into variant (product_id, sku, option_signature, is_default) values ($1, 'COUPON-MIG-1', '', true) returning id`,
        [productId],
      );
      const variantId = variant.rows[0]?.id ?? "";
      const category = await query<{ id: string }>(
        `insert into category (slug, name) values ('coupon-mig-category', '{"uk":"Категорія"}') returning id`,
      );
      const categoryId = category.rows[0]?.id ?? "";
      await insertCoupon(database.pool, {
        code: "CATDEL",
        scope: "category",
        targets: [categoryId],
      });
      await insertCoupon(database.pool, {
        code: "PRODDEL",
        scope: "product",
        targets: [productId ?? ""],
      });
      await insertCoupon(database.pool, { code: "VARDEL", scope: "variant", targets: [variantId] });

      await query("delete from variant where id = $1", [variantId]);
      await query("delete from product where id = $1", [productId]);
      await query("delete from category where id = $1", [categoryId]);

      const { rows } = await query<{ category: number; product: number; variant: number }>(
        `select (select count(*) from coupon_category where category_id = $1)::int as category,
                (select count(*) from coupon_product where product_id = $2)::int as product,
                (select count(*) from coupon_variant where variant_id = $3)::int as variant`,
        [categoryId, productId, variantId],
      );
      expect(rows[0]).toEqual({ category: 1, product: 1, variant: 1 });
    });

    it("its down script drops the definitions only: core rows stay", async () => {
      const before = await query<{ count: number }>(
        "select count(*)::int as count from product_type",
      );
      await query(downSql);
      expect(await featureTables()).toEqual([]);
      const after = await query<{ count: number }>(
        "select count(*)::int as count from product_type",
      );
      expect(after.rows[0]?.count).toBe(before.rows[0]?.count);
      expect(await coreSchema()).toEqual(coreBefore);
    });
  });
});
