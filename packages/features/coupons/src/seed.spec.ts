import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEMO_COUPON_CODE, runCouponsSeed, seedRefusals, type SeedEnvironment } from "./seed.js";
import { insertCoupon } from "./test/coupon-rows.js";
import {
  createScratchDatabase,
  migrateCore,
  migrateCoupons,
  type ScratchDatabase,
} from "./test/database.js";

/** An environment the seed accepts, against `url`. */
function allowed(url: string, extra: SeedEnvironment = {}): SeedEnvironment {
  return {
    DATABASE_URL: url,
    FEATURES_ENABLED: "example,coupons",
    NODE_ENV: "development",
    ...extra,
  };
}

/** A URL nothing listens on: a guard that let the seed connect would surface as a connection error, not a refusal. */
const NOWHERE = "postgres://seed:seed@127.0.0.1:9";

/*
 * The coupons demo seed command (discounts plan 13, "Demo seed decision"; PR 3 part C3): the guards refuse before any
 * connection or write; with the flag on and the migration applied it creates the INACTIVE whole-order 10 % `DEMO10`
 * through the admin create path once, and leaves any existing `DEMO10` exactly as it is (edited, activated or deleted).
 */
describe("coupons demo seed", () => {
  describe("guards (no database)", () => {
    it("accepts a demo database with the flag on", () => {
      for (const name of ["shop_test", "shop_dev", "shop_demo", "shop_local", "Shop_DEV"]) {
        expect(seedRefusals(allowed(`postgres://u@h/${name}`)), name).toEqual([]);
      }
      expect(
        seedRefusals(allowed("postgres://u@h/shop_dev", { FEATURES_ENABLED: " Coupons , blog " })),
      ).toEqual([]);
    });

    it("refuses while the coupons feature is not enabled", () => {
      for (const features of [undefined, "", "blog,example", "coupon", "coupons-x"]) {
        const env = allowed("postgres://u@h/shop_dev", { FEATURES_ENABLED: features });
        expect(seedRefusals(env), String(features)).toEqual([
          expect.stringMatching(/FEATURES_ENABLED does not include coupons/),
        ]);
      }
    });

    it("refuses NODE_ENV=production in any letter case, trimmed", () => {
      for (const nodeEnv of ["production", " Production ", "PRODUCTION"]) {
        expect(
          seedRefusals(allowed("postgres://u@h/shop_dev", { NODE_ENV: nodeEnv })),
          nodeEnv,
        ).toEqual([expect.stringMatching(/NODE_ENV is "production"/)]);
      }
    });

    it("refuses a database name outside _test, _dev, _demo and _local, and a missing DATABASE_URL", () => {
      for (const name of ["shop", "fluxkit", "shop_prod", "shop_test_backup", "test"]) {
        expect(seedRefusals(allowed(`postgres://u@h/${name}`)), name).toEqual([
          expect.stringMatching(/does not end in _test, _dev, _demo or _local/),
        ]);
      }
      expect(seedRefusals(allowed("", { DATABASE_URL: undefined }))).toEqual([
        expect.stringMatching(/DATABASE_URL is not set/),
      ]);
      expect(seedRefusals(allowed("not a url"))).toEqual([
        expect.stringMatching(/could not be read from DATABASE_URL/),
      ]);
    });

    it("names every reason at once", () => {
      expect(
        seedRefusals({
          DATABASE_URL: "postgres://u@h/shop",
          FEATURES_ENABLED: "blog",
          NODE_ENV: "production",
        }),
      ).toHaveLength(3);
    });

    it("refuses before connecting: each guard wins over an unreachable database", async () => {
      for (const env of [
        allowed(`${NOWHERE}/shop_dev`, { FEATURES_ENABLED: "blog" }),
        allowed(`${NOWHERE}/shop_dev`, { NODE_ENV: "production" }),
        allowed(`${NOWHERE}/shop`),
      ]) {
        await expect(runCouponsSeed(env)).rejects.toThrow(/^Refusing to seed the coupons demo/);
      }
    });
  });

  describe("against a database (real Postgres)", () => {
    let database: ScratchDatabase;

    const coupons = async () =>
      (
        await database.pool.query<Record<string, unknown>>(
          "select * from coupon order by created_at, id",
        )
      ).rows;
    const children = async () =>
      (
        await database.pool.query<{ count: number }>(
          `select (select count(*) from coupon_currency)::int + (select count(*) from coupon_category)::int
                + (select count(*) from coupon_product)::int + (select count(*) from coupon_variant)::int as count`,
        )
      ).rows[0]?.count;

    beforeAll(async () => {
      database = await createScratchDatabase();
      await migrateCore(database.pool);
    });
    afterAll(async () => {
      await database.drop();
    });

    it("refuses while the coupon migration is not applied, and creates nothing", async () => {
      await expect(runCouponsSeed(allowed(database.url))).rejects.toThrow(
        /coupons migrations are not applied: 0000_coupons/,
      );
      const table = await database.pool.query<{ present: boolean }>(
        "select to_regclass('public.coupon') is not null as present",
      );
      expect(table.rows[0]?.present).toBe(false);
    });

    describe("with the coupon migration", () => {
      beforeAll(async () => {
        await migrateCoupons(database.pool);
      });
      beforeEach(async () => {
        await database.pool.query("delete from coupon");
      });

      it("creates the inactive whole-order 10 % DEMO10 once; a second run changes nothing", async () => {
        expect(await runCouponsSeed(allowed(database.url))).toEqual({
          code: DEMO_COUPON_CODE,
          status: "created",
        });
        const [created, ...others] = await coupons();
        expect(others).toEqual([]);
        expect(created).toMatchObject({
          code: "DEMO10",
          type: "percentage",
          basis_points: 1000,
          scope: "order",
          allow_sale_items: false,
          active: false,
          starts_at: null,
          ends_at: null,
          total_limit: null,
          per_customer_limit: null,
          revision: 1,
          deleted_at: null,
        });
        expect(await children()).toBe(0);

        expect(await runCouponsSeed(allowed(database.url))).toEqual({
          code: DEMO_COUPON_CODE,
          status: "existing",
        });
        expect(await coupons()).toEqual([created]);
      });

      it.each([
        ["edited and activated", { active: true, basisPoints: 2500, revision: 4 }],
        ["deleted (its code stays reserved)", { deleted: true, revision: 2 }],
        [
          "a fixed code with a minimum",
          {
            type: "fixed",
            basisPoints: null,
            currencies: [{ currency: "UAH", fixedAmount: 500, minimumSubtotal: 1000 }],
          },
        ],
      ] as const)("an existing DEMO10 %s is left exactly as it is", async (_, input) => {
        await insertCoupon(database.pool, { code: DEMO_COUPON_CODE, ...input });
        const before = await coupons();
        const childrenBefore = await children();
        expect(await runCouponsSeed(allowed(database.url))).toEqual({
          code: DEMO_COUPON_CODE,
          status: "existing",
        });
        expect(await coupons()).toEqual(before);
        expect(await children()).toBe(childrenBefore);
      });

      it("each guard refuses on a migrated database too, and writes nothing", async () => {
        for (const env of [
          allowed(database.url, { FEATURES_ENABLED: "" }),
          allowed(database.url, { NODE_ENV: "production" }),
        ]) {
          await expect(runCouponsSeed(env)).rejects.toThrow(/^Refusing to seed the coupons demo/);
        }
        expect(await coupons()).toEqual([]);
      });
    });
  });
});
