import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { startApp, type RunningApp } from "../test/app.js";
import { CartCatalog } from "../test/cart-fixtures.js";
import { cartRowsOfToken, countCartsSince, type CartResult } from "../test/cart-helpers.js";
import {
  createTestCustomer,
  deleteTestCustomers,
  type TestCustomer,
} from "../test/customer-fixtures.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { FakeClock } from "../test/fake-clock.js";
import {
  fixturePromo,
  fixturePromoLockKey,
  type FixturePromoDefinition,
} from "../test/fixtures/features/promo/index.js";
import { ensureMigrated } from "../test/migrate.js";
import { FIXTURE_FEATURES_DIR } from "../test/notebook-feature.js";
import { Shopper } from "../test/shopper.js";

const START = new Date("2043-02-01T08:00:00.000Z");
const PASSWORD = "correct horse battery staple";
const money = (amount: number) => ({ amount, currency: "UAH" });
const percent = (basisPoints: number): FixturePromoDefinition["benefit"] => ({
  type: "percentage",
  basisPoints,
});

/**
 * Discounts plan 4.1, 6.3 and 9 ("Cart"), PR 2 stage A2: the host's `CART_EXTENSION_PORT` (through the test fixture's
 * `/store/cart/promo` routes, standing in for a feature controller) and the additive cart money fields, driven by the
 * fixture price adjuster `promo`. Feature off: the same database read by an app without the fixture.
 */
