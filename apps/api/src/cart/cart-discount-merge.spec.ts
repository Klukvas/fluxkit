import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { startApp, type RunningApp } from "../test/app.js";
import { CartCatalog } from "../test/cart-fixtures.js";
import { cartRowOfCustomer, type CartResult } from "../test/cart-helpers.js";
import {
  createTestCustomer,
  deleteTestCustomers,
  type TestCustomer,
} from "../test/customer-fixtures.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { FakeClock } from "../test/fake-clock.js";
import { fixturePromo } from "../test/fixtures/features/promo/index.js";
import { ensureMigrated } from "../test/migrate.js";
import { FIXTURE_FEATURES_DIR } from "../test/notebook-feature.js";
import { Shopper } from "../test/shopper.js";

const PASSWORD = "correct horse battery staple";

type SignIn = { customer: { id: string }; cartNotices: { code: string }[] };

/**
 * Discounts plan 6.3, last bullet: the merge at sign-in keeps the customer's code when the customer's cart has one,
 * else the guest's; differing codes add the notice `discount_selection_changed` to `cartNotices` (where the merge
 * reports its other facts); the next read revalidates the selection as the customer.
 */
describe("cart merge with discount selections", () => {
  const clock = new FakeClock(new Date("2043-03-01T08:00:00.000Z"));
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const catalog = new CartCatalog(pool);
  const customers: string[] = [];
  let running: RunningApp;
  let db: Database;

  const browser = () => new Shopper(running.baseUrl);
  const apply = (who: Shopper, code: string) =>
    who.request<CartResult>("PUT", "/store/cart/promo", { body: { code } });
  const login = async (who: Shopper, account: TestCustomer) => {
    const result = await who.post<SignIn>("/store/account/login", {
      email: account.email,
      password: PASSWORD,
    });
    expect(result.status).toBe(200);
    return result.body;
  };

  async function withLine(who: Shopper): Promise<void> {
    const { variantId } = await catalog.simple({ price: 1000 });
    expect((await who.post("/store/cart/items", { variantId, quantity: 1 })).status).toBe(200);
  }

  async function guestWithCode(code: string | null): Promise<Shopper> {
    const who = browser();
    await withLine(who);
    if (code !== null) expect((await apply(who, code)).status).toBe(200);
    return who;
  }

  async function customerWithCode(code: string | null): Promise<TestCustomer> {
    const account = await createTestCustomer(db, { password: PASSWORD });
    customers.push(account.id);
    const who = browser();
    await login(who, account);
    await withLine(who);
    if (code !== null) expect((await apply(who, code)).status).toBe(200);
    return account;
  }

  async function customerSelection(account: TestCustomer): Promise<unknown> {
    const row = await cartRowOfCustomer(pool, account.id);
    const result = await pool.query<{ discount_selection: unknown }>(
      "select discount_selection from cart where id = $1",
      [row?.id],
    );
    return result.rows[0]?.discount_selection;
  }

  beforeAll(async () => {
    await ensureMigrated();
    running = await startApp({
      adminAuthenticator: "production-default",
      clock,
      enabledFeatures: ["promo"],
      featuresDir: FIXTURE_FEATURES_DIR,
    });
    db = running.app.get<Database>(DRIZZLE);
    await catalog.init();
  });
  beforeEach(() => {
    clock.advanceMinutes(11);
    fixturePromo.reset();
    for (const code of ["GUESTCODE", "CUSTOMERCODE"]) {
      fixturePromo.define(code, {
        definitionId: randomUUID(),
        revision: 1,
        benefit: { type: "percentage", basisPoints: 1000 },
      });
    }
  });
  afterEach(async () => {
    await deleteTestCustomers(db, customers.splice(0));
  });
  afterAll(async () => {
    await running.app.close();
    await catalog.cleanup();
    await pool.end();
  });

  it("takes the guest's code when the customer has none, without a notice", async () => {
    const account = await customerWithCode(null);
    const guest = await guestWithCode("GUESTCODE");
    expect((await login(guest, account)).cartNotices).toEqual([]);
    expect(await customerSelection(account)).toEqual({ v: 1, source: "promo", code: "GUESTCODE" });
  });

  it("keeps the customer's code when the guest has none", async () => {
    const account = await customerWithCode("CUSTOMERCODE");
    const guest = await guestWithCode(null);
    expect((await login(guest, account)).cartNotices).toEqual([]);
    expect(await customerSelection(account)).toEqual({
      v: 1,
      source: "promo",
      code: "CUSTOMERCODE",
    });
  });

  it("keeps the customer's code over a different guest code and says so with discount_selection_changed", async () => {
    const account = await customerWithCode("CUSTOMERCODE");
    const guest = await guestWithCode("GUESTCODE");
    expect((await login(guest, account)).cartNotices).toEqual([
      { code: "discount_selection_changed" },
    ]);
    expect(await customerSelection(account)).toEqual({
      v: 1,
      source: "promo",
      code: "CUSTOMERCODE",
    });
  });

  it("adds no notice when both carts hold the same code", async () => {
    const account = await customerWithCode("GUESTCODE");
    const guest = await guestWithCode("GUESTCODE");
    expect((await login(guest, account)).cartNotices).toEqual([]);
  });

  it("revalidates the kept selection as the customer on the next read", async () => {
    const account = await customerWithCode(null);
    const guest = await guestWithCode("GUESTCODE");
    await login(guest, account);
    const cart = (await guest.get<CartResult>("/store/cart")).body;
    expect(cart.discount).toEqual({ source: "promo", code: "GUESTCODE", status: "applied" });
    expect(fixturePromo.calls().at(-1)).toMatchObject({
      purpose: "preview",
      code: "GUESTCODE",
      customerId: account.id,
    });
  });

  it("an expired customer cart loses its code; the guest's is taken", async () => {
    const account = await customerWithCode("CUSTOMERCODE");
    await pool.query(
      "update cart set expires_at = created_at + interval '1 second' where customer_id = $1",
      [account.id],
    );
    clock.advanceMinutes(1);
    const guest = await guestWithCode("GUESTCODE");
    expect((await login(guest, account)).cartNotices).toEqual([]);
    expect(await customerSelection(account)).toEqual({ v: 1, source: "promo", code: "GUESTCODE" });
  });
});
