import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { inspect } from "node:util";
import type { AdminRole, CodShippingRoute } from "@fluxkit/core";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProblemBody } from "../common/problem.filter.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import * as bankProfileRuntime from "../integrations/cod-bank-profile-runtime.js";
import type { ProviderSettingsResponse } from "../shipping/admin/shipping-providers.schemas.js";
import { createTestAdminUser } from "../test/admin-user-fixtures.js";
import { startApp, type RunningApp } from "../test/app.js";
import { loginCookie } from "../test/auth-http.js";
import { CartCatalog } from "../test/cart-fixtures.js";
import type { PaymentMethodsAnswer } from "../test/checkout-cod-world.js";
import { http } from "../test/http.js";
import { migrateForward } from "../test/migrate.js";
import { checkoutAs, checkoutBody, orderRow } from "../test/order-http.js";
import { requireEnv } from "../test/env.js";
import { createScratchDatabase, type ScratchDatabase } from "../test/scratch-database.js";
import { PARCEL, TEST_POINT_REF, type CreateAnswer } from "../test/shipment-world.js";
import { captureLogs, ShippingMethods, type TestMethod } from "../test/shipping-fixtures.js";
import { Shopper } from "../test/shopper.js";
import {
  NOVA_POST_TEST_PROVIDER_CODE as CARRIER,
  TEST_PROVIDER_CODE,
  testShippingProviders,
  type TestShippingProvider,
} from "../test/test-shipping-provider.js";
import { ShippingProviderRegistry } from "../shipping/registry/index.js";

const FIRST = {
  contractNumber: "synthetic_cod_profile_first",
  merchantTaxId: "0000000137",
  iban: "UA890000000000000000000000000",
  currency: "UAH",
} as const;
const SECOND = {
  contractNumber: "synthetic_cod_profile_second",
  merchantTaxId: "00000138",
  iban: "UA13000000000000000000000000A",
  currency: "UAH",
} as const;
const PASSWORD = "synthetic-cod-operator-password";
type Profile = typeof FIRST | typeof SECOND;
type Attention = { blockedProfiles: { orderId: string; orderNumber: string; reason: string }[] };
type PinRecord = {
  cod_bank_profile_version_id: string | null;
  cod_amount: string;
  cod_currency: string;
  status: string;
  operation: string | null;
  operation_token: string | null;
};

