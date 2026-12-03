import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { startApp, type RunningApp } from "../app.js";
import { attachOrderForTest } from "../attach-order-for-test.js";
import { CartCatalog } from "../cart-fixtures.js";
import type { CartResult } from "../cart-helpers.js";
import { createTestCustomer, deleteTestCustomers } from "../customer-fixtures.js";
import { cleanupOrders, money } from "../discount-checkout.js";
import { requireTestDatabaseUrl } from "../env.js";
import { FakeClock } from "../fake-clock.js";
import { http, type HttpResult } from "../http.js";
import { ensureMigrated } from "../migrate.js";
import { insertDiscountedOrder } from "../order-discount-rows.js";
import { checkoutAs, checkoutBody, orderRow } from "../order-http.js";
import { Shopper } from "../shopper.js";
import { COUPONS_MIGRATIONS, couponCode } from "./coupons-world.js";

const START = new Date("2045-10-01T08:00:00.000Z");
const BASE = "/admin/coupons";
const ROUTE = "/store/cart/coupon";
const GENEROUS = { maxAttempts: 10_000, windowMinutes: 10 };
/** The longest an edit may wait behind a stream of placements (C2 review M1). */
const EDIT_BOUND_MS = 2_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Coupon {
  id: string;
  code: string;
  revision: number;
}

/**
 * Discounts plan 6.1, 6.2 and 9 with real placements: an admin edit (coupon key exclusive, then the row `FOR UPDATE`) and a
 * placement (coupon key shared, then the row `FOR SHARE`) wait for each other, so the placement is priced with the edit's
 * committed revision; the fair key lets an edit through a stream of placements (C2 review M1); a use committed while an
 * edit waits is counted by it (m2); the use list without personal data; the report's exact strings, period bounds and
 * current-state classification.
 */
