import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import type { TestFeatureMigrations } from "../migrate.js";

/*
 * TEST ONLY, OWNED BY THE COUPONS FEATURE (`packages/features/coupons/README.md`, "Removing the feature"): this folder
 * holds the coupons specs that need the real API host (cart, checkout, the use counts and the use lock), which a feature
 * package cannot start because packages never import apps. It is deleted together with the feature. Nothing here imports
 * the feature: the API discovers it on disk like in production (`FEATURES_ENABLED=coupons`), and coupon rows are written
 * with SQL into its tables.
 */

/** The coupons feature's journal, for `ensureMigrated([COUPONS_MIGRATIONS])`. */
export const COUPONS_MIGRATIONS: TestFeatureMigrations = Object.freeze({
  name: "coupons",
  folder: fileURLToPath(
    new URL("../../../../../packages/features/coupons/drizzle", import.meta.url),
  ),
});

export interface CouponRowsInput {
  readonly code: string;
  readonly type?: "percentage" | "fixed" | "free_shipping";
  readonly basisPoints?: number | null;
  readonly scope?: "order" | "category" | "product" | "variant";
  readonly targets?: readonly string[];
  readonly allowSaleItems?: boolean;
  readonly active?: boolean;
  readonly startsAt?: Date | null;
  readonly endsAt?: Date | null;
  readonly totalLimit?: number | null;
  readonly perCustomerLimit?: number | null;
  readonly revision?: number;
  readonly deleted?: boolean;
  readonly currencies?: readonly {
    readonly currency: string;
    readonly fixedAmount?: number | null;
    readonly minimumSubtotal?: number | null;
  }[];
}

const TARGET_TABLE = {
  category: ["coupon_category", "category_id"],
  product: ["coupon_product", "product_id"],
  variant: ["coupon_variant", "variant_id"],
} as const;

/** A fresh code for one test: 3 to 32 characters of the coupon pattern. */
export function couponCode(prefix: string): string {
  return `${prefix}${randomUUID().replaceAll("-", "").slice(0, 8)}`.toUpperCase();
}

/** Inserts an ACTIVE 10 % whole-order coupon unless told otherwise; returns its id. */
export async function insertCoupon(pool: pg.Pool, input: CouponRowsInput): Promise<string> {
  const type = input.type ?? "percentage";
  const scope = input.scope ?? "order";
  const deleted = input.deleted ?? false;
  const defaultPoints = type === "percentage" ? 1000 : null;
  const result = await pool.query<{ id: string }>(
    `insert into coupon (code, type, basis_points, scope, allow_sale_items, active, starts_at, ends_at,
                         total_limit, per_customer_limit, revision, deleted_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, case when $12::boolean then now() end) returning id`,
    [
      input.code,
      type,
      input.basisPoints === undefined ? defaultPoints : input.basisPoints,
      scope,
      input.allowSaleItems ?? false,
      input.active ?? !deleted,
      input.startsAt ?? null,
      input.endsAt ?? null,
      input.totalLimit ?? null,
      input.perCustomerLimit ?? null,
      input.revision ?? 1,
      deleted,
    ],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error("Test setup bug: the coupon insert returned no row");
  for (const row of input.currencies ?? []) {
    await pool.query(
      "insert into coupon_currency (coupon_id, currency, fixed_amount, minimum_subtotal) values ($1, $2, $3, $4)",
      [id, row.currency, row.fixedAmount ?? null, row.minimumSubtotal ?? null],
    );
  }
  if (scope !== "order") {
    const [table, column] = TARGET_TABLE[scope];
    for (const target of input.targets ?? []) {
      await pool.query(`insert into ${table} (coupon_id, ${column}) values ($1, $2)`, [id, target]);
    }
  }
  return id;
}

/** TEST ONLY: categories for category-scoped codes (a parent and its child), removed by `cleanup`. */
export class CouponCategories {
  private readonly ids: string[] = [];

  constructor(private readonly pool: pg.Pool) {}

  async create(parentId: string | null = null): Promise<string> {
    const result = await this.pool.query<{ id: string }>(
      `insert into category (slug, name, parent_id) values ($1, '{"uk":"Категорія","en":"Category"}', $2) returning id`,
      [`coupon-cat-${randomUUID().slice(0, 12)}`, parentId],
    );
    const id = result.rows[0]?.id;
    if (id === undefined) throw new Error("Test setup bug: the category insert returned no row");
    this.ids.push(id);
    return id;
  }

  async assign(productId: string, categoryId: string): Promise<void> {
    await this.pool.query(
      "insert into product_category (product_id, category_id, is_primary) values ($1, $2, true)",
      [productId, categoryId],
    );
  }

  /** Children first; assignments go with the products (the cart catalog's cleanup). */
  async cleanup(): Promise<void> {
    await this.pool.query("delete from product_category where category_id = any($1::uuid[])", [
      this.ids,
    ]);
    for (const id of [...this.ids].reverse()) {
      await this.pool.query("delete from category where id = $1", [id]);
    }
    this.ids.length = 0;
  }
}
