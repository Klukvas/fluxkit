import "reflect-metadata";
import { readFileSync } from "node:fs";
import { Logger } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PAYMENT_PROVIDER_METADATA,
  paymentProviderMetadata,
  type ManagedProviderContext,
  type ProviderPaymentFact,
} from "@fluxkit/core";
import {
  providerModule,
  WAYFORPAY_READINESS,
  WayForPayPaymentProvider,
  WayForPayHttp,
  parseWayForPayEnv,
  validateIntegrationSecret,
  integrationSetupHelp,
} from "./index.js";
import { createOutboundClient, locateWebhook } from "./managed.js";
import { factOf } from "./payload.js";
import { parseRawObject } from "./signature.js";
import {
  aborted,
  createInput,
  createFence,
  live,
  NOW,
  PAYMENT_ID,
  REFUND_ID,
} from "./test-support/fixtures.js";
import {
  STUB_MERCHANT,
  STUB_SECRET,
  syntheticFact,
  syntheticSignature,
} from "./test-support/stub-wayforpay.js";

// Model removal of the optional sibling without touching its files.
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      if (String(args[0]).includes("/liqpay/"))
        throw new Error("Optional LiqPay package is unavailable");
      return fs.readFileSync(...args);
    },
  };
});

const secrets = { merchant_account: STUB_MERCHANT, secret_key: STUB_SECRET };
const webhook = (overrides: Record<string, unknown> = {}) => ({
  headers: {},
  rawBody: Buffer.from(JSON.stringify(syntheticFact(PAYMENT_ID, overrides))),
});
function context(): ManagedProviderContext {
  return {
    kind: "payment",
    providerCode: "wayforpay",
    versionId: "synthetic-version",
    environment: "test",
    now: () => NOW,
    transport: { start: (_signal, begin) => begin().completion },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
describe("manifest, env configuration and Nest module", () => {
  it("declares one outbound credential bundle and only existing exact dependencies", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as Record<string, unknown>;
    expect(manifest.fluxkit).toEqual({
      provider: "wayforpay",
      kind: "payment",
      secrets: [
        { field: "merchant_account", purpose: "outbound", env: "WAYFORPAY_MERCHANT_ACCOUNT" },
        { field: "secret_key", purpose: "outbound", env: "WAYFORPAY_SECRET_KEY" },
      ],
    });
    expect(manifest.dependencies).toEqual({
      "@fluxkit/core": "workspace:*",
      "@nestjs/common": "12.4.2",
      "reflect-metadata": "0.2.2",
      rxjs: "7.8.2",
      zod: "4.6.7",
    });
    expect(manifest.devDependencies).toEqual({
      "@nestjs/platform-express": "12.4.2",
      "@nestjs/testing": "12.4.2",
      "@swc/core": "1.16.20",
      "@types/node": "26.6.5",
      typescript: "6.0.3",
      "unplugin-swc": "2.0.0",
      vitest: "5.0.5",
    });
    expect(WAYFORPAY_READINESS).toBe("stub_only");
    expect(integrationSetupHelp.en).toContain(
      "Stub-tested only; live activation blocked pending S1",
    );
    expect(integrationSetupHelp.uk.length).toBeGreaterThan(0);
  });
  it.each([
    {},
    { WAYFORPAY_MERCHANT_ACCOUNT: STUB_MERCHANT },
    { WAYFORPAY_SECRET_KEY: STUB_SECRET },
    { WAYFORPAY_MERCHANT_ACCOUNT: "bad;merchant", WAYFORPAY_SECRET_KEY: STUB_SECRET },
    { WAYFORPAY_MERCHANT_ACCOUNT: STUB_MERCHANT, WAYFORPAY_SECRET_KEY: "bad\nsecret" },
  ])("refuses each incomplete/ambiguous credential bundle without showing values", (env) => {
    expect(() => parseWayForPayEnv(env)).toThrow();
    try {
      parseWayForPayEnv(env);
    } catch (error) {
      expect(String(error)).not.toContain(STUB_MERCHANT);
      expect(String(error)).not.toContain(STUB_SECRET);
    }
  });
  it("validates secret fields with value-redacted errors", () => {
    expect(validateIntegrationSecret("merchant_account", STUB_MERCHANT)).toBeUndefined();
    expect(validateIntegrationSecret("secret_key", STUB_SECRET)).toBeUndefined();
    expect(validateIntegrationSecret("other", STUB_SECRET)).toBe("Unknown secret field.");
    expect(validateIntegrationSecret("secret_key", "bad")).toContain("value redacted");
  });
  it("constructs the Nest provider without network and emits only code-owned readiness", async () => {
    vi.stubEnv("WAYFORPAY_MERCHANT_ACCOUNT", STUB_MERCHANT);
    vi.stubEnv("WAYFORPAY_SECRET_KEY", STUB_SECRET);
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    const warnings = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const module = await Test.createTestingModule({ imports: [providerModule] }).compile();
    try {
      const port = module.get(WayForPayPaymentProvider);
      expect(port.code).toBe("wayforpay");
      expect(Reflect.getMetadata(PAYMENT_PROVIDER_METADATA, WayForPayPaymentProvider)).toEqual(
        paymentProviderMetadata("wayforpay"),
      );
      expect(warnings.mock.calls).toEqual([["wayforpay_stub_only"]]);
      expect(send).not.toHaveBeenCalled();
    } finally {
      await module.close();
    }
  });
  it.each([
    "https://api.wayforpay.com",
    "http://localhost:1234",
    "http://127.0.0.1:1234/path",
    "http://user@127.0.0.1:1234",
    "http://127.0.0.1:65536",
    "http://127.0.0.1:0",
    "https://127.0.0.1:1234",
  ])("refuses injected non-loopback origins %s", (origin) =>
    expect(
      () => new WayForPayHttp({ merchantAccount: STUB_MERCHANT, secretKey: STUB_SECRET, origin }),
    ).toThrow(),
  );
});
describe("raw webhook verification and bounded location", () => {
  it("uses exact raw bytes, supports body signatures without a signature header and ignores unsigned financial metadata", async () => {
    const port = createOutboundClient(secrets, context());
    const body = webhook({
      finalAmount: 0,
      refundAmount: 1250,
      processingDate: "2099-01-01T00:00:00Z",
      cardType: "visa",
    });
    expect(await port.verifyWebhook(body, live())).toMatchObject({
      ok: true,
      value: {
        status: "succeeded",
        modifiedAt: new Date(0),
        finalAmount: null,
        refunds: [],
        card: null,
      },
    });
    expect(locateWebhook(body)).toEqual({ reference: PAYMENT_ID, providerPaymentId: PAYMENT_ID });
  });
  it("rejects removed body signatures and each changed signed scalar", async () => {
    const port = createOutboundClient(secrets, context());
    const parsed = syntheticFact(PAYMENT_ID);
    delete parsed.merchantSignature;
    expect(
      await port.verifyWebhook(
        { headers: {}, rawBody: Buffer.from(JSON.stringify(parsed)) },
        live(),
      ),
    ).toMatchObject({ ok: false, reason: "invalid_signature" });
    for (const key of [
      "merchantAccount",
      "orderReference",
      "amount",
      "currency",
      "authCode",
      "cardPan",
      "transactionStatus",
      "reasonCode",
    ]) {
      const changed = { ...syntheticFact(PAYMENT_ID), [key]: "tampered" };
      expect(
        await port.verifyWebhook(
          { headers: {}, rawBody: Buffer.from(JSON.stringify(changed)) },
          live(),
        ),
      ).toMatchObject({ ok: false, reason: "invalid_signature" });
    }
  });
  it("refuses duplicate signature/locator fields and bounded malformed raw input", async () => {
    const port = createOutboundClient(secrets, context());
    for (const raw of [
      "",
      "not-json",
      `{"orderReference":"${PAYMENT_ID}","orderReference":"${REFUND_ID}"}`,
      "x".repeat(65537),
      JSON.stringify({ orderReference: "x".repeat(65) }),
    ]) {
      const input = { headers: {}, rawBody: Buffer.from(raw) };
      expect(locateWebhook(input)).toBeNull();
      expect(await port.verifyWebhook(input, live())).toMatchObject({
        ok: false,
        reason: "invalid_signature",
      });
    }
    expect(await port.verifyWebhook(webhook(), aborted())).toMatchObject({
      ok: false,
      reason: "not_sent",
    });
  });
});
describe("managed bound authority and secret safety", () => {
  it("verifies and acknowledges through the same bound context and gate", async () => {
    let admitted = 0;
    const ctx = context();
    const transport = {
      start: async <T>(
        _signal: Parameters<ManagedProviderContext["transport"]["start"]>[0],
        begin: () => { completion: Promise<T> },
      ) => {
        admitted++;
        return begin().completion;
      },
    };
    const port = createOutboundClient(secrets, { ...ctx, transport });
    const result = await port.verifyWebhook(webhook(), live());
    expect(result.ok).toBe(true);
    if (result.ok)
      expect(await port.webhookAcknowledgement(result.value, 123)).toEqual({
        ok: true,
        value: {
          orderReference: PAYMENT_ID,
          status: "accept",
          time: 123,
          signature: syntheticSignature([PAYMENT_ID, "accept", "123"]),
        },
      });
    expect(admitted).toBe(2);
  });
  it("denies local acknowledgement when bound authority is revoked", async () => {
    const denied = Object.assign(new Error("credential_revoked"), {
      name: "CredentialAdmissionDenied",
      code: "credential_revoked",
    });
    const port = createOutboundClient(secrets, {
      ...context(),
      transport: {
        start: async () => {
          throw denied;
        },
      },
    });
    const fact = factOf(
      parseRawObject(webhook().rawBody),
      STUB_MERCHANT,
      STUB_SECRET,
    ) as ProviderPaymentFact;
    await expect(port.webhookAcknowledgement(fact, 0)).rejects.toBe(denied);
    await expect(port.verifyWebhook(webhook(), live())).rejects.toBe(denied);
  });
  it("does not expose merchant, key, PAN or raw body in results/errors/logs", async () => {
    const port = createOutboundClient(secrets, context());
    const outputs = [];
    expect(await port.createPayment(createInput(), live(), createFence)).toMatchObject({
      ok: false,
      reason: "not_sent",
      providerCodes: ["wayforpay_stub_only"],
    });
    outputs.push(
      await port.createPayment(createInput(), live(), createFence),
      await port.getPayment(PAYMENT_ID, live()),
      await port.verifyWebhook(
        webhook({ cardPan: "123456******7890", authCode: "synthetic_auth" }),
        live(),
      ),
    );
    outputs.push(
      await port.verifyWebhook(webhook({ merchantSignature: "raw_secret_payload" }), live()),
    );
    const text = JSON.stringify(outputs);
    for (const value of [
      STUB_MERCHANT,
      STUB_SECRET,
      "123456******7890",
      "synthetic_auth",
      "raw_secret_payload",
    ])
      expect(text).not.toContain(value);
    expect(port.capabilities.referenceLookup).toBe(true);
  });
});
