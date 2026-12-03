import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ProblemBody } from "../../common/problem.filter.js";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { ShippingProviderRegistry } from "../../shipping/registry/index.js";
import { startApp, type RunningApp } from "../../test/app.js";
import { createTestCustomer, deleteTestCustomers } from "../../test/customer-fixtures.js";
import { defined } from "../../test/defined.js";
import { requireTestDatabaseUrl } from "../../test/env.js";
import { FakeClock } from "../../test/fake-clock.js";
import { ensureMigrated } from "../../test/migrate.js";
import { ADDRESS } from "../../test/order-http.js";
import { ShippingMethods } from "../../test/shipping-fixtures.js";
import { Shopper } from "../../test/shopper.js";
import {
  testShippingProviders,
  type TestShippingProvider,
} from "../../test/test-shipping-provider.js";
import type { SavedAddress, SavedAddressBook } from "./saved-address.schemas.js";

const BOOK = "/store/account/addresses";
const POINT = "test-city-kyiv-point-1";
const PASSWORD = "saved-address-test-password";
const courier = (line1 = ADDRESS.line1) => ({ kind: "address", address: { ...ADDRESS, line1 } });
const branch = (pickupPointRef = POINT) => ({
  kind: "pickup_point",
  providerCode: "fake",
  pickupPointRef,
});

