import { Inject, Injectable } from "@nestjs/common";
import { FEATURE_DATABASE } from "@fluxkit/api-kit";
import { and, count, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { couponLockKey } from "./code.js";
import type { CouponCurrencyTerms, CouponScope, CouponTerms, CouponType } from "./definition.js";
import {
  coupon,
  couponCategory,
  couponCurrency,
  couponProduct,
  couponVariant,
  type CouponRow,
} from "./schema.js";

/** The API's database or a transaction on it (the `tx` of `db.transaction`). */
export type CouponExecutor = Pick<NodePgDatabase, "select" | "insert" | "update" | "delete">;

const TARGET_TABLES = {
  category: couponCategory,
  product: couponProduct,
  variant: couponVariant,
} as const;

/** A coupon's child rows: its currency rows and the target UUIDs of its scope. */
export interface CouponChildren {
  readonly currencies: readonly CouponCurrencyTerms[];
  readonly targets: readonly string[];
}

export interface CouponListFilter {
  readonly active?: boolean;
  readonly type?: CouponType;
  readonly deleted: boolean;
}

/** The parent columns an admin write sets (identity, timestamps and revision are the repository's). */
export interface CouponParentValues {
  readonly basisPoints: number | null;
  readonly scope: CouponScope;
  readonly allowSaleItems: boolean;
  readonly active: boolean;
  readonly startsAt: Date | null;
  readonly endsAt: Date | null;
  readonly totalLimit: number | null;
  readonly perCustomerLimit: number | null;
}

/** The parent columns of a definition's terms. */
function parentValuesOf(terms: CouponParentValues): CouponParentValues {
  return {
    basisPoints: terms.basisPoints,
    scope: terms.scope,
    allowSaleItems: terms.allowSaleItems,
    active: terms.active,
    startsAt: terms.startsAt,
    endsAt: terms.endsAt,
    totalLimit: terms.totalLimit,
    perCustomerLimit: terms.perCustomerLimit,
  };
}

/**
 * Data access of the feature's own tables (discounts plan 7). The catalog and order history are never read here: targets
 * go through the host (`DISCOUNT_ADMIN_WRITES` locks, `DISCOUNT_TARGETS` reads), uses through the write scope's
 * `limitFacts` and `DISCOUNT_HISTORY`.
 */
@Injectable()
export class CouponRepository {
  constructor(@Inject(FEATURE_DATABASE) private readonly db: NodePgDatabase) {}

  async find(id: string, executor: CouponExecutor = this.db): Promise<CouponRow | undefined> {
    const [row] = await executor.select().from(coupon).where(eq(coupon.id, id));
    return row;
  }

  /**
   * The definition's fair key EXCLUSIVE (`couponLockKey`), held until the transaction ends: taken after every catalog
   * target lock and before `lock`. Placements take it shared before their row lock, so a waiting edit is next in line
   * however many placements keep coming (C2 review M1).
   */
  async lockKey(tx: NodePgDatabase, code: string): Promise<void> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${couponLockKey(code)}, 0))`,
    );
  }

  /**
   * The row with `FOR UPDATE`, held until the transaction ends: a placement's `FOR SHARE` waits for it and it waits for
   * the placements holding the row (plan 6.1 step 3, 6.2). Take every catalog target lock BEFORE this one.
   */
  async lock(tx: CouponExecutor, id: string): Promise<CouponRow | undefined> {
    const [row] = await tx.select().from(coupon).where(eq(coupon.id, id)).for("update");
    return row;
  }

  async codeExists(code: string): Promise<boolean> {
    const [row] = await this.db.select({ id: coupon.id }).from(coupon).where(eq(coupon.code, code));
    return row !== undefined;
  }

  /** The child rows of several coupons, four statements whatever their number. */
  async childrenOf(
    ids: readonly string[],
    executor: CouponExecutor = this.db,
  ): Promise<ReadonlyMap<string, CouponChildren>> {
    const children = new Map<string, { currencies: CouponCurrencyTerms[]; targets: string[] }>(
      ids.map((id) => [id, { currencies: [], targets: [] }]),
    );
    if (ids.length === 0) return children;
    const currencies = await executor
      .select()
      .from(couponCurrency)
      .where(inArray(couponCurrency.couponId, [...ids]))
      .orderBy(couponCurrency.couponId, couponCurrency.currency);
    for (const row of currencies) {
      children.get(row.couponId)?.currencies.push({
        currency: row.currency,
        fixedAmount: row.fixedAmount,
        minimumSubtotal: row.minimumSubtotal,
      });
    }
    for (const table of Object.values(TARGET_TABLES)) {
      const targets = await executor
        .select()
        .from(table)
        .where(inArray(table.couponId, [...ids]))
        .orderBy(table.couponId, table.targetId);
      for (const row of targets) children.get(row.couponId)?.targets.push(row.targetId);
    }
    return children;
  }

  /**
   * The one writer of a new definition (the admin create and the demo seed): the parent row, then its currency and target
   * rows, in the caller's transaction. The terms must already pass the definition rules.
   */
  async create(tx: CouponExecutor, terms: CouponTerms): Promise<CouponRow> {
    const row = await this.insert(tx, {
      code: terms.code,
      type: terms.type,
      ...parentValuesOf(terms),
    });
    await this.replaceChildren(tx, row.id, terms.scope, terms);
    return row;
  }

  private async insert(
    tx: CouponExecutor,
    values: CouponParentValues & { readonly code: string; readonly type: CouponType },
  ): Promise<CouponRow> {
    const [row] = await tx.insert(coupon).values(values).returning();
    if (row === undefined) throw new Error("The coupon insert returned no row");
    return row;
  }

  /** The parent's new values, `revision + 1` and `updated_at = now()`, in one statement. */
  async update(tx: CouponExecutor, id: string, terms: CouponParentValues): Promise<void> {
    await tx
      .update(coupon)
      .set({
        ...parentValuesOf(terms),
        revision: sql`${coupon.revision} + 1`,
        updatedAt: sql`now()`,
      })
      .where(eq(coupon.id, id));
  }

  /** Replaces every currency and target row (targets only for a target scope). */
  async replaceChildren(
    tx: CouponExecutor,
    id: string,
    scope: CouponScope,
    children: CouponChildren,
  ): Promise<void> {
    await this.deleteChildren(tx, id);
    if (children.currencies.length > 0) {
      await tx.insert(couponCurrency).values(
        children.currencies.map((row) => ({
          couponId: id,
          currency: row.currency,
          fixedAmount: row.fixedAmount,
          minimumSubtotal: row.minimumSubtotal,
        })),
      );
    }
    if (scope !== "order" && children.targets.length > 0) {
      await tx
        .insert(TARGET_TABLES[scope])
        .values(children.targets.map((targetId) => ({ couponId: id, targetId })));
    }
  }

  /** Soft delete (plan 7): deleted, inactive, `revision + 1`, children gone; the row (and so its code) stays. */
  async softDelete(tx: CouponExecutor, id: string): Promise<void> {
    await tx
      .update(coupon)
      .set({
        active: false,
        deletedAt: sql`now()`,
        revision: sql`${coupon.revision} + 1`,
        updatedAt: sql`now()`,
      })
      .where(eq(coupon.id, id));
    await this.deleteChildren(tx, id);
  }

  /** One admin list page, newest change first (`coupon_updated_at_id_idx`), and the total of the filter. */
  async page(
    filter: CouponListFilter,
    window: { readonly limit: number; readonly offset: number },
  ): Promise<{ rows: CouponRow[]; total: number }> {
    const conditions: SQL[] = [
      filter.deleted ? isNotNull(coupon.deletedAt) : isNull(coupon.deletedAt),
    ];
    if (filter.active !== undefined) conditions.push(eq(coupon.active, filter.active));
    if (filter.type !== undefined) conditions.push(eq(coupon.type, filter.type));
    const where = and(...conditions);
    const rows = await this.db
      .select()
      .from(coupon)
      .where(where)
      .orderBy(sql`${coupon.updatedAt} desc`, sql`${coupon.id} desc`)
      .limit(window.limit)
      .offset(window.offset);
    const [total] = await this.db.select({ total: count() }).from(coupon).where(where);
    return { rows, total: total?.total ?? 0 };
  }

  /** Code and deletion of the given coupons (deleted ones included), for the report. */
  async codesOf(
    ids: readonly string[],
  ): Promise<ReadonlyMap<string, { code: string; deleted: boolean }>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .select({ id: coupon.id, code: coupon.code, deletedAt: coupon.deletedAt })
      .from(coupon)
      .where(inArray(coupon.id, [...ids]));
    return new Map(
      rows.map((row) => [row.id, { code: row.code, deleted: row.deletedAt !== null }]),
    );
  }

  private async deleteChildren(tx: CouponExecutor, id: string): Promise<void> {
    await tx.delete(couponCurrency).where(eq(couponCurrency.couponId, id));
    for (const table of Object.values(TARGET_TABLES)) {
      await tx.delete(table).where(eq(table.couponId, id));
    }
  }
}
