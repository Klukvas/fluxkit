import type { PriceAdjusterContext, PriceAdjusterRequest } from "@fluxkit/api-kit";
import { Logger } from "@nestjs/common";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { couponLockKey } from "./code.js";
import { CouponsPriceAdjuster } from "./coupons.adjuster.js";
import { insertCoupon, type CouponRowsInput } from "./test/coupon-rows.js";
import { createMigratedDatabase, type ScratchDatabase } from "./test/database.js";
import { clientReadPort } from "./test/read-port.js";

const NOW = new Date("2031-06-15T12:00:00.000Z");
const HOUR = 3_600_000;

function request(
  code: string,
  overrides: Partial<PriceAdjusterRequest> = {},
): PriceAdjusterRequest {
  return {
    code,
    currency: "UAH",
    customerId: null,
    lines: [],
    shipping: { mode: "digital_only" },
    ...overrides,
  };
}

/*
 * The coupons adjuster against the real tables (discounts plan 6.1 steps 3 and 4): the parent row's SHARE lock at placement
 * only (an admin edit's FOR UPDATE waits for it, other placements do not; the use limit is serialized by the host's use
 * lock), the clock and the lifecycle check after it, the children only for a live definition, and the generic unavailable
 * answer for every lifecycle refusal. The money and the
 * host's limits are the API's specs (`apps/api/src/test/feature-coupons/`).
 */
