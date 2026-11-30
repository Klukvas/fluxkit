import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { countStatements } from "../test/admin-orders-world.js";
import { startApp, type RunningApp } from "../test/app.js";
import { CartCatalog } from "../test/cart-fixtures.js";
import { deepKeys, type CartResult } from "../test/cart-helpers.js";
import {
  createTestCustomer,
  deleteTestCustomers,
  type TestCustomer,
} from "../test/customer-fixtures.js";
import {
  cleanupOrders,
  definePromo,
  money,
  TestShippingMethods,
} from "../test/discount-checkout.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { FakeClock } from "../test/fake-clock.js";
import { fixturePromo } from "../test/fixtures/features/promo/index.js";
import { http } from "../test/http.js";
import { ensureMigrated } from "../test/migrate.js";
import { FIXTURE_FEATURES_DIR } from "../test/notebook-feature.js";
import {
  insertDiscountAdjustmentRow,
  insertDiscountedOrder,
  insertItemRow,
  insertOrderRow,
  insertShippingRow,
} from "../test/order-discount-rows.js";
import { checkoutAs, checkoutBody, orderRow, type OrderResult } from "../test/order-http.js";
import { Shopper } from "../test/shopper.js";
import type { AdminOrderDetail, AdminOrderSummary } from "./admin/admin-orders.schemas.js";
import type { StoreOrderPage, StoreOrderSummary } from "./orders.schemas.js";

const START = new Date("2045-05-01T08:00:00.000Z");
const PASSWORD = "correct horse battery staple";

type Kind = "percentage" | "free_shipping" | "code_free";
type Amount = ReturnType<typeof money>;
type Json = Record<string, unknown>;

interface DiscountEntry {
  source: string;
  code: string;
  type: string;
  merchandiseAmount: Amount;
  shippingAmount: Amount;
  totalAmount: Amount;
  sourceId?: string;
  revision?: number;
}

/** The discount part of an order view: what this spec asserts exactly. */
interface DiscountFields {
  items: { lineTotal: Amount; discountAmount: Amount | null; paidLineTotal: Amount | null }[];
  shipping: {
    amount: Amount;
    discountAmount: Amount | null;
    shippingPayableTotal: Amount | null;
  } | null;
  subtotal: Amount;
  shippingTotal: Amount;
  discountTotal: Amount;
  total: Amount;
  discounts: DiscountEntry[];
  merchandiseDiscountTotal: Amount | null;
  shippingDiscountTotal: Amount | null;
}

interface SummaryFields {
  total: Amount;
  discountTotal: Amount;
  discounts: DiscountEntry[];
  merchandiseDiscountTotal: Amount | null;
  shippingDiscountTotal: Amount | null;
}

interface Scenario {
  readonly kind: Kind;
  readonly definitionId: string | null;
  readonly store: DiscountFields;
}

function discountFieldsOf(view: Json): DiscountFields {
  const items = view["items"] as Json[];
  const shipping = view["shipping"] as Json | null;
  return {
    items: items.map((item) => ({
      lineTotal: item["lineTotal"] as Amount,
      discountAmount: item["discountAmount"] as Amount | null,
      paidLineTotal: item["paidLineTotal"] as Amount | null,
    })),
    shipping:
      shipping === null
        ? null
        : {
            amount: shipping["amount"] as Amount,
            discountAmount: shipping["discountAmount"] as Amount | null,
            shippingPayableTotal: shipping["shippingPayableTotal"] as Amount | null,
          },
    subtotal: view["subtotal"] as Amount,
    shippingTotal: view["shippingTotal"] as Amount,
    discountTotal: view["discountTotal"] as Amount,
    total: view["total"] as Amount,
    discounts: view["discounts"] as DiscountEntry[],
    merchandiseDiscountTotal: view["merchandiseDiscountTotal"] as Amount | null,
    shippingDiscountTotal: view["shippingDiscountTotal"] as Amount | null,
  };
}

