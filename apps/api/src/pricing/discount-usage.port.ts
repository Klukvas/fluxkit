import { count, eq, sql, type SQL } from "drizzle-orm";
import type { DiscountLimitFacts, DiscountUsagePort, DiscountUsageQuery } from "@fluxkit/api-kit";
import { isValidCode } from "@fluxkit/core";
import type { DbExecutor } from "../common/transaction.js";
import { orderDiscount, salesOrder } from "../database/schema/index.js";
import type { ExpiringPort } from "./transaction-read.port.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  if (!isValidCode(source)) {
    throw new RangeError("A discount source must match ^[a-z][a-z0-9_]{0,63}$");
  }
  if (!UUID.test(definitionId)) {
    throw new RangeError("A discount definition id must be a UUID");
  }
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
  };
  return {
    port: Object.freeze(port),
    expire: () => {
      expired = true;
    },
  };
}
