import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SavedAddress,
  SavedAddressBook,
} from "../customers/addresses/saved-address.schemas.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { ShippingProviderRegistry } from "../shipping/registry/index.js";
import { startApp, type RunningApp } from "../test/app.js";
import { CartCatalog } from "../test/cart-fixtures.js";
import { createTestCustomer, deleteTestCustomers } from "../test/customer-fixtures.js";
import { defined } from "../test/defined.js";
import { requireTestDatabaseUrl } from "../test/env.js";
import { FakeClock } from "../test/fake-clock.js";
import { ensureMigrated } from "../test/migrate.js";
import { PlacedOrders } from "../test/order-fixtures.js";
import { ADDRESS, checkoutAs, checkoutBody } from "../test/order-http.js";
import { captureLogs, expectNoActiveMethods, ShippingMethods } from "../test/shipping-fixtures.js";
import { Shopper } from "../test/shopper.js";
import {
  testShippingProviders,
  type TestShippingProvider,
} from "../test/test-shipping-provider.js";
import { OrdersService } from "./orders.service.js";

const BOOK = "/store/account/addresses";
const POINT = "test-city-kyiv-point-1";
const PASSWORD = "checkout-save-test-password";

describe("saving a delivery place during checkout (real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const catalog = new CartCatalog(pool);
  const methods = new ShippingMethods(pool);
  const orders = new PlacedOrders(pool);
  const clock = new FakeClock(new Date("2034-08-03T08:00:00Z"));
  const ids: string[] = [];
  let running: RunningApp;
  let db: Database;
  let provider: TestShippingProvider;
  let account: { id: string; email: string };
  let member: Shopper;

  beforeAll(async () => {
    await ensureMigrated();
    running = await startApp({
      clock,
      extraShippingProviders: testShippingProviders(),
      rateLimits: { checkout: { maxAttempts: 100, windowMinutes: 10 } },
    });
    db = running.app.get<Database>(DRIZZLE);
    provider = running.app.get(ShippingProviderRegistry).get("fake") as TestShippingProvider;
    await catalog.init();
  });
  beforeEach(async () => {
    await expectNoActiveMethods(pool);
    clock.advanceMinutes(5 * 24 * 60);
    provider.reset();
    account = await createTestCustomer(db, { password: PASSWORD });
    ids.push(account.id);
    member = new Shopper(running.baseUrl);
    expect(
      (await member.post("/store/account/login", { email: account.email, password: PASSWORD }))
        .status,
    ).toBe(200);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await orders.cleanup();
    await methods.cleanup();
    await deleteTestCustomers(db, ids.splice(0));
  });
  afterAll(async () => {
    await running.app.close();
    await catalog.cleanup();
    await pool.end();
  });

  async function cartFor(shopper = member, digital = false): Promise<void> {
    const { variantId } = await catalog.simple({ price: 2500, digital });
    expect((await shopper.post("/store/cart/items", { variantId, quantity: 1 })).status).toBe(200);
  }

  async function place(
    body: Record<string, unknown> = checkoutBody(2500, { saveAddress: true }),
    key = randomUUID(),
    shopper = member,
  ) {
    const result = await checkoutAs(shopper, body, key);
    if (result.status === 201) orders.track(defined(result.body.order).number);
    return result;
  }

  async function book(): Promise<SavedAddress[]> {
    const result = await member.get<SavedAddressBook>(BOOK);
    expect(result.status).toBe(200);
    return result.body.items;
  }

  async function seedAddress(line1 = ADDRESS.line1): Promise<SavedAddress> {
    const result = await member.post<SavedAddress>(BOOK, {
      kind: "address",
      address: { ...ADDRESS, line1 },
    });
    expect(result.status).toBe(201);
    return result.body;
  }

  it.each(["courier", "legacy"] as const)(
    "saves place fields only for %s physical checkout",
    async (mode) => {
      const method = mode === "courier" ? await methods.create() : undefined;
      await cartFor();
      const result = await place(
        checkoutBody(method === undefined ? 2500 : 3000, {
          saveAddress: true,
          shippingAddress: {
            ...ADDRESS,
            recipientFirstName: "Recipient",
            recipientPhone: "+380501234567",
          },
          ...(method === undefined ? {} : { shipping: { methodCode: method.code } }),
        }),
      );
      expect(result.status, JSON.stringify(result.body)).toBe(201);
      expect(result.body.order?.shippingAddress).toMatchObject({ recipientFirstName: "Recipient" });
      expect(await book()).toEqual([
        expect.objectContaining({
          kind: "address",
          isDefault: true,
          address: ADDRESS,
          pickupPoint: null,
        }),
      ]);
    },
  );

  it("saves the resolved pickup point used by the order and includes its country", async () => {
    const method = await methods.create({ kind: "pickup_point" });
    await cartFor();
    const result = await place(
      checkoutBody(3000, {
        saveAddress: true,
        shippingAddress: undefined,
        shipping: { methodCode: method.code, pickupPointRef: POINT },
      }),
    );
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    const destination = defined(result.body.order?.shipping?.destination);
    expect(destination.providerRef).toBe(POINT);
    expect(await book()).toEqual([
      expect.objectContaining({
        kind: "pickup_point",
        isDefault: true,
        address: null,
        pickupPoint: { ...destination, countryCode: "UA", providerCode: "fake" },
      }),
    ]);
  });

  it("refreshes a renamed pickup point without adding a new entry or moving the default", async () => {
    const defaultAddress = await seedAddress();
    const method = await methods.create({ kind: "pickup_point" });
    const body = checkoutBody(3000, {
      saveAddress: true,
      shippingAddress: undefined,
      shipping: { methodCode: method.code, pickupPointRef: POINT },
    });
    await cartFor();
    expect((await place(body)).status).toBe(201);
    const original = defined((await book()).find(({ kind }) => kind === "pickup_point"));
    provider.points = provider.points.map((point) =>
      point.ref === POINT ? { ...point, description: "Renamed branch" } : point,
    );
    clock.advanceMinutes(13 * 60);
    await cartFor();
    expect((await place(body)).status).toBe(201);
    const refreshed = await book();
    expect(refreshed).toHaveLength(2);
    expect(refreshed[0]).toMatchObject({ id: defaultAddress.id, isDefault: true });
    expect(refreshed[1]).toMatchObject({
      id: original.id,
      isDefault: false,
      pickupPoint: { description: "Renamed branch" },
    });
  });

  it("does not save a signed-in delivery unless the customer opts in", async () => {
    await cartFor();
    expect((await place(checkoutBody(2500))).status).toBe(201);
    expect(await book()).toEqual([]);
  });

  it.each(["digital", "store_pickup", "guest"] as const)("does not save for %s", async (mode) => {
    const guest = new Shopper(running.baseUrl);
    const shopper = mode === "guest" ? guest : member;
    const method =
      mode === "store_pickup"
        ? await methods.create({ kind: "store_pickup", pricing: { type: "flat", amount: 0 } })
        : undefined;
    await cartFor(shopper, mode === "digital");
    const count = await pool.query("select id from customer_address");
    const key = randomUUID();
    const body = checkoutBody(2500, {
      email: account.email,
      saveAddress: true,
      ...(method === undefined
        ? {}
        : { shippingAddress: undefined, shipping: { methodCode: method.code } }),
    });
    const first = await place(body, key, shopper);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(await book()).toEqual([]);
    expect((await pool.query("select id from customer_address")).rowCount).toBe(count.rowCount);
    if (mode === "guest") {
      const replay = await place({ ...body, saveAddress: false }, key, shopper);
      expect(replay.status).toBe(200);
      expect(replay.body).toEqual(first.body);
    }
  });

  it("touches a duplicate even at the limit, but a novel address does not block the order", async () => {
    const old = await seedAddress();
    for (let index = 1; index < 20; index += 1) await seedAddress(`Number ${String(index)}`);
    await pool.query(
      "update customer_address set last_used_at = '2020-01-01T00:00:00Z' where id = $1",
      [old.id],
    );
    await cartFor();
    expect((await place()).status).toBe(201);
    const touched = await book();
    expect(touched).toHaveLength(20);
    const entry = defined(touched.find(({ id }) => id === old.id));
    expect(entry.isDefault).toBe(true);
    expect(Date.parse(entry.lastUsedAt)).toBeGreaterThan(Date.parse("2020-01-01T00:00:00Z"));

    await cartFor();
    const result = await place(
      checkoutBody(2500, {
        saveAddress: true,
        shippingAddress: { ...ADDRESS, line1: "A new place" },
      }),
    );
    expect(result.status).toBe(201);
    expect(await book()).toEqual(touched);
  });

  it("replays after deletion without saving again, and rejects an authenticated toggle on the same key", async () => {
    await cartFor();
    const key = randomUUID();
    const body = checkoutBody(2500, { saveAddress: true });
    const first = await place(body, key);
    expect(first.status).toBe(201);
    const remembered = defined((await book())[0]);
    expect((await member.delete(`${BOOK}/${remembered.id}`)).status).toBe(204);
    const replay = await place(body, key);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(first.body);
    expect(await book()).toEqual([]);
    const toggled = await place({ ...body, saveAddress: false }, key);
    expect(toggled.status).toBe(409);
    expect(toggled.body.code).toBe("idempotency_key_reused");
  });

  it("rolls back the address and order on a later placement failure", async () => {
    await cartFor();
    const key = randomUUID();
    const writer = running.app.get(OrdersService);
    let savedBeforeFailure: number | undefined;
    const fault = vi.spyOn(writer, "recordPlacement").mockImplementationOnce(async (tx) => {
      const saved = await tx.execute<{ count: number }>(
        sql`select count(*)::int as count from customer_address where customer_id = ${account.id}`,
      );
      savedBeforeFailure = saved.rows[0]?.count;
      throw new Error("Forced placement failure after the address save");
    });
    try {
      expect((await place(checkoutBody(2500, { saveAddress: true }), key)).status).toBe(500);
      expect(fault).toHaveBeenCalledOnce();
      expect(savedBeforeFailure).toBe(1);
      expect(await book()).toEqual([]);
      expect(
        (await pool.query("select id from sales_order where idempotency_key = $1", [key])).rowCount,
      ).toBe(0);
    } finally {
      fault.mockRestore();
    }
    expect((await place(checkoutBody(2500, { saveAddress: true }), key)).status).toBe(201);
    expect(await book()).toHaveLength(1);
  });

  it.each(["CRUD", "erasure"] as const)(
    "serializes checkout against %s without a deadlock or a lock upgrade",
    async (operation) => {
      const address = await seedAddress();
      await cartFor();
      const lock = await pool.connect();
      const logs = captureLogs();
      let pending: ReturnType<typeof place> | undefined;
      let competing: ReturnType<Shopper["request"]> | undefined;
      try {
        const backend = defined(
          (await lock.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0],
        ).pid;
        await lock.query("begin");
        // Checkout locks the customer and reaches the duplicate touch, which this separate connection blocks.
        await lock.query("select id from customer_address where id = $1 for update", [address.id]);
        pending = place();
        const checkoutPid = await blockedBy(backend);
        competing =
          operation === "CRUD"
            ? member.post(BOOK, {
                kind: "address",
                address: { ...ADDRESS, line1: "Another place" },
              })
            : member.post("/store/account/delete", { password: PASSWORD, confirm: true });
        await blockedBy(checkoutPid);
      } finally {
        try {
          await lock.query("rollback");
          if (pending !== undefined && competing !== undefined) {
            const [placed, changed] = await Promise.all([pending, competing]);
            expect(placed.status, JSON.stringify(placed.body)).toBe(201);
            if (operation === "CRUD") {
              expect(changed.status, JSON.stringify(changed.body)).toBe(201);
              expect((await book()).map(({ isDefault }) => isDefault)).toEqual([true, false]);
            } else {
              expect(changed.status, JSON.stringify(changed.body)).toBe(409);
              expect(changed.body).toMatchObject({ rule: "erasure_blocked" });
              expect(await book()).toHaveLength(1);
            }
            expect(logs.text()).not.toMatch(/deadlock/i);
          } else if (pending !== undefined) {
            await pending;
          }
        } finally {
          lock.release();
          logs.stop();
        }
      }
    },
    15_000,
  );

  async function blockedBy(blocker: number): Promise<number> {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const { rows } = await pool.query<{ pid: number }>(
        "select pid from pg_stat_activity where datname = current_database() and $1 = any(pg_blocking_pids(pid))",
        [blocker],
      );
      if (rows[0] !== undefined) return rows[0].pid;
      await delay(25);
    }
    throw new Error("Expected a second Postgres connection to be waiting on a lock");
  }
});