describe("saved addresses account API (real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const methods = new ShippingMethods(pool);
  const clock = new FakeClock(new Date("2034-08-03T08:00:00Z"));
  const ids: string[] = [];
  let running: RunningApp;
  let db: Database;
  let provider: TestShippingProvider;

  beforeAll(async () => {
    await ensureMigrated();
    running = await startApp({
      clock,
      trustProxy: 1,
      extraShippingProviders: testShippingProviders(),
    });
    db = running.app.get<Database>(DRIZZLE);
    provider = running.app.get(ShippingProviderRegistry).get("fake") as TestShippingProvider;
  });
  beforeEach(() => {
    provider.reset();
    clock.advanceMinutes(5 * 24 * 60);
  });
  afterEach(async () => {
    await methods.cleanup();
    await deleteTestCustomers(db, ids.splice(0));
  });
  afterAll(async () => {
    await running.app.close();
    await pool.end();
  });

  async function member(): Promise<Shopper> {
    const account = await createTestCustomer(db, { password: PASSWORD });
    ids.push(account.id);
    const shopper = new Shopper(running.baseUrl);
    expect(
      (await shopper.post("/store/account/login", { email: account.email, password: PASSWORD }))
        .status,
    ).toBe(200);
    return shopper;
  }

  async function add(shopper: Shopper, body: unknown): Promise<SavedAddress> {
    const result = await shopper.post<SavedAddress>(BOOK, body);
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    expect(result.headers.get("cache-control")).toBe("no-store");
    return result.body;
  }

  async function list(shopper: Shopper): Promise<SavedAddress[]> {
    const result = await shopper.get<SavedAddressBook>(BOOK);
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(result.body.limit).toBe(20);
    return result.body.items;
  }

  it("uses customer auth, CSRF, UUIDs and strict bodies, including place-only payloads", async () => {
    const guest = new Shopper(running.baseUrl);
    const path = `${BOOK}/${randomUUID()}`;
    const replies = await Promise.all([
      guest.get(BOOK),
      guest.post(BOOK, courier()),
      guest.patch(path, { isDefault: true }),
      guest.delete(path),
    ]);
    for (const reply of replies) {
      expect(reply.status).toBe(401);
      expect(reply.headers.get("cache-control")).toBe("no-store");
    }
    const shopper = await member();
    expect((await shopper.request("POST", BOOK, { body: courier(), csrf: false })).status).toBe(
      403,
    );
    expect((await shopper.request("DELETE", path, { csrf: false })).status).toBe(403);
    expect((await shopper.delete(`${BOOK}/not-a-uuid`)).status).toBe(400);
    expect((await shopper.patch(`${BOOK}/not-a-uuid`, { isDefault: true })).status).toBe(400);
    const created = await add(shopper, { ...courier(), address: { ...ADDRESS, line2: "   " } });
    expect(created.address).toEqual(ADDRESS);
    for (const body of [
      {},
      { address: ADDRESS, ...branch() },
      { address: ADDRESS, providerCode: "fake", pickupPointRef: POINT },
      { address: ADDRESS, extra: true },
      { isDefault: false },
      { providerCode: "fake" },
    ]) {
      expect((await shopper.patch(`${BOOK}/${created.id}`, body)).status).toBe(400);
    }
    expect(
      (
        await shopper.post(BOOK, {
          ...courier(),
          address: { ...ADDRESS, recipientPhone: "+380501234567" },
        })
      ).status,
    ).toBe(400);
    expect(
      (await shopper.post<ProblemBody>(BOOK, { ...courier(), address: { ...ADDRESS, city: "  " } }))
        .body.errors,
    ).toEqual([{ path: "address.city", code: "empty" }]);
  });

  it("edits only owned entries of the same kind and promotes the most recent on deleting the default", async () => {
    const shopper = await member();
    const other = await member();
    await methods.create({ kind: "pickup_point" });
    const first = await add(shopper, branch());
    const second = await add(shopper, courier("Second"));
    const recent = await add(shopper, courier("Recent"));
    const foreign = await add(other, courier("Foreign"));
    expect(first.isDefault).toBe(true);
    expect(second.isDefault).toBe(false);
    expect((await list(shopper)).map(({ id }) => id)).not.toContain(foreign.id);
    const calls = provider.calls.findPickupPoint;
    const foreignEdit = await other.patch<ProblemBody>(`${BOOK}/${first.id}`, {
      providerCode: "fake",
      pickupPointRef: "test-city-kyiv-point-2",
    });
    expect(foreignEdit.status).toBe(404);
    expect(foreignEdit.body.code).toBe("not_found");
    expect((await other.delete(`${BOOK}/${first.id}`)).status).toBe(404);
    expect(provider.calls.findPickupPoint).toBe(calls);
    expect(
      (await shopper.patch(`${BOOK}/${second.id}`, { providerCode: "fake", pickupPointRef: POINT }))
        .status,
    ).toBe(400);
    await pool.query(
      "update customer_address set last_used_at = '2020-01-01T00:00:00Z' where id = $1",
      [first.id],
    );
    const edited = await shopper.patch<SavedAddress>(`${BOOK}/${second.id}`, {
      address: { ...ADDRESS, line1: "Edited" },
      isDefault: true,
    });
    expect(edited.body).toMatchObject({
      id: second.id,
      isDefault: true,
      address: { line1: "Edited" },
    });
    expect((await list(shopper)).map(({ id, isDefault }) => [id, isDefault])).toEqual([
      [second.id, true],
      [recent.id, false],
      [first.id, false],
    ]);
    const removed = await shopper.delete(`${BOOK}/${second.id}`);
    expect(removed.status).toBe(204);
    expect((await list(shopper))[0]).toMatchObject({ id: recent.id, isDefault: true });
  });

  it("checks duplicates before the 20-entry limit, including on edit", async () => {
    const shopper = await member();
    const first = await add(shopper, courier("Place 0"));
    const second = await add(shopper, courier("Place 1"));
    for (let index = 2; index < 19; index += 1)
      await add(shopper, courier(`Place ${String(index)}`));
    expect(await list(shopper)).toHaveLength(19);
    await add(shopper, courier("Place 19"));
    const limited = await shopper.post<ProblemBody>(BOOK, courier("Place 20"));
    expect(limited.status).toBe(409);
    expect(limited.body.code).toBe("saved_address_limit");
    for (const duplicate of [
      await shopper.post<ProblemBody>(BOOK, courier(" PLACE   0 ")),
      await shopper.patch<ProblemBody>(`${BOOK}/${second.id}`, {
        address: { ...ADDRESS, line1: "Place 0" },
      }),
    ]) {
      expect(duplicate.status).toBe(409);
      expect(duplicate.body).toMatchObject({
        code: "saved_address_duplicate",
        existingId: first.id,
      });
    }
    expect(await list(shopper)).toHaveLength(20);
  });

  it("lists only loaded providers of active pickup methods and resolves point data with explicit outcomes", async () => {
    const shopper = await member();
    const method = await methods.create({
      kind: "pickup_point",
      title: { uk: "Відділення", en: "Branch" },
    });
    await methods.create({ kind: "pickup_point", providerCode: "unloaded" });
    await methods.create({ kind: "pickup_point", isActive: false });
    expect((await shopper.get<SavedAddressBook>(`${BOOK}?locale=en`)).body.pickupProviders).toEqual(
      [{ code: "fake", title: "Branch" }],
    );
    const notOffered = await shopper.post<ProblemBody>(BOOK, {
      ...branch(),
      providerCode: "unloaded",
    });
    expect(notOffered.status).toBe(400);
    expect(notOffered.body.code).toBe("shipping_provider_not_offered");
    const unknown = await shopper.post<ProblemBody>(BOOK, branch("missing"));
    expect(unknown.status).toBe(400);
    expect(unknown.body.errors).toEqual([{ path: "pickupPointRef", code: "unknown_pickup_point" }]);
    provider.failLookup("findPickupPoint");
    const unavailable = await shopper.post<ProblemBody>(BOOK, branch());
    expect(unavailable.status).toBe(503);
    expect(unavailable.body.code).toBe("shipping_provider_unavailable");
    await add(shopper, courier());
    const saved = await add(shopper, branch());
    expect(saved).toMatchObject({
      kind: "pickup_point",
      address: null,
      pickupPoint: {
        providerCode: "fake",
        providerRef: POINT,
        cityRef: "test-city-kyiv",
        cityName: "Київ",
        countryCode: "UA",
      },
    });
    await methods.update(method.id, { isActive: false });
    const calls = provider.calls.findPickupPoint;
    expect(
      (await shopper.patch<SavedAddress>(`${BOOK}/${saved.id}`, { isDefault: true })).body
        .isDefault,
    ).toBe(true);
    expect(provider.calls.findPickupPoint).toBe(calls);
  });

  it("lists the distinct countries of active courier methods without a cart", async () => {
    const shopper = await member();
    expect((await shopper.get<SavedAddressBook>(BOOK)).body.courierCountries).toEqual([]);
    await methods.create({ kind: "address", countryCodes: ["PL", "DE"] });
    await methods.create({ kind: "address", countryCodes: ["DE", "CZ"] });
    await methods.create({ kind: "address", countryCodes: ["UA"], isActive: false });
    await methods.create({ kind: "store_pickup", countryCodes: ["AT"] });
    await methods.create({ kind: "pickup_point", countryCodes: ["UA"] });
    const result = await shopper.get<SavedAddressBook>(BOOK);
    expect(result.status).toBe(200);
    expect(result.body.courierCountries).toEqual(["CZ", "DE", "PL"]);
    const address = { countryCode: "PL", city: "Warszawa", line1: "1 Testowa" };
    expect(await add(shopper, { kind: "address", address })).toMatchObject({ address });
  });

  it("rejects a Unicode caseless duplicate without rewriting the saved street", async () => {
    const shopper = await member();
    const address = { countryCode: "DE", city: "Berlin", line1: "Hauptstraße 1" };
    const saved = await add(shopper, { kind: "address", address });
    const duplicate = await shopper.post<ProblemBody>(BOOK, {
      kind: "address",
      address: { ...address, line1: "HAUPTSTRASSE 1" },
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body).toMatchObject({ code: "saved_address_duplicate", existingId: saved.id });
    expect(await list(shopper)).toEqual([expect.objectContaining({ id: saved.id, address })]);
  });

  async function race<A, B>(
    shopper: Shopper,
    left: () => Promise<A>,
    right: () => Promise<B>,
  ): Promise<[A, B]> {
    const own = await shopper.get<{ customer: { id: string } }>("/store/account/me");
    expect(own.status).toBe(200);
    const lock = await pool.connect();
    let pending: Promise<[A, B]> | undefined;
    try {
      await lock.query("begin");
      await lock.query("select id from customer where id = $1 for no key update", [
        own.body.customer.id,
      ]);
      pending = Promise.all([left(), right()]);
      // Hold the first lock until both requests on independent pool connections are waiting for it.
      for (let attempt = 0; attempt < 120; attempt += 1) {
        const { rows } = await pool.query<{ count: number }>(
          `select count(*)::int from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock'
             and query like '%from "customer"%for no key update%'`,
        );
        if (defined(rows[0]).count >= 2) break;
        if (attempt === 119)
          throw new Error("Address writes did not both wait on the customer lock");
        await delay(25);
      }
    } finally {
      try {
        await lock.query("rollback");
        if (pending !== undefined) await pending;
      } finally {
        lock.release();
      }
    }
    return defined(pending);
  }

  it("serializes concurrent first inserts and concurrent set-default writes", async () => {
    const shopper = await member();
    const [first, second] = await race(
      shopper,
      () => add(shopper, courier("One")),
      () => add(shopper, courier("Two")),
    );
    expect((await list(shopper)).filter(({ isDefault }) => isDefault)).toHaveLength(1);
    const setDefault = ({ id }: SavedAddress) =>
      shopper.patch(`${BOOK}/${id}`, { isDefault: true });
    const results = await race(
      shopper,
      () => setDefault(first),
      () => setDefault(second),
    );
    expect(results.map(({ status }) => status)).toEqual([200, 200]);
    expect((await list(shopper)).filter(({ isDefault }) => isDefault)).toHaveLength(1);
  });

  it("shares one 30-write budget across IPs, but not across customers on the same IP", async () => {
    const shopper = await member();
    const other = await member();
    const created = await add(shopper, courier());
    const path = `${BOOK}/${created.id}`;
    for (let index = 0; index < 29; index += 1) {
      const result = await shopper.request("PATCH", path, {
        body: { isDefault: true },
        headers: { "x-forwarded-for": "192.0.2.1" },
      });
      expect(result.status).toBe(200);
    }
    const refused = await shopper.request("DELETE", path, {
      headers: { "x-forwarded-for": "192.0.2.2" },
    });
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("600");
    expect(refused.headers.get("cache-control")).toBe("no-store");
    expect(
      (
        await other.request("POST", BOOK, {
          body: courier(),
          headers: { "x-forwarded-for": "192.0.2.1" },
        })
      ).status,
    ).toBe(201);
  });
});
