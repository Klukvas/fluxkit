import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CATEGORY_TREE_LOCK_KEY } from "../catalog/admin/categories/categories.repository.js";
import * as schema from "../database/schema/index.js";
import { CartCatalog } from "../test/cart-fixtures.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { ensureMigrated } from "../test/migrate.js";
import { insertVariantRows } from "../test/order-discount-rows.js";
import { inRolledBackConnection } from "../test/rolled-back-db.js";
import { createDiscountTargetsPort } from "./discount-targets.port.js";

/*
 * The `DISCOUNT_TARGETS` port (discounts plan 3 "Targets", 6.1 step 3): existing catalog ids only, in lower case and id
 * order; `lockExisting` needs the caller's transaction and holds the placement's locks (category tree shared, product and
 * variant rows FOR SHARE) until it ends.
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
    await inRolledBackConnection(pool, async (client, tx) => {
      const { productId, variantIds } = await insertVariantRows(client, 2);
      const category = await client.query<{ id: string }>(
        `insert into category (slug, name) values ($1, '{"uk":"К"}') returning id`,
        [`targets-${randomUUID().slice(0, 8)}`],
      );
      const categoryId = category.rows[0]?.id ?? "";
      const missing = randomUUID();
      const [first = "", second = ""] = variantIds;
      expect(
        await port.lockExisting(tx, "variant", [second.toUpperCase(), missing, first, second]),
      ).toEqual([first, second]);
      expect(await port.lockExisting(tx, "product", [missing, productId])).toEqual([productId]);
      expect(await port.lockExisting(tx, "category", [categoryId, missing])).toEqual([categoryId]);
      // A product id is not a variant: kinds never mix.
      expect(await port.lockExisting(tx, "variant", [productId])).toEqual([]);
      expect(await port.lockExisting(tx, "product", [])).toEqual([]);
    });
  });

  it("findExisting reads committed rows on the pool without a lock", async () => {
    const { productId, variantId } = await catalog.simple({ price: 1000 });
    expect(await port.findExisting("product", [productId, randomUUID()])).toEqual([productId]);
    expect(await port.findExisting("variant", [variantId])).toEqual([variantId]);
    expect(await free("select id from product where id = $1 for update nowait", [productId])).toBe(
      true,
    );
  });

  it("lockExisting holds the placement's locks until the caller's transaction ends", async () => {
    const { productId, variantId } = await catalog.simple({ price: 1000 });
    const client = await pool.connect();
    try {
      await drizzle(client, { schema }).transaction(async (tx) => {
        await port.lockExisting(tx, "product", [productId]);
        await port.lockExisting(tx, "variant", [variantId]);
        await port.lockExisting(tx, "category", []);
        expect(
          await free("select id from product where id = $1 for update nowait", [productId]),
        ).toBe(false);
        expect(
          await free("select id from variant where id = $1 for update nowait", [variantId]),
        ).toBe(false);
        // A category write takes the tree lock exclusively: it waits for the shared one.
        expect(await free(`select pg_advisory_xact_lock(${String(CATEGORY_TREE_LOCK_KEY)})`)).toBe(
          false,
        );
        // Shared means shared: another reader (a placement) is not blocked.
        expect(
          await free("select id from product where id = $1 for share nowait", [productId]),
        ).toBe(true);
      });
    } finally {
      client.release();
    }
    expect(await free("select id from product where id = $1 for update nowait", [productId])).toBe(
      true,
    );
  });

  it("refuses the pool, malformed ids, an unknown kind and too many ids before any statement", async () => {
    const id = randomUUID();
    await expect(port.lockExisting(db, "product", [id])).rejects.toThrow(TypeError);
    await expect(port.lockExisting({}, "product", [id])).rejects.toThrow(TypeError);
    await expect(port.findExisting("product", ["not-a-uuid"])).rejects.toThrow(RangeError);
    await expect(port.findExisting("brand" as "product", [id])).rejects.toThrow(RangeError);
    const many = Array.from({ length: 101 }, () => randomUUID());
    await inRolledBackConnection(pool, async (_client, tx) => {
      await expect(port.lockExisting(tx, "variant", many)).rejects.toThrow(RangeError);
    });
    const tooMany = Array.from({ length: 10_001 }, () => randomUUID());
    await expect(port.findExisting("variant", tooMany)).rejects.toThrow(RangeError);
  });
});