describe("CouponsPriceAdjuster (real Postgres)", () => {
  let database: ScratchDatabase;
  const adjuster = new CouponsPriceAdjuster();
  let sequence = 0;

  const add = (
    input: Omit<CouponRowsInput, "code"> = {},
  ): Promise<{ id: string; code: string }> => {
    sequence += 1;
    const code = `ADJ${String(sequence).padStart(3, "0")}`;
    return insertCoupon(database.pool, { code, ...input }).then((id) => ({ id, code }));
  };

  /** Runs one evaluation inside a transaction of its own; `during` runs while that transaction is still open. */
  async function evaluate(
    purpose: PriceAdjusterContext["purpose"],
    req: PriceAdjusterRequest,
    during?: (client: pg.PoolClient) => Promise<void>,
  ) {
    const client = await database.pool.connect();
    const events: string[] = [];
    try {
      await client.query("begin");
      const { port, statements } = clientReadPort(client);
      const read: PriceAdjusterContext["read"] = {
        query: (strings, ...parameters) => {
          events.push("query");
          return port.query(strings, ...parameters);
        },
      };
      const context: PriceAdjusterContext = {
        purpose,
        read,
        now: () => {
          events.push("now");
          return NOW;
        },
      };
      const result = await adjuster.evaluate(req, context);
      if (during !== undefined) await during(client);
      return { result, statements, events };
    } finally {
      await client.query("rollback");
      client.release();
    }
  }

  /**
   * Whether another connection can take the coupon's row lock right now (NOWAIT: never waits): `update` is the admin
   * edit's lock, `share` another placement's.
   */
  async function lockFree(couponId: string, mode: "update" | "share" = "update"): Promise<boolean> {
    const other = await database.pool.connect();
    try {
      await other.query("begin");
      await other.query(
        mode === "update"
          ? "select id from coupon where id = $1 for update nowait"
          : "select id from coupon where id = $1 for share nowait",
        [couponId],
      );
      return true;
    } catch (error) {
      if ((error as { code?: string }).code === "55P03") return false;
      throw error;
    } finally {
      await other.query("rollback");
      other.release();
    }
  }

  /** Whether another connection gets the definition's fair key now (exclusive as an admin write, or shared). */
  async function keyFree(code: string, mode: "exclusive" | "shared"): Promise<boolean> {
    const other = await database.pool.connect();
    try {
      const fn =
        mode === "exclusive" ? "pg_try_advisory_xact_lock" : "pg_try_advisory_xact_lock_shared";
      await other.query("begin");
      const result = await other.query<{ got: boolean }>(
        `select ${fn}(hashtextextended($1, 0)) as got`,
        [couponLockKey(code)],
      );
      return result.rows[0]?.got === true;
    } finally {
      await other.query("rollback");
      other.release();
    }
  }

  beforeAll(async () => {
    database = await createMigratedDatabase();
  });
  afterAll(async () => {
    await database.drop();
  });

  describe("locks and order of reads", () => {
    it("placement: takes the fair key shared, locks the parent FOR SHARE, samples the clock, then reads the children; the locks last with the transaction", async () => {
      const { id, code } = await add({
        scope: "product",
        targets: ["00000000-0000-4000-8000-000000000001"],
        currencies: [{ currency: "UAH", minimumSubtotal: 0 }],
      });
      let editBlocked = false;
      let placementBlocked = true;
      let editKeyFree = true;
      let placementKeyFree = false;
      const { result, statements, events } = await evaluate(
        "placement",
        request(code),
        async () => {
          editBlocked = !(await lockFree(id, "update"));
          placementBlocked = !(await lockFree(id, "share"));
          editKeyFree = await keyFree(code, "exclusive");
          placementKeyFree = await keyFree(code, "shared");
        },
      );
      expect(result.kind).toBe("candidate");
      expect(statements).toHaveLength(4);
      expect(statements[0]).toMatch(
        /^select pg_advisory_xact_lock_shared\(hashtextextended\(\$1, 0\)\)$/,
      );
      expect(statements[1]).toMatch(/from coupon where code = \$1 for share$/);
      expect(statements[2]).toMatch(/from coupon_currency where coupon_id = \$1::uuid/);
      expect(statements[3]).toMatch(/from coupon_product where coupon_id = \$1::uuid/);
      expect(events).toEqual(["query", "query", "now", "query", "query"]);
      // An admin edit (key exclusive, row FOR UPDATE) waits for the placement; another placement of the same code does not.
      expect(editBlocked).toBe(true);
      expect(editKeyFree).toBe(false);
      expect(placementBlocked).toBe(false);
      expect(placementKeyFree).toBe(true);
      expect(await lockFree(id)).toBe(true);
      expect(await keyFree(code, "exclusive")).toBe(true);
    });

    it("preview: the same reads without any lock", async () => {
      const { id, code } = await add();
      let freeDuring = false;
      const { result, statements } = await evaluate("preview", request(code), async () => {
        freeDuring = await lockFree(id);
      });
      expect(result.kind).toBe("candidate");
      expect(statements.some((statement) => /for (update|share)/i.test(statement))).toBe(false);
      expect(freeDuring).toBe(true);
    });

    it("a code that can never be a coupon code is not looked up", async () => {
      for (const code of ["AB", "A".repeat(33)]) {
        const { result, statements } = await evaluate("placement", request(code));
        expect(result).toEqual({ kind: "unavailable" });
        expect(statements).toEqual([]);
      }
    });

    it("a placement of a deleted or inactive code still takes the lock before answering", async () => {
      const { id, code } = await add({ active: false });
      let heldDuring = false;
      const { result } = await evaluate("placement", request(code), async () => {
        heldDuring = !(await lockFree(id));
      });
      expect(result).toEqual({ kind: "unavailable" });
      expect(heldDuring).toBe(true);
    });

    it.each([
      ["inactive", { active: false }],
      ["deleted", { deleted: true }],
      ["expired", { endsAt: NOW }],
      ["not yet started", { startsAt: new Date(NOW.getTime() + 1) }],
    ] as const)(
      "%s: decided on the parent row alone, the same statements as an unknown code (no child reads)",
      async (_, input) => {
        const { code } = await add({
          scope: "product",
          targets: ["00000000-0000-4000-8000-000000000002"],
          currencies: [{ currency: "UAH", minimumSubtotal: 0 }],
          ...input,
        });
        for (const purpose of ["placement", "preview"] as const) {
          const known = await evaluate(purpose, request(code));
          const unknown = await evaluate(purpose, request("NOSUCHCODE1"));
          expect(known.result, purpose).toEqual({ kind: "unavailable" });
          // Placement: the fair key and the parent row; preview: the parent row.
          const expected = purpose === "placement" ? 2 : 1;
          expect(known.statements, purpose).toHaveLength(expected);
          expect(unknown.statements, purpose).toHaveLength(expected);
        }
      },
    );
  });

  describe("answers", () => {
    it("a usable definition: the candidate with its revision, currencies, targets and limits", async () => {
      const targets = [
        "00000000-0000-4000-8000-0000000000b2",
        "00000000-0000-4000-8000-0000000000a1",
      ];
      const { id, code } = await add({
        type: "fixed",
        scope: "variant",
        targets,
        allowSaleItems: true,
        revision: 7,
        totalLimit: 100,
        perCustomerLimit: 1,
        startsAt: new Date(NOW.getTime() - HOUR),
        endsAt: new Date(NOW.getTime() + HOUR),
        currencies: [
          { currency: "UAH", fixedAmount: 5000, minimumSubtotal: 20_000 },
          { currency: "EUR", fixedAmount: 120, minimumSubtotal: 500 },
        ],
      });
      const { result } = await evaluate("placement", request(code));
      expect(result).toEqual({
        kind: "candidate",
        candidate: {
          source: "coupons",
          definitionId: id,
          revision: 7,
          code,
          benefit: { type: "fixed", amounts: { EUR: 120, UAH: 5000 } },
          scope: { type: "variants", ids: [...targets].sort() },
          allowSaleItems: true,
          minimums: { EUR: 500, UAH: 20_000 },
        },
        limits: { totalUses: 100, usesPerCustomer: 1 },
      });
    });

    it("category scope and free shipping read their rows", async () => {
      const category = await add({
        scope: "category",
        targets: ["00000000-0000-4000-8000-0000000000c1"],
      });
      expect((await evaluate("preview", request(category.code))).result).toMatchObject({
        candidate: { scope: { type: "categories", ids: ["00000000-0000-4000-8000-0000000000c1"] } },
      });
      const shipping = await add({ type: "free_shipping" });
      expect((await evaluate("preview", request(shipping.code))).result).toMatchObject({
        candidate: { benefit: { type: "free_shipping" }, scope: { type: "order" } },
        limits: { totalUses: null, usesPerCustomer: null },
      });
    });

    it.each([
      ["unknown", null],
      ["deleted", { deleted: true }],
      ["inactive", { active: false }],
      ["expired", { endsAt: NOW }],
      ["not yet started", { startsAt: new Date(NOW.getTime() + 1) }],
      [
        "currency not offered (fixed)",
        { type: "fixed", currencies: [{ currency: "EUR", fixedAmount: 100 }] },
      ],
      ["currency not offered (minimum)", { currencies: [{ currency: "EUR", minimumSubtotal: 0 }] }],
      ["fixed without any currency row (written around the rules)", { type: "fixed" }],
      ["target scope without targets (written around the rules)", { scope: "product" }],
    ] as const)("%s: unavailable, at placement and in a preview", async (_, input) => {
      const code =
        input === null ? "NOSUCHCODE" : (await add(input as Omit<CouponRowsInput, "code">)).code;
      for (const purpose of ["placement", "preview"] as const) {
        expect((await evaluate(purpose, request(code))).result, purpose).toEqual({
          kind: "unavailable",
        });
      }
    });

    it("an active definition that breaks a rule is logged for the operator by id and rule, never by code", async () => {
      const errors = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      try {
        const broken = await add({ type: "fixed" });
        // A preview reads the parent and the children in separate statements, so it may pair a parent with children
        // of a concurrent edit: it never logs.
        expect((await evaluate("preview", request(broken.code))).result).toEqual({
          kind: "unavailable",
        });
        expect(errors).not.toHaveBeenCalled();
        expect((await evaluate("placement", request(broken.code))).result).toEqual({
          kind: "unavailable",
        });
        expect(errors).toHaveBeenCalledTimes(1);
        const message = String(errors.mock.calls[0]?.[0]);
        expect(message).toContain(broken.id);
        expect(message).toContain("fixed_currency_required");
        expect(message).not.toContain(broken.code);
        // An inactive or deleted one is simply unavailable: no log.
        const inactive = await add({ type: "fixed", active: false });
        await evaluate("placement", request(inactive.code));
        expect(errors).toHaveBeenCalledTimes(1);
      } finally {
        errors.mockRestore();
      }
    });

    it("dates are compared with the host clock: [startsAt, endsAt) is inclusive at the start", async () => {
      const starting = await add({ startsAt: NOW });
      expect((await evaluate("placement", request(starting.code))).result.kind).toBe("candidate");
      const ending = await add({ endsAt: new Date(NOW.getTime() + 1) });
      expect((await evaluate("placement", request(ending.code))).result.kind).toBe("candidate");
    });

    it("a microsecond bound never widens the window", async () => {
      const { code } = await add();
      await database.pool.query(
        "update coupon set ends_at = $2::timestamptz - interval '1 microsecond' where code = $1",
        [code, NOW.toISOString()],
      );
      // ends 1 µs before NOW: at NOW it is over.
      expect((await evaluate("preview", request(code))).result).toEqual({ kind: "unavailable" });
      await database.pool.query(
        "update coupon set ends_at = null, starts_at = $2::timestamptz + interval '1 microsecond' where code = $1",
        [code, NOW.toISOString()],
      );
      // starts 1 µs after NOW: not started yet.
      expect((await evaluate("preview", request(code))).result).toEqual({ kind: "unavailable" });
    });

    it("a window shorter than a millisecond is empty, without a false rule-break log", async () => {
      const errors = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      try {
        const { code } = await add();
        // [NOW + 0.2 ms, NOW + 0.7 ms): both bounds round up to NOW + 1 ms, and no integer millisecond lies inside.
        await database.pool.query(
          `update coupon set starts_at = $2::timestamptz + interval '200 microseconds',
                             ends_at = $2::timestamptz + interval '700 microseconds' where code = $1`,
          [code, NOW.toISOString()],
        );
        expect((await evaluate("placement", request(code))).result).toEqual({
          kind: "unavailable",
        });
        expect(errors).not.toHaveBeenCalled();
      } finally {
        errors.mockRestore();
      }
    });
  });
});
