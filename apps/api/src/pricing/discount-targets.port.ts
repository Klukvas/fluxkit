import { sql, type SQL } from "drizzle-orm";
import {
  DISCOUNT_TARGETS_FIND_MAX,
  DISCOUNT_TARGETS_LOCK_MAX,
  type DiscountTargetKind,
  type DiscountTargetsPort,
} from "@fluxkit/api-kit";
import { isTransaction, type DbExecutor, type Transaction } from "../common/transaction.js";
import { lockCategoryTreeShared } from "./discount-catalog.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS: readonly DiscountTargetKind[] = Object.freeze(["category", "product", "variant"]);

/** Lower-cased, deduplicated, sorted ids; a malformed call (a caller bug) throws before any statement. */
function checkedIds(kind: unknown, ids: readonly unknown[], max: number): string[] {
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

async function existing(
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

function assertTransaction(value: unknown): asserts value is Transaction {
  if (!isTransaction(value as DbExecutor)) {
    throw new TypeError(
      "DiscountTargetsPort.lockExisting needs the transaction of the FEATURE_DATABASE (the tx of db.transaction).",
    );
  }
}

/**
 * The `DISCOUNT_TARGETS` port of the API kit (discounts plan 3 "Targets", 6.1 step 3): a feature's admin write checks its
 * target UUIDs against the catalog with the placement's lock order (category tree shared, then product rows, then variant
 * rows, each `FOR SHARE` in id order), inside the feature's own transaction, before the feature locks its definition row;
 * a read marks removed targets without any lock. Reads `category`, `product` and `variant` ids only.
 */
export function createDiscountTargetsPort(db: DbExecutor): DiscountTargetsPort {
  return Object.freeze({
    async lockExisting(transaction: unknown, kind: DiscountTargetKind, ids: readonly string[]) {
      const checked = checkedIds(kind, ids, DISCOUNT_TARGETS_LOCK_MAX);
      assertTransaction(transaction);
      if (kind === "category") {
        await lockCategoryTreeShared(transaction);
      }
      return existing(transaction, kind, checked, true);
    },
    async findExisting(kind: DiscountTargetKind, ids: readonly string[]) {
      return existing(db, kind, checkedIds(kind, ids, DISCOUNT_TARGETS_FIND_MAX), false);
    },
  });
}