describe("coupon admin edits against placements, uses and the report (real Postgres)", () => {
  const clock = new FakeClock(START);
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const catalog = new CartCatalog(pool);
  const orderIds: string[] = [];
  const customerIds: string[] = [];
  const held: (() => Promise<void>)[] = [];
  let running: RunningApp;

  const admin = <T = Coupon>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<HttpResult<T>> =>
    http<T>(running.baseUrl, method, path, body === undefined ? {} : { body });

  /** An ACTIVE 10 % whole-order coupon made through the admin routes. */
  async function activeCoupon(extra: Record<string, unknown> = {}): Promise<Coupon> {
    const created = await admin("POST", BASE, {
      code: couponCode("H"),
      type: "percentage",
      basisPoints: 1000,
      scope: "order",
      ...extra,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const activated = await admin("PATCH", `${BASE}/${created.body.id}`, {
      revision: created.body.revision,
      active: true,
    });
    expect(activated.status).toBe(200);
    return activated.body;
  }

  async function shopperWith(code: string, who = new Shopper(running.baseUrl)): Promise<Shopper> {
    const { variantId } = await catalog.simple({ price: 1000, digital: true });
    expect(
      (await who.post<CartResult>("/store/cart/items", { variantId, quantity: 1 })).status,
    ).toBe(200);
    expect((await who.request<CartResult>("PUT", ROUTE, { body: { code } })).status).toBe(200);
    return who;
  }

  const digitalBody = (total: number, code: string, discount: number) =>
    checkoutBody(total, {
      shippingAddress: undefined,
      discountCode: code,
      expectedDiscountTotal: money(discount),
    });

  async function place(who: Shopper, body: Record<string, unknown>) {
    const result = await checkoutAs(who, body, randomUUID());
    if (result.status === 201 && result.body.order !== undefined) {
      orderIds.push((await orderRow(pool, result.body.order.number)).id);
    }
    return result;
  }

  /** A transaction of the test that holds `statement` (a lock) until released. */
  async function hold(statement: string, parameters: unknown[]): Promise<() => Promise<void>> {
    const client = await pool.connect();
    await client.query("begin");
    await client.query(statement, parameters);
    let open = true;
    const release = async () => {
      if (!open) return;
      open = false;
      await client.query("commit");
      client.release();
    };
    held.push(release);
    return release;
  }

  /** Resolves once a backend waits for a lock in a statement matching `pattern` (ILIKE). */
  async function waitForWaiter(pattern: string): Promise<void> {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const waiting = await pool.query<{ count: string }>(
        `select count(*) as count from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock' and query ilike $1`,
        [pattern],
      );
      if (Number(waiting.rows[0]?.count) >= 1) return;
      if (Date.now() > deadline) throw new Error(`nothing waited in ${pattern}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  async function snapshotRevisions(couponId: string): Promise<number[]> {
    const result = await pool.query<{ revision: number }>(
      "select revision from order_discount where source = 'coupons' and source_id = $1 order by created_at",
      [couponId],
    );
    return result.rows.map((row) => row.revision);
  }

  beforeAll(async () => {
    await ensureMigrated([COUPONS_MIGRATIONS]);
    running = await startApp({
      clock,
      enabledFeatures: ["coupons"],
      rateLimits: { checkout: GENEROUS, couponApply: GENEROUS, couponApplyCart: GENEROUS },
    });
    await catalog.init();
  });
  beforeEach(() => {
    clock.advanceMinutes(11);
  });
  afterEach(async () => {
    for (const release of held.splice(0)) await release();
    await cleanupOrders(pool, orderIds.splice(0));
    await deleteTestCustomers(running.app.get<Database>(DRIZZLE), customerIds.splice(0));
  });
  afterAll(async () => {
    await running.app.close();
    await catalog.cleanup();
    await pool.end();
    await ensureMigrated();
  });

  describe("edits serialize with placements on the coupon row", () => {
    it("a placement holding the row (FOR SHARE) makes an edit wait until it ends", async () => {
      const coupon = await activeCoupon();
      // Stand-in for a placement between its coupon lookup and its commit.
      const release = await hold("select id from coupon where id = $1 for share", [coupon.id]);
      const editing = admin("PATCH", `${BASE}/${coupon.id}`, {
        revision: coupon.revision,
        basisPoints: 2000,
      });
      await waitForWaiter('%from "coupon"%for update%');
      await release();
      const edited = await editing;
      expect(edited.status, JSON.stringify(edited.body)).toBe(200);
      expect(edited.body.revision).toBe(coupon.revision + 1);
    });

    it("an edit in progress (row FOR UPDATE, waiting for the use facts) makes a placement wait; the order gets the new revision", async () => {
      const coupon = await activeCoupon();
      const who = await shopperWith(coupon.code);
      // Hold the host's use lock of the definition: the edit locks the coupon key and row, then waits in the scope's limitFacts.
      const releaseUses = await hold("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `discount-use:coupons:${coupon.id}`,
      ]);
      const editing = admin("PATCH", `${BASE}/${coupon.id}`, {
        revision: coupon.revision,
        totalLimit: 5,
      });
      await waitForWaiter("%pg_advisory_xact_lock%");
      const placing = place(who, digitalBody(900, coupon.code, -100));
      // The placement waits on the coupon key the edit holds (exclusive), before its row lock.
      await waitForWaiter("%pg_advisory_xact_lock_shared%");
      await releaseUses();
      const edited = await editing;
      expect(edited.status, JSON.stringify(edited.body)).toBe(200);
      const placed = await placing;
      expect(placed.status, JSON.stringify(placed.body)).toBe(201);
      expect(await snapshotRevisions(coupon.id)).toEqual([coupon.revision + 1]);
    });
    it("a stream of overlapping placement share locks cannot starve an edit: the fair coupon key (C2 review M1)", async () => {
      const coupon = await activeCoupon();
      let streaming = true;
      // Two stand-ins for placements, each taking what a placement takes (the shared coupon key, then the row FOR SHARE),
      // staggered so that at every moment one of them holds the row: a row lock alone has no fair queue.
      const placements = async (offsetMs: number) => {
        const client = await pool.connect();
        try {
          await sleep(offsetMs);
          while (streaming) {
            await client.query("begin");
            await client.query("select pg_advisory_xact_lock_shared(hashtextextended($1, 0))", [
              `coupon-def:${coupon.code}`,
            ]);
            await client.query("select id from coupon where code = $1 for share", [coupon.code]);
            await sleep(60);
            await client.query("commit");
          }
        } finally {
          client.release();
        }
      };
      const stream = [placements(0), placements(30)];
      try {
        await sleep(150);
        const editing = admin("PATCH", `${BASE}/${coupon.id}`, {
          revision: coupon.revision,
          basisPoints: 1500,
        });
        const outcome = await Promise.race([editing, sleep(EDIT_BOUND_MS).then(() => "starved")]);
        expect(outcome, "the edit waited longer than the bound").not.toBe("starved");
        const edited = await editing;
        expect(edited.status, JSON.stringify(edited.body)).toBe(200);
        expect(edited.body.revision).toBe(coupon.revision + 1);
      } finally {
        streaming = false;
        await Promise.all(stream);
      }
    });

    it("a use committed while a limit edit waits behind its placement is counted: 409 coupon_limit_below_uses (C2 review m2)", async () => {
      const coupon = await activeCoupon();
      const first = await insertDiscountedOrder(pool, { source: "coupons", sourceId: coupon.id });
      orderIds.push(first.orderId);
      // A placement between its coupon locks and its commit, about to write the second use.
      const client = await pool.connect();
      let open = true;
      try {
        await client.query("begin");
        await client.query("select pg_advisory_xact_lock_shared(hashtextextended($1, 0))", [
          `coupon-def:${coupon.code}`,
        ]);
        await client.query("select id from coupon where id = $1 for share", [coupon.id]);
        const second = await insertDiscountedOrder(client, {
          source: "coupons",
          sourceId: coupon.id,
        });
        orderIds.push(second.orderId);
        // The limit equals the uses committed so far: fine on its own, too low once the placement commits.
        const editing = admin("PATCH", `${BASE}/${coupon.id}`, {
          revision: coupon.revision,
          totalLimit: 1,
        });
        await waitForWaiter("%pg_advisory_xact_lock(hashtextextended%");
        await client.query("commit");
        open = false;
        const refused = await editing;
        expect(refused.status, JSON.stringify(refused.body)).toBe(409);
        expect(refused.body).toMatchObject({
          code: "rule_violation",
          rule: "coupon_limit_below_uses",
          errors: [{ path: "totalLimit", code: "below_uses" }],
        });
        const after = await admin("GET", `${BASE}/${coupon.id}`);
        expect(after.body.revision).toBe(coupon.revision);
      } finally {
        if (open) await client.query("rollback");
        client.release();
      }
    });
  });

  describe("uses and report", () => {
    it("counts attached guest redemptions in the total, but not against a new per-customer limit", async () => {
      const { id, code, revision } = await activeCoupon();
      const password = "coupon attachment test password";
      const account = await createTestCustomer(running.app.get<Database>(DRIZZLE), { password });
      customerIds.push(account.id);
      const body = { ...digitalBody(900, code, -100), email: account.email };
      for (let use = 0; use < 2; use += 1) {
        const placed = await place(await shopperWith(code), body);
        expect(placed.status, JSON.stringify(placed.body)).toBe(201);
        if (placed.body.order === undefined) throw new Error("Missing guest order");
        const order = await orderRow(pool, placed.body.order.number);
        await attachOrderForTest(pool, order.id, account.id);
      }

      const changed = await admin("PATCH", `${BASE}/${id}`, { revision, perCustomerLimit: 1 });
      expect(changed.status, JSON.stringify(changed.body)).toBe(200);
      expect(changed.body).toMatchObject({ perCustomerLimit: 1 });

      const signedIn = new Shopper(running.baseUrl);
      expect(
        (await signedIn.post("/store/account/login", { email: account.email, password })).status,
      ).toBe(200);
      const signedInOrder = await place(await shopperWith(code, signedIn), body);
      expect(signedInOrder.status, JSON.stringify(signedInOrder.body)).toBe(201);
      const uses = await admin<{ total: number; items: { state: string }[] }>(
        "GET",
        `${BASE}/${id}/uses`,
      );
      expect(uses.status).toBe(200);
      expect(uses.body.total).toBe(3);
      expect(uses.body.items.map((use) => use.state)).toEqual(["held", "held", "held"]);

      const next = await catalog.simple({ price: 1000, digital: true });
      expect(
        (await signedIn.post("/store/cart/items", { variantId: next.variantId, quantity: 1 }))
          .status,
      ).toBe(200);
      const refused = await signedIn.request("PUT", ROUTE, { body: { code } });
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: "discount_unavailable" });

      const belowUses = await admin("PATCH", `${BASE}/${id}`, {
        revision: changed.body.revision,
        totalLimit: 2,
      });
      expect(belowUses.status).toBe(409);
      expect(belowUses.body).toMatchObject({
        rule: "coupon_limit_below_uses",
        errors: [{ path: "totalLimit", code: "below_uses" }],
      });
    });

    it("lists the coupon's orders with state and savings only, and reports them as exact strings", async () => {
      const coupon = await activeCoupon();
      const from = new Date(clock.now().getTime() - 60_000).toISOString();
      const first = await place(
        await shopperWith(coupon.code),
        digitalBody(900, coupon.code, -100),
      );
      clock.advanceMinutes(1);
      const second = await place(
        await shopperWith(coupon.code),
        digitalBody(900, coupon.code, -100),
      );
      expect([first.status, second.status]).toEqual([201, 201]);
      // The first order is cancelled unpaid: its use is released.
      const cancelled = await http(running.baseUrl, "POST", "/store/orders/cancel", {
        body: { number: first.body.order?.number, accessToken: first.body.accessToken },
      });
      expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
      const to = new Date(clock.now().getTime() + 60_000).toISOString();

      const uses = await admin<{ items: Record<string, unknown>[]; total: number }>(
        "GET",
        `${BASE}/${coupon.id}/uses`,
      );
      expect(uses.status).toBe(200);
      expect(uses.body.total).toBe(2);
      expect(uses.body.items.map((item) => [item.orderNumber, item.state])).toEqual([
        [second.body.order?.number, "held"],
        [first.body.order?.number, "released"],
      ]);
      expect(Object.keys(uses.body.items[0] ?? {}).sort()).toEqual(
        [
          "currency",
          "merchandiseSavings",
          "orderId",
          "orderNumber",
          "orderStatus",
          "placedAt",
          "revision",
          "savings",
          "shippingSavings",
          "state",
        ].sort(),
      );
      const text = JSON.stringify(uses.body);
      for (const personal of ["buyer@example.test", "+380501234567", "Іван", "Петренко"]) {
        expect(text).not.toContain(personal);
      }

      const report = await admin<{
        asOf: string;
        rows: Record<string, unknown>[];
        refunds: unknown[];
      }>("GET", `${BASE}/report?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
      expect(report.status, JSON.stringify(report.body)).toBe(200);
      expect(report.body.rows.filter((row) => row.couponId === coupon.id)).toEqual([
        {
          couponId: coupon.id,
          code: coupon.code,
          deleted: false,
          currency: "UAH",
          placements: "2",
          uses: "1",
          held: "1",
          released: "1",
          paid: "0",
          grantedSavings: "100",
          paidSavings: "0",
        },
      ]);
      expect(report.body.asOf).toMatch(/Z$/);
      // A period that ends before the placements: the coupon is absent.
      const before = await admin<{ rows: Record<string, unknown>[] }>(
        "GET",
        `${BASE}/report?from=${encodeURIComponent(new Date(START.getTime() - 86_400_000).toISOString())}&to=${encodeURIComponent(from)}`,
      );
      expect(before.body.rows.filter((row) => row.couponId === coupon.id)).toEqual([]);
      // Uses of another period: none.
      const outside = await admin<{ total: number }>(
        "GET",
        `${BASE}/${coupon.id}/uses?from=${encodeURIComponent(START.toISOString())}&to=${encodeURIComponent(from)}`,
      );
      expect(outside.body.total).toBe(0);
    });

    it.each([
      ["no period", ""],
      ["from only", "?from=2045-01-01T00:00:00Z"],
      ["to before from", "?from=2045-02-01T00:00:00Z&to=2045-01-01T00:00:00Z"],
      ["an empty period", "?from=2045-02-01T00:00:00Z&to=2045-02-01T00:00:00Z"],
      ["367 days", "?from=2045-01-01T00:00:00Z&to=2046-01-03T00:00:00Z"],
      ["not an instant", "?from=yesterday&to=2045-02-01T00:00:00Z"],
      ["an unknown parameter", "?from=2045-01-01T00:00:00Z&to=2045-02-01T00:00:00Z&coupon=X"],
    ])("report: 400 for %s", async (_, query) => {
      const result = await admin<{ code: string }>("GET", `${BASE}/report${query}`);
      expect(result.status, JSON.stringify(result.body)).toBe(400);
      expect(result.body.code).toBe("validation_failed");
    });

    it("report: exactly 366 days is allowed; uses of an unknown coupon are 404", async () => {
      const ok = await admin(
        "GET",
        `${BASE}/report?from=2044-01-01T00:00:00Z&to=2045-01-01T00:00:00Z`,
      );
      expect(ok.status).toBe(200);
      expect((await admin("GET", `${BASE}/${randomUUID()}/uses`)).status).toBe(404);
      expect(
        (await admin("GET", `${BASE}/${randomUUID()}/uses?from=2045-01-01T00:00:00Z`)).status,
      ).toBe(400);
    });
  });
});
