import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DiscountAdminWriteScope } from "@fluxkit/api-kit";
import { CATEGORY_TREE_LOCK_KEY } from "../catalog/admin/categories/categories.repository.js";
import * as schema from "../database/schema/index.js";
import { CartCatalog } from "../test/cart-fixtures.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { ensureMigrated } from "../test/migrate.js";
import { createDiscountAdminWrites } from "./discount-admin-writes.js";
import { discountUseLockKey } from "./discount-usage.port.js";

const SOURCE = "fixture";

/**
 * The `DISCOUNT_ADMIN_WRITES` port (discounts plan 4.1 and 6.2, C2 review M2): the HOST owns the admin write transaction.
 * `run` opens one READ COMMITTED transaction and hands the feature a scope bound to it: the catalog target locks of the
 * placement's order, the use facts under the host's use lock, and the transaction itself as a `FEATURE_DATABASE`-style
 * handle for the feature's own tables. Everything runs on ONE connection (no second pool connection, review m1).
 */
describe("discount admin write scope (real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const db = drizzle(pool, { schema });
  const writes = createDiscountAdminWrites(db);
  const catalog = new CartCatalog(pool);

  /** Whether another connection can take `statement`'s lock now (it waits at most 50 ms). */
  async function free(statement: string, parameters: unknown[] = []): Promise<boolean> {
    const other = await pool.connect();
    try {
      await other.query("begin");
      await other.query("set local lock_timeout = '50ms'");
      await other.query(statement, parameters);
      return true;
    } catch (error) {
      if ((error as { code?: string }).code === "55P03") return false;
      throw error;
    } finally {
      await other.query("rollback");
      other.release();
    }
  }

  const handle = (scope: DiscountAdminWriteScope) => scope.database as NodePgDatabase;

  beforeAll(async () => {
    await ensureMigrated();
    await catalog.init();
  });
  afterAll(async () => {
    await catalog.cleanup();
    await pool.end();
  });

  it("runs the work in one READ COMMITTED transaction and answers its result", async () => {
    const answer = await writes.run(async (scope) => {
      const level = await handle(scope).execute<{ level: string }>(
        sql`select current_setting('transaction_isolation') as level`,
      );
      return level.rows[0]?.level;
    });
    expect(answer).toBe("read committed");
  });

  it("lockTargets answers the existing ids of each kind and holds the placement's locks until the transaction ends", async () => {
    const { productId, variantId } = await catalog.simple({ price: 1000 });
    const missing = randomUUID();
    await writes.run(async (scope) => {
      expect(await scope.lockTargets("product", [missing, productId.toUpperCase()])).toEqual([
        productId,
      ]);
      expect(await scope.lockTargets("variant", [variantId, variantId])).toEqual([variantId]);
      expect(await scope.lockTargets("category", [])).toEqual([]);
      expect(await scope.lockTargets("variant", [productId])).toEqual([]);
      expect(await free("select id from product where id = $1 for update", [productId])).toBe(
        false,
      );
      expect(await free("select id from variant where id = $1 for update", [variantId])).toBe(
        false,
      );
      expect(await free(`select pg_advisory_xact_lock(${String(CATEGORY_TREE_LOCK_KEY)})`)).toBe(
        false,
      );
      // Shared means shared: a placement still reads them.
      expect(await free("select id from product where id = $1 for share", [productId])).toBe(true);
    });
    expect(await free("select id from product where id = $1 for update", [productId])).toBe(true);
  });

  it("limitFacts counts under the host's use lock on the SAME connection: one pool connection is enough", async () => {
    const tiny = new pg.Pool({ connectionString: requireTestDatabaseUrl(), max: 1 });
    try {
      const single = createDiscountAdminWrites(drizzle(tiny, { schema }));
      const definitionId = randomUUID();
      const { productId } = await catalog.simple({ price: 1000 });
      await single.run(async (scope) => {
        expect(await scope.lockTargets("product", [productId])).toEqual([productId]);
        expect(await scope.limitFacts(SOURCE, definitionId)).toEqual({
          totalUses: 0,
          maxUsesByOneCustomer: 0,
        });
        // The use lock is this transaction's now: a placement's count waits for the edit to commit.
        expect(
          await free("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
            discountUseLockKey(SOURCE, definitionId),
          ]),
        ).toBe(false);
      });
      expect(
        await free("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
          discountUseLockKey(SOURCE, definitionId),
        ]),
      ).toBe(true);
    } finally {
      await tiny.end();
    }
  });

  it("rolls everything back when the work throws, and rethrows the error unchanged", async () => {
    const slug = `admin-writes-${randomUUID().slice(0, 8)}`;
    const failure = new Error("the feature refused the write");
    await expect(
      writes.run(async (scope) => {
        await handle(scope).execute(
          sql`insert into category (slug, name) values (${slug}, '{"uk":"К"}')`,
        );
        throw failure;
      }),
    ).rejects.toBe(failure);
    const left = await pool.query("select 1 from category where slug = $1", [slug]);
    expect(left.rowCount).toBe(0);
  });

  it("the scope expires with its transaction: a later call rejects", async () => {
    let kept: DiscountAdminWriteScope | undefined;
    await writes.run((scope) => {
      kept = scope;
      return Promise.resolve();
    });
    if (kept === undefined) throw new Error("Test setup bug: no scope");
    await expect(kept.lockTargets("product", [randomUUID()])).rejects.toThrow(/expired/);
    await expect(kept.limitFacts(SOURCE, randomUUID())).rejects.toThrow(/expired/);
  });

  it("the database handle expires with its transaction: a retained one throws after run resolves or rejects", async () => {
    let resolved: NodePgDatabase | undefined;
    let built: PromiseLike<unknown> | undefined;
    await writes.run(async (scope) => {
      resolved = handle(scope);
      // Usable while the work runs, and a query built here...
      expect((await resolved.execute(sql`select 1 as one`)).rows).toEqual([{ one: 1 }]);
      built = resolved.select({ one: sql<number>`1` }).from(schema.category);
    });
    if (resolved === undefined || built === undefined) throw new Error("Test setup bug: no handle");
    const after = resolved;
    expect(() => after.execute(sql`select 1`)).toThrow(/expired/);
    expect(() => after.select().from(schema.category)).toThrow(/expired/);
    // ...cannot run on the released connection after the transaction ended.
    await expect(Promise.resolve(built)).rejects.toThrow(/expired/);

    let rejected: NodePgDatabase | undefined;
    const failure = new Error("the feature refused the write");
    await expect(
      writes.run((scope) => {
        rejected = handle(scope);
        return Promise.reject(failure);
      }),
    ).rejects.toBe(failure);
    if (rejected === undefined) throw new Error("Test setup bug: no handle");
    const afterFailure = rejected;
    expect(() => afterFailure.execute(sql`select 1`)).toThrow(/expired/);
    expect(() => afterFailure.transaction(() => Promise.resolve())).toThrow(/expired/);
  });

  it("refuses malformed ids, an unknown kind and too many ids before any statement", async () => {
    await writes.run(async (scope) => {
      await expect(scope.lockTargets("product", ["not-a-uuid"])).rejects.toThrow(RangeError);
      await expect(scope.lockTargets("brand" as "product", [randomUUID()])).rejects.toThrow(
        RangeError,
      );
      const many = Array.from({ length: 101 }, () => randomUUID());
      await expect(scope.lockTargets("variant", many)).rejects.toThrow(RangeError);
      await expect(scope.limitFacts("Bad-Source", randomUUID())).rejects.toThrow(
        /source must match/,
      );
      await expect(scope.limitFacts(SOURCE, "not-a-uuid")).rejects.toThrow(/UUID/);
    });
  });
});
