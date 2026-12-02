import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "../database/schema/index.js";
import { CartCatalog } from "../test/cart-fixtures.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { ensureMigrated } from "../test/migrate.js";
import { createDiscountTargetsPort } from "./discount-targets.port.js";

/*
 * The `DISCOUNT_TARGETS` port (discounts plan 3 "Targets"): existing catalog ids only, in lower case and id order, read
 * without a lock. The locking check of an admin write is `lockTargets` of `DISCOUNT_ADMIN_WRITES`
 * (`discount-admin-writes.spec.ts`).
 */
describe("discount targets port (real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const db = drizzle(pool, { schema });
  const port = createDiscountTargetsPort(db);
  const catalog = new CartCatalog(pool);

  /** Whether another connection can lock the row FOR UPDATE now (NOWAIT), or take the tree lock exclusively. */
  async function free(statement: string, parameters: unknown[] = []): Promise<boolean> {
    const other = await pool.connect();
    try {
      await other.query("begin");
      await other.query("set local lock_timeout = '50ms'");
      await other.query(statement, parameters);
      return true;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "55P03") return false;
      throw error;
    } finally {
      await other.query("rollback");
      other.release();
    }
  }

  beforeAll(async () => {
    await ensureMigrated();
    await catalog.init();
  });
  afterAll(async () => {
    await catalog.cleanup();
    await pool.end();
  });

  it("answers the existing ids of each kind, lower case, sorted and deduplicated; unknown ids are left out", async () => {
    const { productId, variantId } = await catalog.simple({ price: 1000 });
    const missing = randomUUID();
    expect(
      await port.findExisting("variant", [variantId.toUpperCase(), missing, variantId]),
    ).toEqual([variantId]);
    // A product id is not a variant: kinds never mix.
    expect(await port.findExisting("variant", [productId])).toEqual([]);
    expect(await port.findExisting("product", [])).toEqual([]);
  });

  it("findExisting reads committed rows on the pool without a lock", async () => {
    const { productId, variantId } = await catalog.simple({ price: 1000 });
    expect(await port.findExisting("product", [productId, randomUUID()])).toEqual([productId]);
    expect(await port.findExisting("variant", [variantId])).toEqual([variantId]);
    expect(await free("select id from product where id = $1 for update nowait", [productId])).toBe(
      true,
    );
  });

  it("refuses malformed ids, an unknown kind and too many ids before any statement", async () => {
    const id = randomUUID();
    await expect(port.findExisting("product", ["not-a-uuid"])).rejects.toThrow(RangeError);
    await expect(port.findExisting("brand" as "product", [id])).rejects.toThrow(RangeError);
    const tooMany = Array.from({ length: 10_001 }, () => randomUUID());
    await expect(port.findExisting("variant", tooMany)).rejects.toThrow(RangeError);
  });
});
