import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  paymentProviderFailure,
  paymentProviderOk,
  type PaymentWebhookAcknowledgement,
} from "@fluxkit/core";
import { PG_POOL } from "../database/database.module.js";
import { PaymentWorld } from "../test/payment-world.js";
import { signedTestWebhook } from "../test/test-payment-provider.js";
import { PaymentProviders } from "./registry/payment-providers.js";
import {
  AcknowledgingTestPaymentProvider,
  acknowledgingTestPaymentProviders,
} from "./test-support/acknowledging-provider.js";

describe("post-handling webhook acknowledgements (real Postgres, TEST ONLY provider)", () => {
  let world: PaymentWorld;
  let provider: AcknowledgingTestPaymentProvider;
  beforeAll(async () => {
    world = await PaymentWorld.start({
      extraPaymentProviders: acknowledgingTestPaymentProviders(),
      paymentCallTimeoutMs: 50,
    });
    provider = world.app.app.get(AcknowledgingTestPaymentProvider);
  });
  beforeEach(() => {
    world.resetProvider();
    world.clock.advanceMinutes(1);
    provider.acknowledgements.length = 0;
    provider.afterVerification = undefined;
    provider.beforeAcknowledgement = undefined;
    provider.acknowledgementResult = (fact, now) =>
      Promise.resolve(paymentProviderOk(provider.signAcknowledgement(fact, now)));
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    if (world !== undefined) await world.stop();
  });
  async function paid() {
    const placed = await world.place([{ quantity: 1, price: 2000 }]);
    const attempt = await world.created(placed);
    provider.setStatus(attempt.invoiceId, "succeeded");
    return { placed, ...attempt, input: provider.webhookFor(attempt.invoiceId) };
  }
  it("signs only after the payment/order commit, and a duplicate signs a fresh time with no second effects", async () => {
    const { placed, paymentId, input } = await paid();
    provider.beforeAcknowledgement = async () => {
      expect((await world.payment(paymentId)).status).toBe("succeeded");
      expect((await world.orderStatus(placed.id)).status).toBe("paid");
      world.clock.advanceMinutes(1);
    };
    const first = await world.webhook(input);
    expect(first.status).toBe(200);
    expect(JSON.parse(first.text)).toMatchObject({
      reference: paymentId,
      time: provider.acknowledgements[0]?.now,
      status: "accept",
      signature: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    const second = await world.webhook(input);
    expect(second.status).toBe(200);
    expect(JSON.parse(second.text).time).toBeGreaterThan(JSON.parse(first.text).time);
    expect(JSON.parse(second.text).signature).not.toBe(JSON.parse(first.text).signature);
    expect(await world.eventTypes(placed.id)).toEqual(["order.placed", "order.paid"]);
    expect(
      (await world.eventsOf(paymentId)).filter((row) => row.source === "webhook"),
    ).toHaveLength(1);
  });
  it("keeps the verifying port when the active resolver changes before signing", async () => {
    const { input } = await paid();
    provider.afterVerification = () => {
      vi.spyOn(world.app.app.get(PaymentProviders), "active").mockResolvedValue([
        {
          code: "fake",
          versionId: "rotated-version",
          port: Object.assign(Object.create(provider) as AcknowledgingTestPaymentProvider, {
            webhookAcknowledgement: () => Promise.resolve(paymentProviderOk({ replacement: true })),
          }),
        },
      ]);
    };
    const answer = await world.webhook(input);
    expect(JSON.parse(answer.text)).toMatchObject({
      status: "accept",
      signature: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(provider.acknowledgements).toHaveLength(1);
  });
  it("acknowledges every concurrent duplicate after one committed effect", async () => {
    const { placed, paymentId, input } = await paid();
    await world.warmPool();
    const responses = await Promise.all(Array.from({ length: 5 }, () => world.webhook(input)));
    for (const response of responses)
      expect(JSON.parse(response.text)).toMatchObject({ status: "accept", reference: paymentId });
    expect(provider.acknowledgements).toHaveLength(5);
    expect(await world.eventTypes(placed.id)).toEqual(["order.placed", "order.paid"]);
  });
  it("acknowledges verified unknown attempts and refused facts without paying or inventing persistence", async () => {
    const { placed, paymentId, invoiceId } = await paid();
    const body = JSON.parse(provider.webhookBody(invoiceId));
    const stranger = randomUUID();
    const unknown = await world.webhook(
      signedTestWebhook(JSON.stringify({ ...body, invoiceId: "stranger", reference: stranger })),
    );
    expect(JSON.parse(unknown.text)).toMatchObject({ reference: stranger, status: "accept" });
    provider.override(invoiceId, { amount: { amount: 1999, currency: "UAH" } });
    expect(JSON.parse((await world.webhook(provider.webhookFor(invoiceId))).text).status).toBe(
      "accept",
    );
    expect((await world.orderStatus(placed.id)).status).toBe("awaiting_payment");
    expect((await world.payment(paymentId)).needs_attention).toBe(true);
  });
  it("never acknowledges a database failure, including after verification, and retries can commit", async () => {
    const { placed, input } = await paid();
    const pool = world.app.app.get(PG_POOL);
    provider.afterVerification = () => {
      vi.spyOn(pool, "query").mockRejectedValueOnce(new Error("synthetic_db_failure"));
    };
    expect((await world.webhook(input)).status).toBe(503);
    expect(provider.acknowledgements).toHaveLength(0);
    expect((await world.orderStatus(placed.id)).status).toBe("awaiting_payment");
    provider.afterVerification = undefined;
    expect((await world.webhook(input)).status).toBe(200);
  });
  it("selection database failures return retryable 503 before any acknowledgement", async () => {
    const { input } = await paid();
    vi.spyOn(world.app.app.get(PG_POOL), "query").mockRejectedValueOnce(
      new Error("synthetic_selection_failure"),
    );
    expect((await world.webhook(input)).status).toBe(503);
    expect(provider.acknowledgements).toHaveLength(0);
  });
  it.each(["failure", "throw", "invalid", "timeout", "revoked"])(
    "%s acknowledgement returns 503 after commit; a later retry never pays again",
    async (mode) => {
      const { placed, input } = await paid();
      provider.acknowledgementResult = async () => {
        if (mode === "failure") return paymentProviderFailure("unavailable");
        if (mode === "throw") throw new Error("synthetic_signing_failure");
        if (mode === "revoked")
          throw Object.assign(new Error("denied"), {
            name: "CredentialAdmissionDenied",
            code: "credential_revoked",
          });
        if (mode === "timeout") return new Promise(() => undefined);
        return paymentProviderOk({ nested: {} } as unknown as PaymentWebhookAcknowledgement);
      };
      expect((await world.webhook(input)).status).toBe(503);
      expect((await world.orderStatus(placed.id)).status).toBe("paid");
      provider.acknowledgementResult = () => Promise.resolve(paymentProviderOk({ accepted: true }));
      expect(await world.webhook(input)).toEqual({ status: 200, text: '{"accepted":true}' });
      expect(await world.eventTypes(placed.id)).toEqual(["order.placed", "order.paid"]);
    },
  );
  it("invalid signatures return exactly empty 401 and never sign an accept", async () => {
    const { input } = await paid();
    expect(
      await world.webhook({
        headers: { "content-type": "application/json" },
        rawBody: input.rawBody,
      }),
    ).toEqual({ status: 401, text: "" });
    expect(provider.acknowledgements).toHaveLength(0);
  });
});