describe("profile-backed COD via the real checkout and shipment routes (Postgres)", () => {
  let fixtureDir: string | undefined;
  let scratch: ScratchDatabase;
  let pool: pg.Pool;
  let enabled: RunningApp;
  let draining: RunningApp;
  let gated: RunningApp;
  let catalog: CartCatalog;
  let method: TestMethod;
  let fakeMethod: TestMethod;
  let ownerCookie: string;
  let staffCookie: string;
  let profilePath: string;
  // Each case registers what it acquired as soon as it has it, so a failed setup still cleans up its own resources.
  let cleanups: (() => Promise<unknown>)[] = [];

  function carrier(app: RunningApp, code = CARRIER) {
    const port = app.app.get(ShippingProviderRegistry).get(code);
    if (port === undefined) throw new Error("Missing test shipping port");
    return port as TestShippingProvider;
  }

  // Profile history is immutable, so the missing and first-save scenarios need fresh databases.
  beforeEach(async () => {
    cleanups = [];
    const dir = await createManifestFixture();
    fixtureDir = dir;
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const database = await createScratchDatabase("fluxkit_cod_pin");
    scratch = database;
    cleanups.push(() => database.drop());
    await migrateForward(scratch.url);
    const casePool = new pg.Pool({ connectionString: scratch.url });
    pool = casePool;
    cleanups.push(() => casePool.end());
    catalog = new CartCatalog(pool);
    await catalog.init();
    // These apps use real store/admin services and DB locks with a test-only carrier boundary.
    const options = {
      databaseUrl: scratch.url,
      adminAuthenticator: "production-default" as const,
      // Owner step-up and its rate limits need Redis; a unique prefix keeps runs independent.
      redisUrl: requireEnv("REDIS_URL"),
      rateLimitKeyPrefix: `cod-pin-${randomUUID()}`,
      rateLimits: { checkout: { maxAttempts: 1_000, windowMinutes: 10 } },
      extraShippingProviders: testShippingProviders({ novaPost: true }),
      // The owner profile API needs an installed carrier manifest, not an enabled managed client.
      integrationProvidersDir: fixtureDir,
    };
    const track = (app: RunningApp) => {
      cleanups.push(() => app.app.close());
      return app;
    };
    enabled = track(
      await startApp({
        ...options,
        stubOnlyCodCarrierCodes: [],
        cashOnDelivery: { enabled: true, maxAmount: 10_000 },
      }),
    );
    draining = track(await startApp({ ...options, stubOnlyCodCarrierCodes: [] }));
    gated = track(await startApp(options));
    for (const app of [enabled, draining, gated]) {
      carrier(app).cashOnDelivery = Object.freeze({
        currencies: Object.freeze(["UAH"]),
        requiresBankProfile: true,
        maxAmountMinor: 50_000,
        acceptsRoute: (route: CodShippingRoute) =>
          route.countryCode === "UA" &&
          route.pointKind === "branch" &&
          route.pickupPointRef === TEST_POINT_REF &&
          route.service === null,
      });
    }
    const methods = new ShippingMethods(pool);
    method = await methods.create({
      kind: "pickup_point",
      providerCode: CARRIER,
      codEnabled: true,
    });
    fakeMethod = await methods.create({
      kind: "pickup_point",
      providerCode: TEST_PROVIDER_CODE,
      codEnabled: true,
    });
    const db = enabled.app.get<Database>(DRIZZLE);
    const signIn = async (role: AdminRole) => {
      const user = await createTestAdminUser(db, { role, password: PASSWORD });
      return loginCookie(enabled.baseUrl, user.email, PASSWORD);
    };
    ownerCookie = await signIn("owner");
    staffCookie = await signIn("manager");
    const integrations = await http<{ items: { id: string; providerCode: string }[] }>(
      enabled.baseUrl,
      "GET",
      "/admin/integrations",
      { headers: { cookie: ownerCookie } },
    );
    expect(integrations.status).toBe(200);
    const id = integrations.body.items.find((entry) => entry.providerCode === CARRIER)?.id;
    if (id === undefined) throw new Error("Missing integration fixture");
    profilePath = `/admin/integrations/${id}/cod-bank-profile`;
  });

  afterEach(async () => {
    // Reverse order: apps before their pool, the pool before its database. Every step runs; failures are reported together.
    const failures: unknown[] = [];
    for (const cleanup of cleanups.reverse()) {
      try {
        await cleanup();
      } catch (error) {
        failures.push(error);
      }
    }
    cleanups = [];
    if (failures.length > 0) throw new AggregateError(failures, "Scenario cleanup failed");
  });

  const shipping = (selected: TestMethod = method) => ({
    methodCode: selected.code,
    pickupPointRef: TEST_POINT_REF,
  });

  async function cart() {
    const { variantId } = await catalog.simple({ price: 3_145, trackInventory: true, onHand: 5 });
    const shopper = new Shopper(enabled.baseUrl);
    expect((await shopper.post("/store/cart/items", { variantId, quantity: 1 })).status).toBe(200);
    return shopper;
  }

  function checkoutRequest(selected: TestMethod = method) {
    return checkoutBody(3_645, {
      email: `buyer-${randomUUID()}@example.test`,
      paymentMethod: "cod",
      shipping: shipping(selected),
      shippingAddress: undefined,
    });
  }

  async function place(shopper: Shopper, body = checkoutRequest(), key = randomUUID()) {
    const result = await checkoutAs(shopper, body, key);
    expect(result.status).toBe(201);
    const row = await orderRow(pool, result.body.order?.number ?? "");
    return { result, row };
  }

  async function save(profile: Profile, expectedVersion: number) {
    const result = await http<{ profile: { id: string; version: number } }>(
      enabled.baseUrl,
      "PUT",
      profilePath,
      {
        headers: { cookie: ownerCookie },
        body: { ...profile, expectedVersion, currentPassword: PASSWORD },
      },
    );
    expect(result.status).toBe(200);
    expect(result.body.profile.version).toBe(expectedVersion + 1);
    return result.body.profile.id;
  }

  async function readPin(id: string) {
    const { rows } = await pool.query<{ cod_bank_profile_version_id: string | null }>(
      "select cod_bank_profile_version_id from sales_order where id = $1",
      [id],
    );
    return rows[0]?.cod_bank_profile_version_id;
  }

  async function shipments(id: string) {
    const { rows } = await pool.query<PinRecord>(
      "select cod_bank_profile_version_id, cod_amount, cod_currency, status, operation, operation_token from shipment where order_id = $1",
      [id],
    );
    return rows;
  }

  async function holds(id: string) {
    const { rows } = await pool.query<{ expiry_held: boolean }>(
      `select r.expiry_held from reservation r join order_item_reservation l on l.reservation_id = r.id
        join order_item i on i.id = l.order_item_id where i.order_id = $1`,
      [id],
    );
    return rows.map(({ expiry_held }) => expiry_held);
  }

  const staff = <T>(method: "GET" | "POST", path: string, body?: unknown) =>
    http<T>(draining.baseUrl, method, path, { headers: { cookie: staffCookie }, body });

  it("reports missing in discovery and placement, then pins v1 and drains with v1 after rotation", async () => {
    const shopper = await cart();
    const cache = await shopper.get(
      `/store/shipping/providers/${CARRIER}/pickup-points?cityRef=test-city-kyiv`,
    );
    expect(cache.status).toBe(200);
    const discover = () =>
      shopper.post<PaymentMethodsAnswer>("/store/checkout/payment-methods", {
        shipping: shipping(),
      });
    const missing = await discover();
    expect(missing.body).toEqual({
      methods: [],
      manualFallback: false,
      reasons: [{ code: "cod", reason: "cod_profile_missing" }],
    });
    const body = checkoutRequest();
    const refusedKey = randomUUID();
    const refused = await checkoutAs(shopper, body, refusedKey);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "rule_violation", rule: "cod_profile_missing" });
    expect(
      (await pool.query("select id from sales_order where idempotency_key = $1", [refusedKey]))
        .rowCount,
    ).toBe(0);
    const firstPin = await save(FIRST, 0);
    const ready = await discover();
    expect(ready.body.methods).toMatchObject([{ code: "cod" }]);

    const key = randomUUID();
    const { result, row } = await place(shopper, body, key);
    expect(await readPin(row.id)).toBe(firstPin);
    const secondPin = await save(SECOND, 1);
    const replayShopper = new Shopper(draining.baseUrl);
    const cookie = shopper.cookie("fluxkit_cart");
    if (cookie === undefined) throw new Error("Missing cart for replay");
    replayShopper.setCookie("fluxkit_cart", cookie);
    const replay = await checkoutAs(replayShopper, body, key);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(result.body);
    expect(await readPin(row.id)).toBe(firstPin);

    const port = carrier(draining);
    const realCreate = port.createWaybill.bind(port);
    let observed:
      | { pin: PinRecord | undefined; held: boolean[]; payout: unknown; declared: number }
      | undefined;
    const boundary = vi.spyOn(port, "createWaybill").mockImplementation(async (request, signal) => {
      observed = {
        pin: (await shipments(row.id))[0],
        held: await holds(row.id),
        payout: request.cod?.readBankProfile?.(),
        declared: request.declaredValue.amount,
      };
      return realCreate(request, signal);
    });
    const restrictedRead = vi.spyOn(bankProfileRuntime, "resolvePinnedCodBankProfile");
    const logs = captureLogs((arg) => inspect(arg, { depth: null, maxStringLength: null }));
    try {
      const label = await staff<CreateAnswer>("POST", `/admin/orders/${row.id}/shipments`, {
        ...PARCEL,
        declaredValue: { amount: 2_107, currency: "UAH" },
      });
      expect(label.status).toBe(201);
      expect(label.body.shipment.status).toBe("created");
      expect(restrictedRead).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        firstPin,
        CARRIER,
        "UAH",
      );
      expect(observed).toMatchObject({
        pin: {
          cod_bank_profile_version_id: firstPin,
          cod_amount: "3645",
          cod_currency: "UAH",
          status: "pending",
          operation: "create",
          operation_token: expect.any(String),
        },
        held: [true],
        payout: FIRST,
        declared: 2_107,
      });
      expect((await shipments(row.id))[0]?.cod_bank_profile_version_id).toBe(firstPin);
      const detail = await staff("GET", `/admin/orders/${row.id}`);
      const list = await staff("GET", `/admin/orders/${row.id}/shipments`);
      const attention = await staff<Attention>("GET", "/admin/cod-attention");
      const ownerRoute = await staff("GET", profilePath);
      const settings = await staff<ProviderSettingsResponse>(
        "GET",
        `/admin/shipping/providers/${CARRIER}/settings`,
      );
      expect(settings.status).toBe(200);
      expect(settings.body.codBankProfile).toEqual({ status: "ready", versionId: secondPin });
      const next = await place(await cart());
      expect(await readPin(next.row.id)).toBe(secondPin);
      expect([detail.status, list.status, attention.status, ownerRoute.status]).toEqual([
        200, 200, 200, 403,
      ]);
      const output = [
        JSON.stringify([
          cache.body,
          missing.body,
          refused.body,
          ready.body,
          result.body,
          replay.body,
          next.result.body,
          label.body,
          detail.body,
          list.body,
          attention.body,
          ownerRoute.body,
        ]),
        logs.text(),
      ].join("\n");
      const unredacted = `${output}\n${JSON.stringify(settings.body)}`;
      for (const value of [...sensitiveValues(FIRST), ...sensitiveValues(SECOND)]) {
        expect(unredacted.includes(value)).toBe(false);
      }
      // Only this one version ID is public to shipping staff. Check both pins everywhere else.
      const settingsWithoutVersionId = {
        ...settings.body,
        codBankProfile: { ...settings.body.codBankProfile, versionId: undefined },
      };
      const withoutReadinessId = `${output}\n${JSON.stringify(settingsWithoutVersionId)}`;
      for (const pin of [firstPin, secondPin]) expect(withoutReadinessId.includes(pin)).toBe(false);
    } finally {
      logs.stop();
      restrictedRead.mockRestore();
      boundary.mockRestore();
    }
  });

  it("refuses a valid pin at the closed S1 gate without a restricted read, claim, hold or carrier call", async () => {
    const pin = await save(FIRST, 0);
    const { row } = await place(await cart());
    expect(await readPin(row.id)).toBe(pin);

    const restrictedRead = vi.spyOn(bankProfileRuntime, "resolvePinnedCodBankProfile");
    try {
      const blocked = await http<ProblemBody>(
        gated.baseUrl,
        "POST",
        `/admin/orders/${row.id}/shipments`,
        { headers: { cookie: staffCookie }, body: PARCEL },
      );
      expect(blocked.status).toBe(409);
      expect(blocked.body).toMatchObject({ rule: "carrier_no_cod" });
      expect(restrictedRead).not.toHaveBeenCalled();
      expect(Object.values(carrier(gated).calls).every((count) => count === 0)).toBe(true);
      expect(await shipments(row.id)).toEqual([]);
      expect(await holds(row.id)).toEqual([false]);
      for (const value of [...sensitiveValues(FIRST), pin]) {
        expect(JSON.stringify(blocked.body).includes(value)).toBe(false);
      }
    } finally {
      restrictedRead.mockRestore();
    }
  });

  it("uses the committed version after waiting on the same parent row as an owner save", async () => {
    const shopper = await cart();
    const saver = await pool.connect();
    let pending: ReturnType<typeof checkoutAs> | undefined;
    try {
      await saver.query("begin");
      const held = await saver.query<{ pid: number }>(
        "select pg_backend_pid() as pid from integration where kind = 'shipping' and provider_code = $1 for update",
        [CARRIER],
      );
      const pid = held.rows[0]?.pid;
      expect(pid).toBeTypeOf("number");
      const { rows } = await saver.query<{ id: string }>(
        `insert into cod_bank_profile_version(provider_code, version, contract_number, merchant_tax_id, iban, currency)
         select $1, coalesce(max(version), 0) + 1, $2, $3, $4, 'UAH'
         from cod_bank_profile_version where provider_code = $1 returning id`,
        [CARRIER, SECOND.contractNumber, SECOND.merchantTaxId, SECOND.iban],
      );
      pending = checkoutAs(shopper, checkoutRequest());
      await waitingOn(pid, "%for share%");
      await saver.query("commit");
      const result = await pending;
      expect(result.status).toBe(201);
      expect(await readPin((await orderRow(pool, result.body.order?.number ?? "")).id)).toBe(
        rows[0]?.id,
      );
    } finally {
      await saver.query("rollback");
      saver.release();
      await Promise.allSettled([pending]);
    }
  });

  it("keeps the previous pin when checkout holds the parent lock first", async () => {
    const { rows } = await pool.query<{ id: string; version: number }>(
      "select id, version from cod_bank_profile_version where provider_code = $1 order by version desc limit 1",
      [CARRIER],
    );
    const current = rows[0] ?? { id: await save(FIRST, 0), version: 1 };
    const shopper = await cart();
    const methodLock = await pool.connect();
    let placement: ReturnType<typeof checkoutAs> | undefined;
    let rotation: ReturnType<typeof save> | undefined;
    try {
      await methodLock.query("begin");
      const held = await methodLock.query<{ pid: number }>(
        "select pg_backend_pid() as pid from shipping_method where id = $1 for update",
        [method.id],
      );
      placement = checkoutAs(shopper, checkoutRequest());
      const checkoutPid = await waitingOn(held.rows[0]?.pid, "%for share%");
      rotation = save(SECOND, current.version);
      await waitingOn(checkoutPid, "%for update%");
      await methodLock.query("commit");

      const result = await placement;
      expect(result.status).toBe(201);
      expect(await readPin((await orderRow(pool, result.body.order?.number ?? "")).id)).toBe(
        current.id,
      );
      expect(await rotation).not.toBe(current.id);
    } finally {
      await methodLock.query("rollback");
      methodLock.release();
      await Promise.allSettled([placement, rotation]);
    }
  });

  async function waitingOn(blocker: number | undefined, query: string): Promise<number> {
    if (blocker === undefined) throw new Error("Missing blocking connection");
    for (let attempt = 0; attempt < 150; attempt += 1) {
      const { rows } = await pool.query<{ pid: number }>(
        "select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid)) and query like $2",
        [blocker, query],
      );
      if (rows[0] !== undefined) return rows[0].pid;
      await setTimeout(20);
    }
    throw new Error("Fixture query did not wait for the expected row lock");
  }

  /**
   * Fabricates legacy history: order_shipping is immutable for the application, so this scratch-database fixture rewrites
   * the carrier in one transaction with triggers suspended for that transaction only.
   */
  async function rewriteImmutableShipping(params: [string, string]) {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("set local session_replication_role = replica");
      await client.query(
        "update order_shipping set provider_code = $2 where order_id = $1",
        params,
      );
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }

  it("lists a legacy NULL pin and refuses its create without a claim, hold or carrier call", async () => {
    const legacy = await place(await cart(), checkoutRequest(fakeMethod));
    expect(await readPin(legacy.row.id)).toBeNull();
    await rewriteImmutableShipping([legacy.row.id, CARRIER]);

    const before = carrier(draining).calls.createWaybill;
    const refusal = await staff<ProblemBody>(
      "POST",
      `/admin/orders/${legacy.row.id}/shipments`,
      PARCEL,
    );
    expect(refusal.status).toBe(409);
    expect(refusal.body).toMatchObject({ code: "rule_violation", rule: "cod_profile_unavailable" });
    expect(carrier(draining).calls.createWaybill).toBe(before);
    expect(await shipments(legacy.row.id)).toEqual([]);
    expect(await holds(legacy.row.id)).toEqual([false]);

    const list = await staff<Attention>("GET", "/admin/cod-attention");
    expect(list.status).toBe(200);
    expect(list.body.blockedProfiles).toEqual([
      { orderId: legacy.row.id, orderNumber: legacy.row.number, reason: "cod_profile_unavailable" },
    ]);
  });

  it("lists a wrong-carrier pin but excludes orders with an active shipment", async () => {
    const active = await place(await cart(), checkoutRequest(fakeMethod));
    const label = await staff<CreateAnswer>(
      "POST",
      `/admin/orders/${active.row.id}/shipments`,
      PARCEL,
    );
    expect(label.body.shipment.status).toBe("created");
    await rewriteImmutableShipping([active.row.id, CARRIER]);

    const { rows: profiles } = await pool.query<{ id: string }>(
      `insert into cod_bank_profile_version (provider_code, version, contract_number, merchant_tax_id, iban, currency)
       values ($1, 1, $2, $3, $4, 'UAH') returning id`,
      ["fixture_other_carrier", FIRST.contractNumber, FIRST.merchantTaxId, FIRST.iban],
    );
    const profileId = profiles[0]?.id;
    if (profileId === undefined) throw new Error("Missing wrong-carrier profile fixture");
    const wrongOrderId = randomUUID();
    await pool.query(
      `insert into sales_order (id, number, status, locale, currency, subtotal_amount, shipping_total,
        discount_total, tax_total, total_amount, email, phone, first_name, last_name, shipping_address,
        idempotency_key, request_fingerprint, expires_at, payment_method, cod_collection, cod_bank_profile_version_id)
        select $1, '0000-0001', status, locale, currency, subtotal_amount, shipping_total,
        discount_total, tax_total, total_amount, email, phone, first_name, last_name, shipping_address,
        $2, request_fingerprint, expires_at, payment_method, cod_collection, $3 from sales_order where id = $4`,
      [wrongOrderId, randomUUID(), profileId, active.row.id],
    );
    await pool.query(
      `insert into order_shipping (order_id, method_code, kind, provider_code, provider_service,
        title, amount, currency, payer, destination)
        select $1, method_code, kind, provider_code, provider_service, title, amount, currency,
        payer, destination from order_shipping where order_id = $2`,
      [wrongOrderId, active.row.id],
    );
    const before = carrier(draining).calls.createWaybill;
    const refusal = await staff<ProblemBody>(
      "POST",
      `/admin/orders/${wrongOrderId}/shipments`,
      PARCEL,
    );
    expect(refusal.status).toBe(409);
    expect(refusal.body).toMatchObject({ rule: "cod_profile_unavailable" });
    expect(carrier(draining).calls.createWaybill).toBe(before);
    expect(await shipments(wrongOrderId)).toEqual([]);

    const list = await staff<Attention>("GET", "/admin/cod-attention");
    expect(list.status).toBe(200);
    expect(list.body.blockedProfiles).toContainEqual({
      orderId: wrongOrderId,
      orderNumber: "0000-0001",
      reason: "cod_profile_unavailable",
    });
    expect(list.body.blockedProfiles.some((entry) => entry.orderId === active.row.id)).toBe(false);
  });

  it("classifies a Nova Post pin on another carrier's shipping snapshot as unavailable", async () => {
    const pin = await save(FIRST, 0);
    const { row } = await place(await cart());
    expect(await readPin(row.id)).toBe(pin);
    await rewriteImmutableShipping([row.id, TEST_PROVIDER_CODE]);

    const refusal = await staff<ProblemBody>("POST", `/admin/orders/${row.id}/shipments`, PARCEL);
    expect(refusal.status).toBe(409);
    expect(refusal.body).toMatchObject({ rule: "cod_profile_unavailable" });
    expect(carrier(draining, TEST_PROVIDER_CODE).calls.createWaybill).toBe(0);
    expect(await shipments(row.id)).toEqual([]);
    expect(await holds(row.id)).toEqual([false]);

    const list = await staff<Attention>("GET", "/admin/cod-attention");
    expect(list.status).toBe(200);
    expect(list.body.blockedProfiles).toEqual([
      { orderId: row.id, orderNumber: row.number, reason: "cod_profile_unavailable" },
    ]);
  });

  it("never substitutes a valid newer version for an invalid pinned version", async () => {
    const { rows } = await pool.query<{ id: string; version: number }>(
      `insert into cod_bank_profile_version (provider_code, version, contract_number, merchant_tax_id, iban, currency)
       select $1, coalesce(max(version), 0) + 1, $2, $3, $4, 'UAH'
       from cod_bank_profile_version where provider_code = $1 returning id, version`,
      [CARRIER, FIRST.contractNumber, FIRST.merchantTaxId, "UA000000000000000000000000000"],
    );
    const invalid = rows[0];
    if (invalid === undefined) throw new Error("Missing invalid-history fixture");
    const { row } = await place(await cart());
    expect(await readPin(row.id)).toBe(invalid.id);
    expect(await save(SECOND, invalid.version)).not.toBe(invalid.id);

    const before = carrier(draining).calls.createWaybill;
    const refusal = await staff<ProblemBody>("POST", `/admin/orders/${row.id}/shipments`, PARCEL);
    expect(refusal.status).toBe(409);
    expect(refusal.body).toMatchObject({ rule: "cod_profile_unavailable" });
    expect(carrier(draining).calls.createWaybill).toBe(before);
    expect(await shipments(row.id)).toEqual([]);
    expect(await holds(row.id)).toEqual([false]);
    // R1/R4 deliberately don't run checksums in the structural staff projection.
    const list = await staff<Attention>("GET", "/admin/cod-attention");
    expect(list.status).toBe(200);
    expect(list.body.blockedProfiles.some((entry) => entry.orderId === row.id)).toBe(false);
  });

  it("still lets fake COD drain with NULL pins and only money at the carrier boundary", async () => {
    const fake = await place(await cart(), checkoutRequest(fakeMethod));
    const label = await staff<CreateAnswer>(
      "POST",
      `/admin/orders/${fake.row.id}/shipments`,
      PARCEL,
    );
    expect(label.status).toBe(201);
    expect(label.body.shipment.status).toBe("created");
    expect(carrier(draining, TEST_PROVIDER_CODE).waybillRequests.at(-1)?.cod).toEqual({
      amount: 3_645,
      currency: "UAH",
    });
    expect(await readPin(fake.row.id)).toBeNull();
    expect((await shipments(fake.row.id))[0]?.cod_bank_profile_version_id).toBeNull();
    const dispatch = await staff<{ status: string }>(
      "POST",
      `/admin/orders/${fake.row.id}/mark-fulfilled`,
    );
    expect(dispatch.status).toBe(200);
    expect(dispatch.body.status).toBe("fulfilled_unpaid");
  });
});

function sensitiveValues(profile: Profile): string[] {
  return [profile.contractNumber, profile.merchantTaxId, profile.iban];
}

async function createManifestFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "fluxkit-cod-pin-"));
  const folder = join(root, "fixture-carrier");
  await mkdir(folder);
  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({
      name: "fixture-cod-carrier",
      type: "module",
      main: "./index.js",
      fluxkit: {
        provider: CARRIER,
        kind: "shipping",
        secrets: [{ field: "api_key", purpose: "outbound", env: "NOVA_POST_API_KEY" }],
      },
    }),
  );
  await writeFile(
    join(folder, "index.js"),
    'throw new Error("This fixture must not load a managed client.");',
  );
  return root;
}
