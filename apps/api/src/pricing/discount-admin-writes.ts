import {
  DISCOUNT_TARGETS_LOCK_MAX,
  type DiscountAdminWriteScope,
  type DiscountAdminWritesPort,
  type DiscountLimitFacts,
  type DiscountTargetKind,
} from "@fluxkit/api-kit";
import { withTransaction, type Transaction } from "../common/transaction.js";
import type { Database } from "../database/database.module.js";
import { lockCategoryTreeShared } from "./discount-catalog.js";
import { checkedTargetIds, existingTargets } from "./discount-targets.port.js";
import { checkDefinition, limitFactsOf, serializeDiscountUses } from "./discount-usage.port.js";
import { expiringHandle } from "./expiring-handle.js";

const expired = () => new Error("This discount admin write scope expired with its transaction");

/**
 * The scope of one `run`, usable until that run's work settles. `database` is the transaction behind an expiring proxy
 * (same handle type): a feature that kept it cannot run a statement on the connection once it is back in the pool.
 */
function scopeOf(transaction: Transaction, isOpen: () => boolean): DiscountAdminWriteScope {
  const assertOpen = () => {
    if (!isOpen()) {
      throw expired();
    }
  };
  return Object.freeze({
    database: expiringHandle(transaction, isOpen, expired),
    async lockTargets(
      kind: DiscountTargetKind,
      ids: readonly string[],
    ): Promise<readonly string[]> {
      const checked = checkedTargetIds(kind, ids, DISCOUNT_TARGETS_LOCK_MAX);
      assertOpen();
      if (kind === "category") {
        await lockCategoryTreeShared(transaction);
      }
      return existingTargets(transaction, kind, checked, true);
    },
    async limitFacts(source: string, definitionId: string): Promise<DiscountLimitFacts> {
      checkDefinition(source, definitionId);
      assertOpen();
      await serializeDiscountUses(transaction, source, definitionId);
      return limitFactsOf(transaction, source, definitionId);
    },
  });
}

/**
 * The `DISCOUNT_ADMIN_WRITES` port of the API kit (discounts plan 4.1 and 6.2, PR 3 decision (e)): the host opens ONE
 * READ COMMITTED transaction per admin write of a discount feature and hands the feature a scope bound to it: the catalog
 * target locks of the placement's lock order (category tree shared, product and variant rows `FOR SHARE`), the use facts
 * after the host's use lock, and the transaction itself for the feature's own tables. One connection for all of it: no
 * second pool connection can be starved by the first (C2 review m1). The scope expires when the work settles.
 */
export function createDiscountAdminWrites(db: Database): DiscountAdminWritesPort {
  return Object.freeze({
    run<T>(work: (scope: DiscountAdminWriteScope) => Promise<T>): Promise<T> {
      return withTransaction(
        db,
        async (transaction) => {
          let open = true;
          try {
            return await work(scopeOf(transaction, () => open));
          } finally {
            open = false;
          }
        },
        { isolationLevel: "read committed" },
      );
    },
  });
}
