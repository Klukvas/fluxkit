import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { startApp, type RunningApp } from "../test/app.js";
import { CartCatalog } from "../test/cart-fixtures.js";
import { cartRowOfCustomer, itemsOfCart, type CartResult } from "../test/cart-helpers.js";
import {
  createTestCustomer,
  deleteTestCustomers,
  type TestCustomer,
} from "../test/customer-fixtures.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { FakeClock } from "../test/fake-clock.js";
import { ensureMigrated } from "../test/migrate.js";
import { Shopper } from "../test/shopper.js";

const START = new Date("2041-02-01T08:00:00.000Z");
const PASSWORD = "correct horse battery staple";

interface LimitedLine {
  variantId: string;
  quantity: number;
  maxOrderQuantity?: number | null;
  notices?: { code: string }[];
}

interface LimitProblem {
  code?: string;
  rule?: string;
  limit?: number;
  detail?: string;
}

/**
 * The variant's own order limit in the cart (ADR 0072): writes refuse above it with `quantity_limit` and the effective
 * `limit`, every line shows `maxOrderQuantity`, a lowered limit changes no stored line, `acknowledge` still works on an
 * over-limit line, and the sign-in merge caps a combined line at the limit without lowering what either cart held.
 */
describe("cart API: per-variant order limit (ADR 0072)", () => {
  const clock = new FakeClock(START);
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const catalog = new CartCatalog(pool);
  const customers: string[] = [];
  let running: RunningApp;
  let db: Database;
  let shopper: Shopper;

  const add = (variantId: string, quantity: number, who: Shopper = shopper) =>
    who.post<CartResult>("/store/cart/items", { variantId, quantity });
  const setQuantity = (variantId: string, quantity: number, who: Shopper = shopper) =>
    who.patch<CartResult>(`/store/cart/items/${variantId}`, { quantity });
  const read = async (who: Shopper = shopper) => (await who.get<CartResult>("/store/cart")).body;
  const lineOf = (cart: CartResult, variantId: string): LimitedLine | undefined =>
    (cart.lines as LimitedLine[] | undefined)?.find((line) => line.variantId === variantId);
  const limited = (maxOrderQuantity: number | null, price = 1000) =>
    catalog.simple({ maxOrderQuantity, price });

  beforeAll(async () => {
    await ensureMigrated();
    running = await startApp({ adminAuthenticator: "production-default", clock });
    db = running.app.get<Database>(DRIZZLE);
    await catalog.init();
  });

  beforeEach(() => {
    clock.advanceMinutes(11);
    shopper = new Shopper(running.baseUrl);
  });

  afterEach(async () => {
    await deleteTestCustomers(db, customers.splice(0));
  });

  afterAll(async () => {
    await running.app.close();
    await catalog.cleanup();
    await pool.end();
  });

  describe("writes", () => {
    it("adds up to the limit, then refuses one more with 409 quantity_limit and the limit", async () => {
      const product = await limited(3);
      expect((await add(product.variantId, 2)).status).toBe(200);
      const atLimit = await add(product.variantId, 1);
      expect(atLimit.status).toBe(200);
      expect(lineOf(atLimit.body, product.variantId)?.quantity).toBe(3);

      const refused = await add(product.variantId, 1);
      expect(refused.status).toBe(409);
      expect(refused.body as LimitProblem).toMatchObject({
        code: "rule_violation",
        rule: "quantity_limit",
        limit: 3,
        detail: "This variant allows at most 3 units per order.",
      });
      expect(lineOf(await read(), product.variantId)?.quantity).toBe(3);
    });

    it("refuses a first add above the limit and creates no line", async () => {
      const product = await limited(3);
      const refused = await add(product.variantId, 4);
      expect(refused.status).toBe(409);
      expect(refused.body as LimitProblem).toMatchObject({ rule: "quantity_limit", limit: 3 });
      expect((await read()).lines).toEqual([]);
    });

    it("sets up to the limit and refuses above it", async () => {
      const product = await limited(5);
      await add(product.variantId, 1);
      expect((await setQuantity(product.variantId, 5)).status).toBe(200);
      const refused = await setQuantity(product.variantId, 6);
      expect(refused.status).toBe(409);
      expect(refused.body as LimitProblem).toMatchObject({ rule: "quantity_limit", limit: 5 });
      expect(lineOf(await read(), product.variantId)?.quantity).toBe(5);
    });

    it("keeps today's rule without a limit: 999 allowed, 1000 refused with limit 999 and the old text", async () => {
      const product = await limited(null);
      expect((await add(product.variantId, 999)).status).toBe(200);
      const refused = await add(product.variantId, 1);
      expect(refused.status).toBe(409);
      expect(refused.body as LimitProblem).toMatchObject({
        code: "rule_violation",
        rule: "quantity_limit",
        limit: 999,
        detail: "A cart line holds at most 999 units.",
      });
    });
  });

  describe("reads", () => {
    it("shows the variant's limit on every line, null without one", async () => {
      const capped = await limited(4);
      const free = await limited(null);
      await add(capped.variantId, 1);
      await add(free.variantId, 1);
      const cart = await read();
      expect(lineOf(cart, capped.variantId)?.maxOrderQuantity).toBe(4);
      expect(lineOf(cart, free.variantId)?.maxOrderQuantity).toBeNull();
    });

    it("keeps a line above a lowered limit as it is; it can only be lowered, and acknowledge still works", async () => {
      const product = await limited(null, 1000);
      await add(product.variantId, 8);
      await catalog.setMaxOrderQuantity(product.variantId, 3);

      const cart = await read();
      expect(lineOf(cart, product.variantId)).toMatchObject({ quantity: 8, maxOrderQuantity: 3 });
      expect(cart.purchasable).toBe(true);

      // A price change on the over-limit line: acknowledge re-sets the stored quantity and must not be refused.
      await catalog.setPrice(product.variantId, 1200);
      expect(lineOf(await read(), product.variantId)?.notices).toEqual([
        { code: "price_changed", previousAmount: { amount: 1000, currency: "UAH" } },
      ]);
      const acknowledged = await shopper.post<CartResult>("/store/cart/acknowledge");
      expect(acknowledged.status, JSON.stringify(acknowledged.body)).toBe(200);
      expect(lineOf(acknowledged.body, product.variantId)).toMatchObject({
        quantity: 8,
        notices: [],
      });

      expect((await add(product.variantId, 1)).body as LimitProblem).toMatchObject({
        rule: "quantity_limit",
        limit: 3,
      });
      expect((await setQuantity(product.variantId, 4)).status).toBe(409);
      const lowered = await setQuantity(product.variantId, 3);
      expect(lowered.status).toBe(200);
      expect(lineOf(lowered.body, product.variantId)?.quantity).toBe(3);
    });
  });

  describe("merge at sign-in", () => {
    async function newCustomer(): Promise<TestCustomer> {
      const made = await createTestCustomer(db, { password: PASSWORD });
      customers.push(made.id);
      return made;
    }

    const login = (who: Shopper, account: TestCustomer) =>
      who.post<{ cartNotices: { code: string }[] }>("/store/account/login", {
        email: account.email,
        password: PASSWORD,
      });

    async function customerWith(variantId: string, quantity: number): Promise<TestCustomer> {
      const account = await newCustomer();
      const who = new Shopper(running.baseUrl);
      expect((await login(who, account)).status).toBe(200);
      expect((await add(variantId, quantity, who)).status).toBe(200);
      return account;
    }

    async function customerQuantity(account: TestCustomer): Promise<number | undefined> {
      const row = await cartRowOfCustomer(pool, account.id);
      return row === undefined ? undefined : (await itemsOfCart(pool, row.id))[0]?.quantity;
    }

    it("caps a combined line at the variant's limit with quantity_capped", async () => {
      const product = await limited(3);
      const account = await customerWith(product.variantId, 2);
      await add(product.variantId, 2);
      const result = await login(shopper, account);
      expect(result.status).toBe(200);
      expect(result.body.cartNotices).toEqual([{ code: "quantity_capped" }]);
      expect(await customerQuantity(account)).toBe(3);
    });

    it("adds up a combined line within the limit without a notice", async () => {
      const product = await limited(3);
      const account = await customerWith(product.variantId, 1);
      await add(product.variantId, 2);
      const result = await login(shopper, account);
      expect(result.body.cartNotices).toEqual([]);
      expect(await customerQuantity(account)).toBe(3);
    });

    it("never lowers a customer line already above a lowered limit", async () => {
      const product = await limited(null);
      const account = await customerWith(product.variantId, 5);
      await catalog.setMaxOrderQuantity(product.variantId, 3);
      await add(product.variantId, 1);
      const result = await login(shopper, account);
      expect(result.body.cartNotices).toEqual([{ code: "quantity_capped" }]);
      expect(await customerQuantity(account)).toBe(5);
    });
  });
});
