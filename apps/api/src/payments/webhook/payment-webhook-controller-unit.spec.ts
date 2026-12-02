import { describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import type { Response } from "express";
import {
  paymentProviderFailure,
  paymentProviderOk,
  type PaymentProviderPort,
  type PaymentWebhookAcknowledgement,
  type ProviderPaymentFact,
} from "@fluxkit/core";
import { unauthorized } from "../../common/problem.js";
import { RateLimiter } from "../../rate-limit/rate-limiter.js";
import { CLOCK } from "../../auth/clock.js";
import { DEFAULT_PAYMENTS_CONFIG, PAYMENTS_CONFIG } from "../payments-config.js";
import { PaymentFactsService } from "../payment-facts.service.js";
import { PaymentProviders } from "../registry/payment-providers.js";
import { PaymentWebhookController } from "./payment-webhook.controller.js";
import { RAW_WEBHOOK_BODY, type RequestWithRawWebhookBody } from "./webhook-raw-body.js";

/** TEST ONLY: explicit dependency stubs exercise the controller boundary without sockets.
 * These checks do not establish database durability or transactional side effects; the real Postgres suite does that.
 */
const fact: ProviderPaymentFact = {
  providerPaymentId: "invoice_1",
  reference: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  status: "succeeded",
  providerStatus: "success",
  amount: { amount: 100, currency: "UAH" },
  finalAmount: null,
  modifiedAt: new Date(0),
  failureCode: null,
  refunds: [],
  card: null,
};
function harness() {
  const writes: { status: number; type: string | null; body: string; ends: number } = {
    status: 200,
    type: null,
    body: "",
    ends: 0,
  };
  const response = {
    status(code: number) {
      writes.status = code;
      return response;
    },
    type(value: string) {
      writes.type = value;
      return response;
    },
    send(body: string) {
      writes.body = body;
      writes.ends++;
      return response;
    },
    end() {
      writes.ends++;
      return response;
    },
  };
  let clockMs = 1000;
  const acknowledgementCalls: number[] = [];
  const unavailable = () => Promise.resolve(paymentProviderFailure("not_sent"));
  const provider: PaymentProviderPort = {
    code: "fixture",
    capabilities: {
      currencies: ["UAH"],
      partialRefunds: false,
      multipleRefunds: false,
      invalidateUnpaid: false,
      webhooks: true,
      formHandoff: false,
    },
    createPayment: unavailable,
    getPayment: unavailable,
    invalidatePayment: unavailable,
    refund: unavailable,
    buildCheckoutHandoff: unavailable,
    verifyWebhook: () => Promise.resolve(paymentProviderOk(fact)),
    webhookAcknowledgement: (_fact, now) => {
      acknowledgementCalls.push(now);
      return Promise.resolve(paymentProviderOk({ status: "accept", time: now }));
    },
  };
  const selection = { webhook: async () => ({ port: provider, versionId: "captured_version" }) };
  const handling: { applyProviderFact(input: unknown): Promise<unknown> } = {
    applyProviderFact: async () => ({
      kind: "duplicate",
      paymentId: fact.reference,
    }),
  };
  const controller = new PaymentWebhookController(
    selection as unknown as PaymentProviders,
    handling as unknown as PaymentFactsService,
    { ...DEFAULT_PAYMENTS_CONFIG, storefrontPublicUrl: null, providerTimeoutMs: 5 },
    { now: () => new Date(clockMs) },
  );
  const request = {
    headers: { "content-type": "application/json" },
    [RAW_WEBHOOK_BODY]: Buffer.from("{}"),
  } as unknown as RequestWithRawWebhookBody;
  return {
    provider,
    handling,
    selection,
    writes,
    acknowledgementCalls,
    setClock: (value: number) => {
      clockMs = value;
    },
    receive: () => controller.receive("fixture", request, response as unknown as Response),
  };
}

describe("webhook controller boundary (explicit stubs, no durability claim)", () => {
  it("waits for successful handling before signing on the same selected object with a fresh clock", async () => {
    const h = harness();
    let finish: () => void = () => undefined;
    const handled = new Promise<void>((resolve) => {
      finish = resolve;
    });
    h.handling.applyProviderFact = async (input) => {
      expect(input).toMatchObject({ verifiedVersionId: "captured_version", fact });
      await handled;
      h.setClock(2345);
      return { kind: "applied" };
    };
    const pending = h.receive();
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.acknowledgementCalls).toEqual([]);
    expect(h.writes.ends).toBe(0);
    h.provider.webhookAcknowledgement = function (_fact, now) {
      expect(this).toBe(h.provider);
      h.acknowledgementCalls.push(now);
      return Promise.resolve(paymentProviderOk({ accepted: true, time: now }));
    };
    finish();
    await pending;
    expect(h.acknowledgementCalls).toEqual([2]);
    expect(h.writes).toEqual({
      status: 200,
      type: "application/json",
      body: '{"accepted":true,"time":2}',
      ends: 1,
    });
  });
  it.each(["unknown_attempt", "duplicate", "not_bound", "ignored", "applied"])(
    "acknowledges completed %s dispositions",
    async (kind) => {
      const h = harness();
      h.handling.applyProviderFact = async () => ({ kind });
      await h.receive();
      expect(h.writes.body).toBe('{"status":"accept","time":1}');
      expect(h.writes.ends).toBe(1);
    },
  );
  it("keeps malformed/conflicting locator refusals bodyless 401 with no acknowledgement", async () => {
    const h = harness();
    h.selection.webhook = () => Promise.reject(unauthorized());
    await h.receive();
    expect(h.writes).toEqual({ status: 401, type: null, body: "", ends: 1 });
    expect(h.acknowledgementCalls).toEqual([]);
  });
  it.each(["selection", "handling"])(
    "%s failure yields 503 before signing or response bytes",
    async (phase) => {
      const h = harness();
      if (phase === "selection")
        h.selection.webhook = () => Promise.reject(new Error("selection_failure"));
      else h.handling.applyProviderFact = () => Promise.reject(new Error("db_failure"));
      await expect(h.receive()).rejects.toMatchObject({
        status: 503,
        headers: { "Retry-After": "5" },
      });
      expect(h.acknowledgementCalls).toEqual([]);
      expect(h.writes.ends).toBe(0);
    },
  );
  it.each(["failed", "throw", "invalid", "timeout"])(
    "%s acknowledgement yields 503 before bytes",
    async (mode) => {
      const h = harness();
      h.provider.webhookAcknowledgement = async () => {
        if (mode === "failed") return paymentProviderFailure("unavailable");
        if (mode === "throw") throw new TypeError("signing_failed");
        if (mode === "timeout") return new Promise(() => undefined);
        return paymentProviderOk({ nested: {} } as unknown as PaymentWebhookAcknowledgement);
      };
      await expect(h.receive()).rejects.toMatchObject({
        status: 503,
        headers: { "Retry-After": "5" },
      });
      expect(h.writes.ends).toBe(0);
    },
  );
  it("legacy success and invalid signatures each finish exactly once with zero bytes", async () => {
    const legacy = harness();
    delete legacy.provider.webhookAcknowledgement;
    await legacy.receive();
    expect(legacy.writes).toEqual({ status: 200, type: null, body: "", ends: 1 });
    const invalid = harness();
    invalid.provider.verifyWebhook = () =>
      Promise.resolve(paymentProviderFailure("invalid_signature"));
    await invalid.receive();
    expect(invalid.writes).toEqual({ status: 401, type: null, body: "", ends: 1 });
    expect(invalid.acknowledgementCalls).toEqual([]);
  });
});