describe("cart discount selection (CART_EXTENSION_PORT and cart fields)", () => {
  const clock = new FakeClock(START);
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const catalog = new CartCatalog(pool);
  const customers: string[] = [];
  let running: RunningApp;
  let off: RunningApp;
  let db: Database;

  const browser = (app: RunningApp = running) => new Shopper(app.baseUrl);
  const add = (who: Shopper, variantId: string, quantity = 1) =>
    who.post<CartResult>("/store/cart/items", { variantId, quantity });
  const read = (who: Shopper) => who.get<CartResult>("/store/cart");
  const apply = (who: Shopper, code: unknown, source?: string) =>
    who.request<CartResult>("PUT", "/store/cart/promo", {
      body: source === undefined ? { code } : { code, source },
    });
  const remove = (who: Shopper, source?: string) =>
    who.delete<CartResult>(
      source === undefined ? "/store/cart/promo" : `/store/cart/promo?source=${source}`,
    );

  async function storedSelection(who: Shopper): Promise<unknown> {
    const result = await pool.query<{ discount_selection: unknown }>(
      "select discount_selection from cart where token_hash is not null and id = $1",
      [(await cartRowsOfToken(pool, who.cookie("fluxkit_cart") ?? ""))[0]?.id],
    );
    return result.rows[0]?.discount_selection;
  }

  function define(definition: Partial<FixturePromoDefinition> & { code: string }): string {
    const definitionId = randomUUID();
    const { code, ...rest } = definition;
    fixturePromo.define(code, { definitionId, revision: 1, benefit: percent(1000), ...rest });
    return definitionId;
  }

  async function guestWith(lines: [number, number][]): Promise<{
    who: Shopper;
    variants: string[];
  }> {
    const who = browser();
    const variants: string[] = [];
    for (const [price, quantity] of lines) {
      const { variantId } = await catalog.simple({ price });
      variants.push(variantId);
      expect((await add(who, variantId, quantity)).status).toBe(200);
    }
    return { who, variants };
  }

  async function newCustomer(): Promise<TestCustomer> {
    const made = await createTestCustomer(db, { password: PASSWORD });
    customers.push(made.id);
    return made;
  }

  beforeAll(async () => {
    await ensureMigrated();
    running = await startApp({
      adminAuthenticator: "production-default",
      clock,
      enabledFeatures: ["promo"],
      featuresDir: FIXTURE_FEATURES_DIR,
    });
    off = await startApp({ adminAuthenticator: "production-default", clock });
    db = running.app.get<Database>(DRIZZLE);
    await catalog.init();
  });
  beforeEach(() => {
    clock.advanceMinutes(11);
    fixturePromo.reset();
  });
  afterEach(async () => {
    await deleteTestCustomers(db, customers.splice(0));
  });
  afterAll(async () => {
    await running.app.close();
    await off.app.close();
    await catalog.cleanup();
    await pool.end();
  });

  describe("cart fields without a selection (additive, zero)", () => {
    it("adds a null discount, a zero discountTotal and per-line discountAmount and paidLineTotal", async () => {
      const { who } = await guestWith([[1000, 2]]);
      const cart = (await read(who)).body;
      expect(cart.discount).toBeNull();
      expect(cart.discountTotal).toEqual(money(0));
      expect(cart.total).toEqual(money(2000));
      expect(cart.lines[0]?.discountAmount).toEqual(money(0));
      expect(cart.lines[0]?.paidLineTotal).toEqual(money(2000));
    });

    it("answers the empty cart with the same zero fields", async () => {
      const cart = (await read(browser())).body;
      expect(cart.discount).toBeNull();
      expect(cart.discountTotal).toEqual(money(0));
    });

    it("gives an unavailable line null discountAmount and paidLineTotal", async () => {
      const { who, variants } = await guestWith([[500, 1]]);
      await catalog.setActive(variants[0] ?? "", false);
      const line = (await read(who)).body.lines[0];
      expect(line?.discountAmount).toBeNull();
      expect(line?.paidLineTotal).toBeNull();
    });
  });

  describe("apply", () => {
    it("selects a normalized code, allocates the benefit to the lines and answers the repriced cart", async () => {
      define({ code: "SPRING10" });
      const { who } = await guestWith([
        [1000, 2],
        [333, 1],
      ]);
      const applied = await apply(who, "  spring10 ");
      expect(applied.status).toBe(200);
      expect(applied.headers.get("cache-control")).toBe("no-store");
      // 10 % of 2333 is 233.3 -> 233; largest remainder: 199.74 -> 200, 33.26 -> 33.
      expect(applied.body).toMatchObject({
        discount: { source: "promo", code: "SPRING10", status: "applied" },
        subtotal: money(2333),
        discountTotal: money(-233),
        total: money(2100),
      });
      expect(applied.body.lines.map((line) => [line.discountAmount, line.paidLineTotal])).toEqual([
        [money(200), money(1800)],
        [money(33), money(300)],
      ]);
      expect(await storedSelection(who)).toEqual({ v: 1, source: "promo", code: "SPRING10" });
      expect((await read(who)).body).toEqual(applied.body);
      expect(fixturePromo.calls().every((call) => call.purpose === "preview")).toBe(true);
    });

    it("is idempotent for the code already selected", async () => {
      define({ code: "SAME10" });
      const { who } = await guestWith([[1000, 1]]);
      const first = await apply(who, "SAME10");
      const again = await apply(who, "same10");
      expect(again.status).toBe(200);
      expect(again.body).toEqual(first.body);
      expect(await storedSelection(who)).toEqual({ v: 1, source: "promo", code: "SAME10" });
    });

    it("replaces the selection atomically; a failed replacement keeps the previous code", async () => {
      define({ code: "TENOFF" });
      define({ code: "FIVEHUNDRED", benefit: { type: "fixed", amounts: { UAH: 500 } } });
      define({ code: "MINIMUM", minimums: { UAH: 1_000_000 } });
      const { who } = await guestWith([[1000, 2]]);
      expect((await apply(who, "TENOFF")).body.discountTotal).toEqual(money(-200));
      const replaced = await apply(who, "FIVEHUNDRED");
      expect(replaced.status).toBe(200);
      expect(replaced.body.discount).toEqual({
        source: "promo",
        code: "FIVEHUNDRED",
        status: "applied",
      });
      expect(replaced.body.discountTotal).toEqual(money(-500));
      for (const code of ["UNKNOWN", "MINIMUM"]) {
        const refused = await apply(who, code);
        expect(refused.status, code).toBe(409);
        expect(refused.body.code).toBe("discount_unavailable");
        expect(JSON.stringify(refused.body)).not.toContain(code);
        expect(refused.headers.get("cache-control")).toBe("no-store");
      }
      expect(await storedSelection(who)).toEqual({ v: 1, source: "promo", code: "FIVEHUNDRED" });
      expect((await read(who)).body.discount?.code).toBe("FIVEHUNDRED");
    });

    it("refuses a malformed code with 400 before any lookup", async () => {
      const { who } = await guestWith([[1000, 1]]);
      for (const code of ["", "ab cd", "код", "x".repeat(65), 42]) {
        const refused = await apply(who, code);
        expect(refused.status, String(code)).toBe(400);
        expect(refused.body.code).toBe("validation_failed");
      }
      expect(fixturePromo.calls()).toEqual([]);
      expect(await storedSelection(who)).toBeNull();
    });

    it("refuses a source without a registered adjuster with the generic 409", async () => {
      define({ code: "OTHER10" });
      const { who } = await guestWith([[1000, 1]]);
      const refused = await apply(who, "OTHER10", "other");
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe("discount_unavailable");
      expect(await storedSelection(who)).toBeNull();
    });

    it("answers 404 without a live cart and creates none", async () => {
      define({ code: "NOCART" });
      const since = clock.now();
      // Carts of earlier runs of this file share its fake timeline: compare with the count before.
      const before = await countCartsSince(pool, since);
      const who = browser();
      const refused = await apply(who, "NOCART");
      expect(refused.status).toBe(404);
      expect(refused.body.code).toBe("not_found");
      expect((await remove(who)).status).toBe(404);
      expect(who.cookie("fluxkit_cart")).toBeUndefined();
      expect(await countCartsSince(pool, since)).toBe(before);
    });

    it("answers 404 for an expired cart", async () => {
      define({ code: "EXPIRED" });
      const { who } = await guestWith([[1000, 1]]);
      clock.advanceMinutes(31 * 24 * 60);
      expect((await apply(who, "EXPIRED")).status).toBe(404);
    });

    it("needs the store CSRF header", async () => {
      define({ code: "CSRF10" });
      const { who } = await guestWith([[1000, 1]]);
      const refused = await who.request<CartResult>("PUT", "/store/cart/promo", {
        body: { code: "CSRF10" },
        csrf: false,
      });
      expect(refused.status).toBe(403);
      expect(await storedSelection(who)).toBeNull();
    });
  });

  describe("remove", () => {
    it("is idempotent and never removes the selection of another source", async () => {
      define({ code: "KEEPME" });
      const { who } = await guestWith([[1000, 1]]);
      await apply(who, "KEEPME");
      const other = await remove(who, "other");
      expect(other.status).toBe(200);
      expect(other.body.discount?.code).toBe("KEEPME");
      expect(await storedSelection(who)).toEqual({ v: 1, source: "promo", code: "KEEPME" });
      const removed = await remove(who);
      expect(removed.status).toBe(200);
      expect(removed.body).toMatchObject({
        discount: null,
        discountTotal: money(0),
        total: money(1000),
      });
      expect(await storedSelection(who)).toBeNull();
      const again = await remove(who);
      expect(again.status).toBe(200);
      expect(again.body).toEqual(removed.body);
    });
  });

  describe("pricing a stored selection", () => {
    it("keeps an invalid selection visible with zero savings until it is removed or replaced", async () => {
      define({ code: "GONE10" });
      const { who } = await guestWith([[1000, 1]]);
      await apply(who, "GONE10");
      fixturePromo.remove("GONE10");
      const cart = (await read(who)).body;
      expect(cart.discount).toEqual({ source: "promo", code: "GONE10", status: "invalid" });
      expect(cart.discountTotal).toEqual(money(0));
      expect(cart.total).toEqual(money(1000));
      expect(cart.lines[0]?.discountAmount).toEqual(money(0));
      expect(cart.lines[0]?.paidLineTotal).toEqual(money(1000));
    });

    it("leaves unavailable lines out of the discount base", async () => {
      define({ code: "HALF", benefit: percent(5000) });
      const { who, variants } = await guestWith([
        [1000, 1],
        [600, 1],
      ]);
      await apply(who, "HALF");
      await catalog.setActive(variants[1] ?? "", false);
      const cart = (await read(who)).body;
      expect(cart.discountTotal).toEqual(money(-500));
      expect(cart.lines.map((line) => line.paidLineTotal)).toEqual([money(500), null]);
    });

    it("prices the selection on every cart write", async () => {
      define({ code: "WRITE10" });
      const { who, variants } = await guestWith([[1000, 1]]);
      await apply(who, "WRITE10");
      const changed = await who.patch<CartResult>(`/store/cart/items/${variants[0] ?? ""}`, {
        quantity: 3,
      });
      expect(changed.body.discountTotal).toEqual(money(-300));
      expect(changed.body.total).toEqual(money(2700));
    });

    it("feature off: the stored selection is ignored and no discount metadata is shown", async () => {
      define({ code: "OFF10" });
      const { who } = await guestWith([[1000, 1]]);
      await apply(who, "OFF10");
      const offline = browser(off);
      offline.setCookie("fluxkit_cart", who.cookie("fluxkit_cart") ?? "");
      const cart = (await read(offline)).body;
      expect(cart.discount).toBeNull();
      expect(cart.discountTotal).toEqual(money(0));
      expect(cart.total).toEqual(money(1000));
      expect(cart.lines[0]?.discountAmount).toEqual(money(0));
      expect(await storedSelection(who)).toEqual({ v: 1, source: "promo", code: "OFF10" });
      expect(
        (await offline.request("PUT", "/store/cart/promo", { body: { code: "OFF10" } })).status,
      ).toBe(404);
    });

    it("refuses a per-customer-limited code for a guest whatever the benefit, and allows it for a customer (owner answer 4A)", async () => {
      const limits = { totalUses: null, usesPerCustomer: 1 };
      define({ code: "ONEEACH", limits });
      define({ code: "SHIPONCE", benefit: { type: "free_shipping" }, limits });
      const { who: guest } = await guestWith([[1000, 1]]);
      for (const code of ["ONEEACH", "SHIPONCE"]) {
        const refused = await apply(guest, code);
        expect(refused.status, code).toBe(409);
        expect(refused.body.code).toBe("discount_unavailable");
      }
      const account = await newCustomer();
      const signed = browser();
      expect(
        (await signed.post("/store/account/login", { email: account.email, password: PASSWORD }))
          .status,
      ).toBe(200);
      expect((await add(signed, (await catalog.simple({ price: 1000 })).variantId)).status).toBe(
        200,
      );
      const applied = await apply(signed, "ONEEACH");
      expect(applied.status).toBe(200);
      expect(applied.body.discount?.status).toBe("applied");
      expect(fixturePromo.calls().at(-1)?.customerId).toBe(account.id);
    });

    it("turns a guest's stored selection invalid when its definition gains a per-customer limit", async () => {
      define({ code: "LATERLIMIT", benefit: { type: "free_shipping" } });
      const { who } = await guestWith([[1000, 1]]);
      expect((await apply(who, "LATERLIMIT")).status).toBe(200);
      define({
        code: "LATERLIMIT",
        benefit: { type: "free_shipping" },
        limits: { totalUses: null, usesPerCustomer: 2 },
      });
      expect((await read(who)).body.discount?.status).toBe("invalid");
    });
  });

  describe("preview", () => {
    it("takes no lock a placement would wait for: a held adjuster lock does not block cart reads or apply", async () => {
      define({ code: "NOLOCK" });
      const { who } = await guestWith([[1000, 1]]);
      const holder = await pool.connect();
      try {
        await holder.query("begin");
        await holder.query("select pg_advisory_xact_lock(hashtext($1))", [
          fixturePromoLockKey("NOLOCK"),
        ]);
        const applied = await apply(who, "NOLOCK");
        expect(applied.status).toBe(200);
        expect((await read(who)).status).toBe(200);
      } finally {
        await holder.query("rollback");
        holder.release();
      }
      expect(fixturePromo.calls().map((call) => call.purpose)).not.toContain("placement");
    });

    it("never writes the code to a log, an error body or a URL", async () => {
      define({ code: "SECRETCODE" });
      const written: string[] = [];
      const capture = (...args: unknown[]) => {
        written.push(
          args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "),
        );
      };
      const spies = [
        vi.spyOn(Logger.prototype, "log").mockImplementation(capture),
        vi.spyOn(Logger.prototype, "warn").mockImplementation(capture),
        vi.spyOn(Logger.prototype, "error").mockImplementation(capture),
        vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
          written.push(String(chunk));
          return true;
        }),
      ];
      try {
        const { who } = await guestWith([[1000, 1]]);
        await apply(who, "secretcode");
        await read(who);
        fixturePromo.remove("SECRETCODE");
        await read(who);
        await apply(who, "SECRETCODEX");
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      expect(written.join("\n")).not.toMatch(/secretcode/i);
    });
  });

  describe("cart lifecycle", () => {
    it("deleting the cart deletes the selection with it", async () => {
      define({ code: "CLEARME" });
      const { who } = await guestWith([[1000, 1]]);
      await apply(who, "CLEARME");
      const token = who.cookie("fluxkit_cart") ?? "";
      expect((await who.delete("/store/cart")).status).toBe(204);
      expect(await cartRowsOfToken(pool, token)).toEqual([]);
    });

    it("an expired cart starts again without its selection", async () => {
      define({ code: "STALE10" });
      const { who } = await guestWith([[1000, 1]]);
      await apply(who, "STALE10");
      clock.advanceMinutes(31 * 24 * 60);
      expect((await read(who)).body.discount).toBeNull();
      const restarted = await add(who, (await catalog.simple({ price: 700 })).variantId);
      expect(restarted.body.discount).toBeNull();
      expect(restarted.body.discountTotal).toEqual(money(0));
      expect(await storedSelection(who)).toBeNull();
    });
  });
});
