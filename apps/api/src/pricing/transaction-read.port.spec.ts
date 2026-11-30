import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PriceAdjusterContext, TransactionReadPort } from "@fluxkit/api-kit";
import { FakeClock } from "../test/fake-clock.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import {
  FixturePromoAdjuster,
  fixturePromo,
  fixturePromoLockKey,
} from "../test/fixtures/features/promo/index.js";
import { ensureMigrated } from "../test/migrate.js";
import { insertOrderRow } from "../test/order-discount-rows.js";
import { inRolledBackConnection } from "../test/rolled-back-db.js";
import { withAdjusterContext } from "./adjuster-context.js";
import { TransactionReadRefused, createTransactionReadPort } from "./transaction-read.port.js";

/** A parameter of a type the contract forbids, passed through a real tagged template. */
function forbidden(value: unknown): never {
  return value as never;
}

describe("transaction read port and adjuster context (real Postgres; discounts plan 4.1)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });

  beforeAll(async () => {
    await ensureMigrated();
  });
  afterAll(async () => {
    await pool.end();
  });

  it("reads in the caller's transaction, sees its uncommitted writes and binds every value as a parameter", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const orderId = await insertOrderRow(client, { locale: "en" });
      const { port } = createTransactionReadPort(db);
      const rows =
        await port.query`select id, locale, total_amount from sales_order where id = ${orderId} and locale = ${"en"}`;
      expect(rows).toEqual([{ id: orderId, locale: "en", total_amount: "1000" }]);
      expect(Object.isFrozen(rows)).toBe(true);
      expect(Object.isFrozen(rows[0])).toBe(true);
      // An array is ONE parameter (not a list), so `= any($1::uuid[])` works.
      const many =
        await port.query`select id from sales_order where id = any(${[orderId, randomUUID()]}::uuid[])`;
      expect(many).toEqual([{ id: orderId }]);
      const typed =
        await port.query`select ${7}::int as n, ${true}::boolean as b, ${null}::text as t`;
      expect(typed).toEqual([{ n: 7, b: true, t: null }]);
      // A value that looks like SQL stays a value.
      const injected =
        await port.query`select count(*)::int as n from sales_order where locale = ${"en' or '1'='1"}`;
      expect(injected).toEqual([{ n: 0 }]);
    });
  });

  it("refuses anything but one SELECT, before the database sees it", async () => {
    await inRolledBackConnection(pool, async (_client, db) => {
      const { port } = createTransactionReadPort(db);
      const refused: [string, () => Promise<unknown>][] = [
        ["delete", () => port.query`delete from sales_order`],
        ["update", () => port.query`update sales_order set locale = 'en'`],
        [
          "writable CTE",
          () => port.query`with gone as (delete from cart returning id) select * from gone`,
        ],
        ["two statements", () => port.query`select 1; delete from cart`],
        [
          "leading comment",
          () => port.query`-- comment
select 1`,
        ],
        ["block comment", () => port.query`select 1 /* hidden */`],
        ["begin", () => port.query`begin`],
        ["commit", () => port.query`commit`],
        ["object parameter", () => port.query`select ${forbidden({ toString: () => "1" })}`],
        ["NaN parameter", () => port.query`select ${Number.NaN}`],
        ["number array parameter", () => port.query`select ${forbidden([1, 2])}`],
      ];
      for (const [label, run] of refused) {
        await expect(run(), label).rejects.toBeInstanceOf(TransactionReadRefused);
      }
      // FOR UPDATE / FOR SHARE are reads too.
      await expect(port.query`select 1 as one for share`).resolves.toEqual([{ one: 1 }]);
    });
  });

  it("refuses a statement that is not a real tagged-template literal", async () => {
    await inRolledBackConnection(pool, async (_client, db) => {
      const { port } = createTransactionReadPort(db);
      // Built at run time: a plain array, and a frozen array without `raw`, stand in for concatenated SQL text.
      const plain = ["select 1 as one"];
      const frozenWithoutRaw = Object.freeze(["select 1 as one"]);
      const unfrozenWithRaw = Object.assign(["select 1 as one"], { raw: ["select 1 as one"] });
      for (const strings of [plain, frozenWithoutRaw, unfrozenWithRaw]) {
        await expect(port.query(strings as unknown as TemplateStringsArray)).rejects.toThrow(
          /tagged template/,
        );
      }
      // The same text as a literal template passes.
      await expect(port.query`select 1 as one`).resolves.toEqual([{ one: 1 }]);
    });
  });

  it("refuses SELECT ... INTO, which creates a table", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const { port } = createTransactionReadPort(db);
      await expect(port.query`select 1 as one into discount_probe`).rejects.toThrow(/INTO/);
      await expect(
        port.query`SELECT id INTO TEMP discount_probe FROM sales_order`,
      ).rejects.toBeInstanceOf(TransactionReadRefused);
      const created = await client.query<{ name: string | null }>(
        "select to_regclass('discount_probe')::text as name",
      );
      expect(created.rows).toEqual([{ name: null }]);
    });
  });

  it("refuses session advisory locks, which outlive the transaction on a pooled connection", async () => {
    await inRolledBackConnection(pool, async (_client, db) => {
      const { port } = createTransactionReadPort(db);
      const refused: [string, () => Promise<unknown>][] = [
        ["lock", () => port.query`select pg_advisory_lock(${1})`],
        ["try lock", () => port.query`select pg_try_advisory_lock(${1})`],
        ["shared lock", () => port.query`select pg_advisory_lock_shared(${1})`],
        ["try shared lock", () => port.query`select PG_TRY_ADVISORY_LOCK_SHARED(${1})`],
        ["unlock", () => port.query`select pg_advisory_unlock(${1})`],
        ["unlock all", () => port.query`select pg_advisory_unlock_all()`],
      ];
      for (const [label, run] of refused) {
        await expect(run(), label).rejects.toThrow(/session advisory lock/);
      }
      // Transaction-level advisory locks end with the host's transaction, so they stay allowed.
      await expect(port.query`select pg_try_advisory_xact_lock(${1}) as ok`).resolves.toEqual([
        { ok: true },
      ]);
      await expect(
        port.query`select pg_try_advisory_xact_lock_shared(${2}) as ok`,
      ).resolves.toEqual([{ ok: true }]);
    });
  });

  it("expires with its evaluation, also when the evaluation threw", async () => {
    await inRolledBackConnection(pool, async (_client, db) => {
      const clock = new FakeClock(new Date("2031-05-01T10:00:00Z"));
      let kept: TransactionReadPort | undefined;
      await withAdjusterContext(db, { purpose: "preview", clock }, async ({ context }) => {
        kept = context.read;
        expect(await context.read.query`select 1 as one`).toEqual([{ one: 1 }]);
      });
      if (kept === undefined) throw new Error("Test setup bug: the context was not handed over");
      await expect(kept.query`select 1 as one`).rejects.toThrow(/expired/);

      let keptUsage: PriceAdjusterContext | undefined;
      await expect(
        withAdjusterContext(db, { purpose: "placement", clock }, async ({ context }) => {
          keptUsage = context;
          throw new Error("the adjuster failed");
        }),
      ).rejects.toThrow("the adjuster failed");
      if (keptUsage === undefined)
        throw new Error("Test setup bug: the context was not handed over");
      await expect(keptUsage.read.query`select 1`).rejects.toThrow(/expired/);
      // Use counts are the host's own (review M1): the context carries no usage port.
      expect(Object.keys(keptUsage).sort()).toEqual(["now", "purpose", "read"]);
    });
  });

  it("fixes the first clock reading for the evaluation and reports it back", async () => {
    await inRolledBackConnection(pool, async (_client, db) => {
      const clock = new FakeClock(new Date("2031-05-01T10:00:00Z"));
      const result = await withAdjusterContext(
        db,
        { purpose: "placement", clock },
        async ({ context, sampledAt }) => {
          expect(sampledAt()).toBeUndefined();
          const first = context.now();
          clock.advanceMinutes(1);
          expect(context.now()).toEqual(first);
          return sampledAt();
        },
      );
      expect(result).toEqual(new Date("2031-05-01T10:00:00Z"));
    });
  });

  it("keeps a lock the adjuster took until the host's transaction ends, not until the port expires", async () => {
    fixturePromo.reset();
    const clock = new FakeClock(new Date("2031-05-01T10:00:00Z"));
    const key = fixturePromoLockKey("SPRING10");
    const other = await pool.connect();
    try {
      await inRolledBackConnection(pool, async (_client, db) => {
        const result = await withAdjusterContext(
          db,
          { purpose: "placement", clock },
          ({ context }) =>
            new FixturePromoAdjuster().evaluate(
              {
                code: "SPRING10",
                currency: "UAH",
                customerId: null,
                lines: [],
                shipping: { mode: "digital_only" },
              },
              context,
            ),
        );
        expect(result).toEqual({ kind: "unavailable" });
        // The port has expired; the lock lives on in the transaction.
        const taken = await other.query<{ ok: boolean }>(
          "select pg_try_advisory_xact_lock(hashtext($1)) as ok",
          [key],
        );
        expect(taken.rows).toEqual([{ ok: false }]);
      });
      // The host's transaction rolled back: the lock is free.
      await other.query("begin");
      const free = await other.query<{ ok: boolean }>(
        "select pg_try_advisory_xact_lock(hashtext($1)) as ok",
        [key],
      );
      expect(free.rows).toEqual([{ ok: true }]);
      await other.query("rollback");
      expect(fixturePromo.calls()).toEqual([
        { purpose: "placement", code: "SPRING10", customerId: null, now: clock.now() },
      ]);
    } finally {
      other.release();
      fixturePromo.reset();
    }
  });
});
