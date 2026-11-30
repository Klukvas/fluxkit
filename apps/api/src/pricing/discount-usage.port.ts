import { count, eq, sql, type SQL } from "drizzle-orm";
import type { DiscountLimitFacts, DiscountUsageReader } from "@fluxkit/api-kit";
import { isValidCode } from "@fluxkit/core";
import type { DbExecutor } from "../common/transaction.js";
import type { Database } from "../database/database.module.js";
import { orderDiscount, salesOrder } from "../database/schema/index.js";
import type { ExpiringPort } from "./transaction-read.port.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Which uses to count. `customerId` narrows the count to the orders of one customer (per-customer limits). */
export interface DiscountUsageQuery {
  readonly source: string;
  readonly definitionId: string;
  readonly customerId?: string | undefined;
}

/**
 * The host-private use counts (no longer handed to a feature: the host counts and checks limits itself). Each call is
 * one separate statement on the bound executor. `serialize` takes the use lock of one definition for the rest of the
 * caller's transaction (see `serializeDiscountUses`).
 */
export interface DiscountUsagePort {
  count(query: DiscountUsageQuery): Promise<number>;
  limitFacts(source: string, definitionId: string): Promise<DiscountLimitFacts>;
  serialize(source: string, definitionId: string): Promise<void>;
}

/** The text of the use lock of one definition (`pg_advisory_xact_lock(hashtextextended(<key>, 0))`). */
export function discountUseLockKey(source: string, definitionId: string): string {
  checkDefinition(source, definitionId);
  return `discount-use:${source}:${definitionId}`;
}

function checkDefinition(source: string, definitionId: string): void {
  if (!isValidCode(source)) {
    throw new RangeError("A discount source must match ^[a-z][a-z0-9_]{0,63}$");
  }
  if (!UUID.test(definitionId)) {
    throw new RangeError("A discount definition id must be a UUID");
  }
}

/**
 * The host owns use-count serialization (it does not rely on the adjuster's parent lock nor on the inherited isolation
 * level): before the counts of a placement or an admin limit read, it takes a transaction-scoped advisory lock on the
 * definition and refuses anything but READ COMMITTED, where each later count statement sees every use committed before
 * the lock was granted. Lock order: the feature's parent row (coupon) -> this use lock -> inventory and reservations ->
 * snapshot inserts. Released at commit or rollback. A programming error (not READ COMMITTED) throws.
 */
export async function serializeDiscountUses(
  db: DbExecutor,
  source: string,
  definitionId: string,
): Promise<void> {
  const key = discountUseLockKey(source, definitionId);
  const isolation = await db.execute<{ isolation: string }>(
    sql`select current_setting('transaction_isolation') as isolation`,
  );
  const level = isolation.rows[0]?.isolation;
  if (level !== "read committed") {
    throw new Error(
      `Discount use counts must run in a READ COMMITTED transaction (found ${String(level)})`,
    );
  }
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

/**
 * Which snapshots hold a use: every one whose order is not an unpaid cancellation or expiry,
 * `NOT (status IN ('cancelled','expired') AND paid_at IS NULL)` (plan 6.1 step 5, owner answer 1A).
 */
export function heldUse(): SQL {
  return sql`NOT (${salesOrder.status} IN ('cancelled', 'expired') AND ${salesOrder.paidAt} IS NULL)`;
}

function allOf(conditions: readonly SQL[]): SQL {
  return sql`(${sql.join([...conditions], sql` AND `)})`;
}

function definitionOf(source: string, definitionId: string): SQL {
  checkDefinition(source, definitionId);
  return allOf([
    eq(orderDiscount.source, source),
    eq(orderDiscount.sourceId, definitionId),
    heldUse(),
  ]);
}

async function countUses(db: DbExecutor, query: DiscountUsageQuery): Promise<number> {
  const conditions = [definitionOf(query.source, query.definitionId)];
  if (query.customerId !== undefined) {
    if (!UUID.test(query.customerId)) {
      throw new RangeError("A customer id must be a UUID");
    }
    conditions.push(eq(salesOrder.customerId, query.customerId));
  }
  const [row] = await db
    .select({ uses: count() })
    .from(orderDiscount)
    .innerJoin(salesOrder, eq(salesOrder.id, orderDiscount.orderId))
    .where(allOf(conditions));
  return row?.uses ?? 0;
}

/** Both facts in ONE statement, so they come from one snapshot even under READ COMMITTED. */
async function limitFactsOf(
  db: DbExecutor,
  source: string,
  definitionId: string,
): Promise<DiscountLimitFacts> {
  const held = definitionOf(source, definitionId);
  const result = await db.execute<{ total_uses: string; max_uses_by_one_customer: string }>(sql`
    with held as (
      select ${salesOrder.customerId} as customer_id
      from ${orderDiscount} inner join ${salesOrder} on ${salesOrder.id} = ${orderDiscount.orderId}
      where ${held}
    )
    select
      (select count(*) from held) as total_uses,
      (select coalesce(max(uses), 0) from (
        select count(*) as uses from held where customer_id is not null group by customer_id
      ) as per_customer) as max_uses_by_one_customer
  `);
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error("The limit facts query returned no row");
  }
  return Object.freeze({
    totalUses: Number(row.total_uses),
    maxUsesByOneCustomer: Number(row.max_uses_by_one_customer),
  });
}

/**
 * The host-private `DiscountUsagePort` (plan 4.1, 6.1 step 5, 6.2), bound to the caller's executor: each call is one
 * separate statement in that transaction, so at placement (READ COMMITTED) a count taken after the feature's parent lock
 * sees every use committed before the lock was granted. Read-only; no historical order is locked. Malformed ids are a
 * caller bug and throw before any statement runs.
 */
export function createDiscountUsagePort(db: DbExecutor): ExpiringPort<DiscountUsagePort> {
  let expired = false;
  const live = (): void => {
    if (expired) {
      throw new Error("The discount usage port expired when its evaluation ended");
    }
  };
  const port: DiscountUsagePort = {
    async count(query) {
      live();
      return countUses(db, query);
    },
    async limitFacts(source, definitionId) {
      live();
      return limitFactsOf(db, source, definitionId);
    },
    async serialize(source, definitionId) {
      live();
      return serializeDiscountUses(db, source, definitionId);
    },
  };
  return {
    port: Object.freeze(port),
    expire: () => {
      expired = true;
    },
  };
}

/**
 * The public `DISCOUNT_USAGE` reader (API kit) for a feature's admin limit edit: each call opens its own short READ
 * COMMITTED transaction on the pool, takes the definition's use lock, reads both facts in one statement and commits. The
 * caller's admin transaction holds the definition's parent lock, and every placement takes that parent lock before its
 * count and insert, so no new use commits between this read and the edit's commit; a concurrent release can only lower
 * the facts (a conservative check).
 */
export function createDiscountUsageReader(database: Database): DiscountUsageReader {
  return Object.freeze({
    async limitFacts(source: string, definitionId: string): Promise<DiscountLimitFacts> {
      checkDefinition(source, definitionId);
      return database.transaction(
        async (transaction) => {
          await serializeDiscountUses(transaction, source, definitionId);
          return limitFactsOf(transaction, source, definitionId);
        },
        { isolationLevel: "read committed" },
      );
    },
  });
}