function summaryFieldsOf(summary: Json): SummaryFields {
  return {
    total: summary["total"] as Amount,
    discountTotal: summary["discountTotal"] as Amount,
    discounts: summary["discounts"] as DiscountEntry[],
    merchandiseDiscountTotal: summary["merchandiseDiscountTotal"] as Amount | null,
    shippingDiscountTotal: summary["shippingDiscountTotal"] as Amount | null,
  };
}

const summaryOf = (fields: DiscountFields): SummaryFields => ({
  total: fields.total,
  discountTotal: fields.discountTotal,
  discounts: fields.discounts,
  merchandiseDiscountTotal: fields.merchandiseDiscountTotal,
  shippingDiscountTotal: fields.shippingDiscountTotal,
});

/** The admin view adds the definition id and revision to each discount entry; nothing else differs. */
function adminOf(scenario: Scenario, revision: number): DiscountFields {
  return {
    ...scenario.store,
    discounts: scenario.store.discounts.map((entry) => ({
      ...entry,
      sourceId: scenario.definitionId ?? "",
      revision,
    })),
  };
}

const REVISION = 4;

/**
 * Discounts plan 9 ("Checkout/order") and 11 (one display rule), PR 2 stage A4: the order read model. Orders placed with
 * the fixture adjuster `promo` (percentage, free shipping) and without a code are read through every view: the checkout
 * answer, the guest lookup, the account list and detail, the admin list and detail, and the same views of an app with
 * the feature off. A legacy order (signed discount, no snapshot) shows its allocations as unavailable. List reads are
 * a fixed number of statements.
 */
