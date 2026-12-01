import type pg from "pg";

/** TEST ONLY: a coupon definition as rows, written straight into the feature's tables. */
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

/** Inserts an ACTIVE percentage (10 %) whole-order coupon unless told otherwise; returns its id. */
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
