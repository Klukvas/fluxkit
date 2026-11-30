import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { IntegrationUnavailableError } from "../../integrations/installed-integrations.js";
import { startApp, type RunningApp } from "../../test/app.js";
import { http } from "../../test/http.js";
import { ensureMigrated } from "../../test/migrate.js";
import { testPaymentProviders } from "../../test/test-payment-provider.js";
import { withTransaction } from "../../common/transaction.js";
import { PaymentMethodsService } from "../payment-methods.service.js";
import {
  DEFAULT_PAYMENT_PROVIDERS_DIR,
  loadPaymentProviders,
  type LoadedPaymentProvider,
} from "./payment-provider-loader.js";
import { PaymentProviderRegistry } from "./payment-provider-registry.js";
import { PaymentProviders } from "./payment-providers.js";

// Invented, well-formed values: the plugin needs both to load. Neither may reach a response or a refusal.
const DUMMY_CREDENTIALS = {
  WAYFORPAY_MERCHANT_ACCOUNT: "stub_only_merchant_account",
  WAYFORPAY_SECRET_KEY: "stub_only_secret_key_0123456789",
} as const;

/**
 * Mounts the real WayForPay package as if `PAYMENT_PROVIDERS_ENABLED` named it. Its Nest factory reads the credentials
 * from `process.env` while the app is created, so they are set only for that call.
 */
async function startWithWayForPay(extra: LoadedPaymentProvider[]): Promise<RunningApp> {
  const wayforpay = await loadPaymentProviders({
    enabled: ["wayforpay"],
    providersDir: DEFAULT_PAYMENT_PROVIDERS_DIR,
  });
  const previous = Object.fromEntries(
    Object.keys(DUMMY_CREDENTIALS).map((name) => [name, process.env[name]]),
  );
  Object.assign(process.env, DUMMY_CREDENTIALS);
  try {
    return await startApp({ extraPaymentProviders: [...wayforpay, ...extra] });
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = value;
    }
  }
}

const TOTAL = { amount: 1000, currency: "UAH" } as const;

describe("stub-only WayForPay in env mode (ADR 0062 section 7; real app, real Postgres, no network)", () => {
  let alone: RunningApp;
  let beside: RunningApp;

  beforeAll(async () => {
    await ensureMigrated();
    alone = await startWithWayForPay([]);
    beside = await startWithWayForPay(testPaymentProviders());
  });

  afterAll(async () => {
    if (alone !== undefined) await alone.app.close();
    if (beside !== undefined) await beside.app.close();
  });

  it("loads and stays configured, but is never an active provider", async () => {
    expect(
      alone.app
        .get(PaymentProviderRegistry)
        .list()
        .map((port) => port.code),
    ).toEqual(["wayforpay"]);
    const providers = alone.app.get(PaymentProviders);
    expect(await providers.configuredCodes()).toEqual(["wayforpay"]);
    expect(await providers.active()).toEqual([]);
    expect(await providers.onlineEnabled()).toBe(false);
    const config = await http<{ onlinePayment: boolean }>(alone.baseUrl, "GET", "/store/config");
    expect(config.body.onlinePayment).toBe(false);
  });

  it("is unavailable at checkout and never turns into the manual fallback", async () => {
    const methods = alone.app.get(PaymentMethodsService);
    const db = alone.app.get<Database>(DRIZZLE);
    expect(await methods.discover(TOTAL, db)).toEqual({
      methods: [],
      manualFallback: false,
      reasons: [{ code: "wayforpay", reason: "provider_unavailable" }],
    });
    for (const method of [undefined, "wayforpay"]) {
      await expect(
        withTransaction(db, (tx) => methods.placement(method, TOTAL, tx)),
      ).rejects.toMatchObject({
        code: "rule_violation",
        extensions: {
          rule: method === undefined ? "payment_method_required" : "payment_method_unavailable",
        },
      });
    }
  });

  it("refuses new-work admission for it, also when a caller asks directly", async () => {
    const db = alone.app.get<Database>(DRIZZLE);
    await expect(
      withTransaction(db, (tx) => alone.app.get(PaymentProviders).admit(tx, "wayforpay")),
    ).rejects.toBeInstanceOf(IntegrationUnavailableError);
  });

  it("leaves the other enabled providers working", async () => {
    const providers = beside.app.get(PaymentProviders);
    expect(await providers.configuredCodes()).toEqual(["fake", "wayforpay"]);
    expect((await providers.active()).map((entry) => entry.code)).toEqual(["fake"]);
    const db = beside.app.get<Database>(DRIZZLE);
    const view = await beside.app.get(PaymentMethodsService).discover(TOTAL, db);
    expect(view.methods.map((method) => method.code)).toEqual(["fake"]);
    expect(view.manualFallback).toBe(false);
    expect(view.reasons).toEqual([{ code: "wayforpay", reason: "provider_unavailable" }]);
    expect(
      await withTransaction(db, (tx) =>
        beside.app.get(PaymentMethodsService).placement("fake", TOTAL, tx),
      ),
    ).toBe("fake");
    const config = await http<{ onlinePayment: boolean }>(beside.baseUrl, "GET", "/store/config");
    expect(config.body.onlinePayment).toBe(true);
  });

  it("never puts the credentials into an answer", async () => {
    const db = alone.app.get<Database>(DRIZZLE);
    const view = JSON.stringify(await alone.app.get(PaymentMethodsService).discover(TOTAL, db));
    const config = JSON.stringify(
      (await http(alone.baseUrl, "GET", "/store/config")).body as object,
    );
    for (const value of Object.values(DUMMY_CREDENTIALS)) {
      expect(view).not.toContain(value);
      expect(config).not.toContain(value);
    }
  });
});