describe("webhook public response schema", () => {
  async function responses() {
    const testing = await Test.createTestingModule({
      controllers: [PaymentWebhookController],
      providers: [
        { provide: RateLimiter, useValue: {} },
        { provide: PaymentProviders, useValue: {} },
        { provide: PaymentFactsService, useValue: {} },
        { provide: PAYMENTS_CONFIG, useValue: { providerTimeoutMs: 5 } },
        { provide: CLOCK, useValue: { now: () => new Date(0) } },
      ],
    }).compile();
    const app = testing.createNestApplication();
    try {
      await app.init();
      return SwaggerModule.createDocument(app, new DocumentBuilder().build()).paths[
        "/webhooks/payments/{provider}"
      ]?.post?.responses;
    } finally {
      await app.close();
    }
  }
  it("advertises no body or problem media type for invalid-notification 401", async () => {
    const schema = await responses();
    expect(schema?.["401"]).toEqual({
      description:
        "Invalid signature or malformed/conflicting locator hints. Empty body; no acknowledgement.",
    });
  });
  it("describes bounded scalar JSON when a provider acknowledges while retaining empty legacy success", async () => {
    const schema = await responses();
    expect(schema?.["200"]).toMatchObject({
      description: expect.stringContaining("Empty body"),
      content: {
        "application/json": {
          schema: {
            type: "object",
            minProperties: 1,
            maxProperties: 8,
            additionalProperties: {
              oneOf: [
                { type: "string", maxLength: 256, nullable: true },
                { type: "integer", minimum: -9007199254740991, maximum: 9007199254740991 },
                { type: "boolean" },
              ],
            },
          },
        },
      },
    });
  });
});
