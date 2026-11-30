import { sql, type SQL } from "drizzle-orm";
import {
  DISCOUNT_TARGETS_FIND_MAX,
  type DiscountTargetKind,
  type DiscountTargetsPort,
} from "@fluxkit/api-kit";
import type { DbExecutor } from "../common/transaction.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS: readonly DiscountTargetKind[] = Object.freeze(["category", "product", "variant"]);

/** Lower-cased, deduplicated, sorted ids; a malformed call (a caller bug) throws before any statement. */
export function checkedTargetIds(kind: unknown, ids: readonly unknown[], max: number): string[] {
  if (!(KINDS as readonly unknown[]).includes(kind)) {
    throw new RangeError("A discount target kind must be category, product or variant");
  }
  if (!Array.isArray(ids) || ids.length > max) {
    throw new RangeError(`At most ${String(max)} discount target ids per call`);
  }
  if (!ids.every((id) => typeof id === "string" && UUID.test(id))) {
    throw new RangeError("A discount target id must be a UUID");
  }
  return [...new Set(ids.map((id) => (id as string).toLowerCase()))].sort();
}

/** The existing ids of one kind, in id order; `lock` adds `FOR SHARE` (product and variant rows). */
function existingStatement(kind: DiscountTargetKind, ids: readonly string[], lock: boolean): SQL {
  const wanted = sql`id = any(${sql.param([...ids])}::uuid[])`;
  const share = lock ? sql` for share` : sql``;
  switch (kind) {
    case "category":
      // Categories are never row-locked: every tree write takes the category-tree lock, held shared by the caller.
      return sql`select id::text as id from category where ${wanted} order by id`;
    case "product":
      return sql`select id::text as id from product where ${wanted} order by id${share}`;
    case "variant":
      return sql`select id::text as id from variant where ${wanted} order by id${share}`;
  }
}

/** The existing ids of one kind, frozen; `lock` (inside a transaction only) adds the placement's row locks. */
export async function existingTargets(
  db: DbExecutor,
  kind: DiscountTargetKind,
  ids: readonly string[],
  lock: boolean,
): Promise<readonly string[]> {
  if (ids.length === 0) {
    return Object.freeze([]);
  }
  const result = await db.execute<{ id: string }>(existingStatement(kind, ids, lock));
  return Object.freeze(result.rows.map((row) => row.id));
}

/**
 * The `DISCOUNT_TARGETS` port of the API kit (discounts plan 3 "Targets"): a read that marks removed targets when a
 * definition is shown, without any lock. The locking check of an admin write is `lockTargets` of the
 * `DISCOUNT_ADMIN_WRITES` scope (`discount-admin-writes.ts`). Reads `category`, `product` and `variant` ids only.
 */
export function createDiscountTargetsPort(db: DbExecutor): DiscountTargetsPort {
  return Object.freeze({
    async findExisting(kind: DiscountTargetKind, ids: readonly string[]) {
      return existingTargets(
        db,
        kind,
        checkedTargetIds(kind, ids, DISCOUNT_TARGETS_FIND_MAX),
        false,
      );
    },
  });
}