describe("order views with discounts (real Postgres, fixture adjuster)", () => {
  const clock = new FakeClock(START);
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const catalog = new CartCatalog(pool);
  const methods = new TestShippingMethods(pool);
  const orderIds: string[] = [];
  const customers: string[] = [];
  let running: RunningApp;
  let off: RunningApp;
  let db: Database;

  const adminDetail = (id: string, app = running) =>
    http<AdminOrderDetail & Json>(app.baseUrl, "GET", `/admin/orders/${id}`);
  const adminList = (query: string, app = running) =>
    http<{ items: (AdminOrderSummary & Json)[]; total: number }>(
      app.baseUrl,
      "GET",
      `/admin/orders${query}`,
    );
  const lookup = (number: string, accessToken: string, app = running) =>
    new Shopper(app.baseUrl).post<OrderResult & Json>("/store/orders/lookup", {
      number,
      accessToken,
    });

  async function signedIn(account: TestCustomer, app = running): Promise<Shopper> {
    const browser = new Shopper(app.baseUrl);
    const result = await browser.post("/store/account/login", {
      email: account.email,
      password: PASSWORD,
    });
    expect(result.status).toBe(200);
    return browser;
  }

  async function newCustomer(): Promise<TestCustomer> {
    const account = await createTestCustomer(db, { password: PASSWORD });
    customers.push(account.id);
    return account;
  }

  /** Fills the shopper's cart for the scenario and answers the checkout body and the expected store fields. */
  async function prepare(kind: Kind, who: Shopper): Promise<{ body: Json; scenario: Scenario }> {
    const flat = await methods.add({ type: "flat", amount: 70 });
    const add = (variantId: string, quantity = 1) =>
      who.post<CartResult>("/store/cart/items", { variantId, quantity });
    const apply = (code: string) =>
      who.request<CartResult>("PUT", "/store/cart/promo", { body: { code } });
    if (kind === "percentage") {
      const definition = definePromo("TENPCT", {
        benefit: { type: "percentage", basisPoints: 1000 },
        revision: REVISION,
      });
      await add((await catalog.simple({ price: 3000 })).variantId);
      await add((await catalog.simple({ price: 1000 })).variantId, 2);
      expect((await apply("TENPCT")).status).toBe(200);
      return {
        body: {
          shipping: { methodCode: flat },
          discountCode: "TENPCT",
          expectedDiscountTotal: money(-500),
          expectedTotal: money(4570),
        },
        scenario: {
          kind,
          definitionId: definition.definitionId,
          store: {
            items: [
              { lineTotal: money(3000), discountAmount: money(300), paidLineTotal: money(2700) },
              { lineTotal: money(2000), discountAmount: money(200), paidLineTotal: money(1800) },
            ],
            shipping: {
              amount: money(70),
              discountAmount: money(0),
              shippingPayableTotal: money(70),
            },
            subtotal: money(5000),
            shippingTotal: money(70),
            discountTotal: money(-500),
            total: money(4570),
            discounts: [
              {
                source: "promo",
                code: "TENPCT",
                type: "percentage",
                merchandiseAmount: money(500),
                shippingAmount: money(0),
                totalAmount: money(500),
              },
            ],
            merchandiseDiscountTotal: money(500),
            shippingDiscountTotal: money(0),
          },
        },
      };
    }
    await add((await catalog.simple({ price: 1000 })).variantId);
    if (kind === "free_shipping") {
      const definition = definePromo("SHIPFREE", {
        benefit: { type: "free_shipping" },
        revision: REVISION,
      });
      expect((await apply("SHIPFREE")).status).toBe(200);
      return {
        body: {
          shipping: { methodCode: flat },
          discountCode: "SHIPFREE",
          expectedDiscountTotal: money(-70),
          expectedTotal: money(1000),
        },
        scenario: {
          kind,
          definitionId: definition.definitionId,
          store: {
            items: [
              { lineTotal: money(1000), discountAmount: money(0), paidLineTotal: money(1000) },
            ],
            shipping: {
              amount: money(70),
              discountAmount: money(70),
              shippingPayableTotal: money(0),
            },
            subtotal: money(1000),
            shippingTotal: money(70),
            discountTotal: money(-70),
            total: money(1000),
            discounts: [
              {
                source: "promo",
                code: "SHIPFREE",
                type: "free_shipping",
                merchandiseAmount: money(0),
                shippingAmount: money(70),
                totalAmount: money(70),
              },
            ],
            merchandiseDiscountTotal: money(0),
            shippingDiscountTotal: money(70),
          },
        },
      };
    }
    return {
      body: { shipping: { methodCode: flat }, expectedTotal: money(1070) },
      scenario: {
        kind,
        definitionId: null,
        store: {
          items: [{ lineTotal: money(1000), discountAmount: money(0), paidLineTotal: money(1000) }],
          shipping: {
            amount: money(70),
            discountAmount: money(0),
            shippingPayableTotal: money(70),
          },
          subtotal: money(1000),
          shippingTotal: money(70),
          discountTotal: money(0),
          total: money(1070),
          discounts: [],
          merchandiseDiscountTotal: money(0),
          shippingDiscountTotal: money(0),
        },
      },
    };
  }

  async function place(who: Shopper, body: Json, overrides: Json = {}) {
    const result = await checkoutAs(who, checkoutBody(0, { ...body, ...overrides }));
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    const view = result.body.order as unknown as Json;
    const number = view["number"] as string;
    const id = (await orderRow(pool, number)).id;
    orderIds.push(id);
    return { view, number, id, accessToken: result.body.accessToken ?? "" };
  }

  /** Store, account and checkout JSON never carry the admin-only members of a discount. */
  function expectNoAdminMembers(view: unknown): void {
    const keys = deepKeys(view);
    expect(keys.has("sourceId")).toBe(false);
    expect(keys.has("revision")).toBe(false);
    expect(keys.has("adjustmentId")).toBe(false);
  }

  beforeAll(async () => {
    await ensureMigrated();
    running = await startApp({
      clock,
      enabledFeatures: ["promo"],
      featuresDir: FIXTURE_FEATURES_DIR,
      rateLimits: { checkout: { maxAttempts: 1000, windowMinutes: 10 } },
    });
    off = await startApp({
      clock,
      rateLimits: { checkout: { maxAttempts: 1000, windowMinutes: 10 } },
    });
    db = running.app.get<Database>(DRIZZLE);
    await catalog.init();
  });
  beforeEach(async () => {
    clock.advanceMinutes(11);
    fixturePromo.reset();
    await methods.isolate();
  });
  afterEach(async () => {
    await cleanupOrders(pool, orderIds.splice(0));
    await methods.restore();
  });
  afterAll(async () => {
    await deleteTestCustomers(db, customers);
    await running.app.close();
    await off.app.close();
    await catalog.cleanup();
    await pool.end();
  });

  describe.each<Kind>(["percentage", "free_shipping", "code_free"])("a %s order", (kind) => {
    it("guest: the checkout answer, the lookup and the admin views, with the feature on and off", async () => {
      const who = new Shopper(running.baseUrl);
      const { body, scenario } = await prepare(kind, who);
      const placed = await place(who, body);
      expect(discountFieldsOf(placed.view)).toEqual(scenario.store);
      expectNoAdminMembers(placed.view);

      for (const app of [running, off]) {
        const read = await lookup(placed.number, placed.accessToken, app);
        expect(read.status, JSON.stringify(read.body)).toBe(200);
        expect(discountFieldsOf(read.body)).toEqual(scenario.store);
        expectNoAdminMembers(read.body);

        const detail = await adminDetail(placed.id, app);
        expect(detail.status, JSON.stringify(detail.body)).toBe(200);
        expect(discountFieldsOf(detail.body)).toEqual(adminOf(scenario, REVISION));

        const list = await adminList(`?q=${placed.number}`, app);
        expect(list.body.items).toHaveLength(1);
        expect(summaryFieldsOf(list.body.items[0] as Json)).toEqual(
          summaryOf(adminOf(scenario, REVISION)),
        );
      }
    });

    it("customer: the checkout answer, the account detail and list, with the feature on and off", async () => {
      const account = await newCustomer();
      const browser = await signedIn(account);
      const { body, scenario } = await prepare(kind, browser);
      const placed = await place(browser, body, { email: undefined });
      expect(discountFieldsOf(placed.view)).toEqual(scenario.store);
      expectNoAdminMembers(placed.view);

      for (const app of [running, off]) {
        const reader = app === running ? browser : await signedIn(account, app);
        const detail = await reader.get<OrderResult & Json>(
          `/store/account/orders/${placed.number}`,
        );
        expect(detail.status, JSON.stringify(detail.body)).toBe(200);
        expect(discountFieldsOf(detail.body)).toEqual(scenario.store);
        expectNoAdminMembers(detail.body);

        const list = await reader.get<StoreOrderPage>("/store/account/orders");
        expect(list.status).toBe(200);
        const summary = list.body.items.find((item) => item.number === placed.number);
        expect(summaryFieldsOf(summary as StoreOrderSummary & Json)).toEqual(
          summaryOf(scenario.store),
        );
        expectNoAdminMembers(list.body);
      }
    });
  });

  it("a legacy order (signed discount, adjustment, no snapshot): allocations and split unavailable, discountTotal unchanged", async () => {
    const account = await newCustomer();
    const orderId = await insertOrderRow(pool, {
      customer_id: account.id,
      subtotal_amount: 1000,
      shipping_total: 100,
      discount_total: -100,
      total_amount: 1000,
    });
    orderIds.push(orderId);
    await insertItemRow(pool, orderId);
    await insertShippingRow(pool, orderId);
    await insertDiscountAdjustmentRow(pool, orderId, 100, { code: "OLDCODE", source: null });
    const number = (
      await pool.query<{ number: string }>("select number from sales_order where id = $1", [
        orderId,
      ])
    ).rows[0]?.number;

    const expected: DiscountFields = {
      items: [{ lineTotal: money(1000), discountAmount: null, paidLineTotal: null }],
      shipping: { amount: money(100), discountAmount: null, shippingPayableTotal: null },
      subtotal: money(1000),
      shippingTotal: money(100),
      discountTotal: money(-100),
      total: money(1000),
      discounts: [],
      merchandiseDiscountTotal: null,
      shippingDiscountTotal: null,
    };
    for (const app of [running, off]) {
      const browser = await signedIn(account, app);
      const detail = await browser.get<OrderResult & Json>(`/store/account/orders/${number ?? ""}`);
      expect(detail.status, JSON.stringify(detail.body)).toBe(200);
      expect(discountFieldsOf(detail.body)).toEqual(expected);
      expect(detail.body.adjustments).toContainEqual(
        expect.objectContaining({ kind: "discount", code: "OLDCODE", amount: money(-100) }),
      );
      const list = await browser.get<StoreOrderPage>("/store/account/orders");
      const summary = list.body.items.find((item) => item.number === number);
      expect(summaryFieldsOf(summary as StoreOrderSummary & Json)).toEqual(summaryOf(expected));

      const admin = await adminDetail(orderId, app);
      expect(admin.status).toBe(200);
      expect(discountFieldsOf(admin.body)).toEqual(expected);
      const adminRows = await adminList(`?customerId=${account.id}`, app);
      expect(summaryFieldsOf(adminRows.body.items[0] as Json)).toEqual(summaryOf(expected));
    }
  });

  it("list pages read snapshots in one statement: a page of one and a page of many cost the same", async () => {
    const account = await newCustomer();
    // Snapshot orders can never be deleted: they stay as inert history of a deleted customer.
    for (let index = 0; index < 3; index += 1) {
      const made = await insertDiscountedOrder(pool, { customerId: account.id });
      orderIds.push(made.orderId);
      const legacy = await insertOrderRow(pool, {
        customer_id: account.id,
        discount_total: -100,
        total_amount: 900,
      });
      await insertItemRow(pool, legacy);
      orderIds.push(legacy);
      const plain = await insertOrderRow(pool, { customer_id: account.id });
      await insertItemRow(pool, plain);
      orderIds.push(plain);
    }
    const browser = await signedIn(account);
    const page = await browser.get<StoreOrderPage>("/store/account/orders?limit=24");
    expect(page.body.items).toHaveLength(9);
    const splits = page.body.items.map((item) => {
      const fields = summaryFieldsOf(item as StoreOrderSummary & Json);
      return [fields.discountTotal.amount, fields.merchandiseDiscountTotal?.amount ?? null];
    });
    expect(splits.filter(([total, split]) => total === -100 && split === 100)).toHaveLength(3);
    expect(splits.filter(([total, split]) => total === -100 && split === null)).toHaveLength(3);
    expect(splits.filter(([total, split]) => total === 0 && split === 0)).toHaveLength(3);

    const accountOne = await countStatements(() => browser.get("/store/account/orders?limit=1"));
    const accountMany = await countStatements(() => browser.get("/store/account/orders?limit=24"));
    expect(accountOne).toBeGreaterThan(0);
    expect(accountMany).toBe(accountOne);

    const adminOne = await countStatements(() => adminList(`?customerId=${account.id}&limit=1`));
    const adminMany = await countStatements(() => adminList(`?customerId=${account.id}&limit=50`));
    expect(adminOne).toBeGreaterThan(0);
    expect(adminMany).toBe(adminOne);
    const adminPage = await adminList(`?customerId=${account.id}&limit=50`);
    expect(adminPage.body.items).toHaveLength(9);
    expect(
      adminPage.body.items.filter(
        (item) => (item as Json & { discounts: DiscountEntry[] }).discounts.length === 1,
      ),
    ).toHaveLength(3);
  });

  it("the admin view shows the source id and revision of a definition the shop no longer has", async () => {
    const account = await newCustomer();
    const sourceId = randomUUID();
    const made = await insertDiscountedOrder(pool, { customerId: account.id, sourceId });
    orderIds.push(made.orderId);
    const admin = await adminDetail(made.orderId);
    expect(admin.body).toMatchObject({
      discounts: [
        {
          source: "fixture",
          sourceId,
          revision: 1,
          code: "SPRING10",
          type: "percentage",
          merchandiseAmount: money(100),
          shippingAmount: money(0),
          totalAmount: money(100),
        },
      ],
    });
  });
});
