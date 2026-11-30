import { sql } from "drizzle-orm";
import type { DbExecutor } from "../common/transaction.js";

/**
 * The category facts of discount lines (core `DiscountPricedLine.categoryIds`, discounts plan 5.1): every category a
 * product is assigned to AND all of their ancestors, deduplicated, from the database (never the search index). One
 * statement for any number of products; `UNION` (not `UNION ALL`) ends the walk even on a damaged parent cycle. Every
 * product id gets an entry, empty when it has no category. Plain reads: no lock (placement takes its catalog locks
 * before it calls this).
 */
export async function listProductCategoryClosure(
  db: DbExecutor,
  productIds: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  const unique = [...new Set(productIds)];
  const closure = new Map<string, string[]>(unique.map((id) => [id, []]));
  if (unique.length === 0) {
    return closure;
  }
  const result = await db.execute<{ product_id: string; category_id: string }>(sql`
    with recursive closure (product_id, category_id) as (
      select product_id, category_id from product_category where product_id = any(${sql.param(unique)}::uuid[])
      union
      select closure.product_id, category.parent_id
        from closure inner join category on category.id = closure.category_id
       where category.parent_id is not null
    )
    select product_id, category_id from closure order by product_id, category_id`);
  for (const row of result.rows) {
    closure.get(row.product_id)?.push(row.category_id);
  }
  return closure;
}
