import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { barrier } from "../test/barrier.js";
import type { PaymentWorld } from "../test/payment-world.js";
import type { ReferenceTestPaymentProvider } from "../test/reference-provider.js";
import { startReferenceWorld, type ReferenceScenarios } from "../test/reference-recovery-world.js";

/**
 * ADR 0062 §3 and Open question 8 against real Postgres/Redis: the create fence (suspended sends, gate refusals), late
 * create answers and URLs, and the fenced create recorder. Synthetic WayForPay-shaped fixtures only.
 */
describe("reference create fence and late create answers (real Postgres/Redis)", () => {
  let world: PaymentWorld;
  let scenarios: ReferenceScenarios;
  let provider: ReferenceTestPaymentProvider;
  beforeAll(async () => {
    ({ world, scenarios } = await startReferenceWorld());
    provider = scenarios.provider;
  });
  beforeEach(() => {
    vi.restoreAllMocks();
    scenarios.reset();
  });
  afterAll(async () => {
    if (world !== undefined) await world.stop();
  });

  it.each(["closure", "expiry"])(
    "a suspended final send resumed after %s starts zero requests",
    async (mode) => {
      const pause = barrier();
      provider.beforeCreateGate = pause.wait;
      const { placed, create } = await scenarios.openReference();
      const pending = create();
      await pause.ready;
      const [prebound] = await world.paymentsOf(placed.id);
      expect(prebound).toMatchObject({ status: "creating", provider_payment_id: prebound?.id });
      if (prebound === undefined) throw new Error("not prebound");
      await pending; // API timeout preserves the original worker, without resending.
      world.clock.advanceMinutes(30);
      if (mode === "closure") await scenarios.read(prebound.id, "admin");
      pause.release();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(provider.source.calls.createPayment).toBe(0);
      expect((await world.payment(prebound.id)).redirect_url).toBeNull();
      expect((await create()).kind).toBe("created"); // idempotency replay, never another send
      expect(provider.source.calls.createPayment).toBe(0);
    },
  );

  it("a send suspended at the gate and resumed after expiry while still creating starts zero requests and closes provably unsent", async () => {
    const pause = barrier();
    provider.beforeCreateGate = pause.wait;
    const { placed, create } = await scenarios.openReference();
    const pending = create();
    await pause.ready;
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    // Released inside the API timeout, so only the gate's own expiry recheck can refuse the send.
    world.clock.advanceMinutes(30);
    pause.release();
    expect((await pending).kind).toBe("provider_unavailable");
    expect(provider.source.calls.createPayment).toBe(0);
    // A refusal before the transport started is local: the attempt closes with its unsent proof, never create_unknown.
    expect(await world.payment(row.id)).toMatchObject({
      status: "failed",
      failure_code: "create_gate_refused",
      provider_payment_id: row.id,
      redirect_url: null,
      needs_attention: false,
    });
    expect(await scenarios.confirmed(row.id)).toBe(true);
  });

  it("a gate refusal after the API timeout changed the attempt closes it unsent and admits a new attempt", async () => {
    const pause = barrier();
    provider.beforeCreateGate = pause.wait;
    const { placed, create } = await scenarios.openReference();
    const pending = create();
    await pause.ready;
    // The API timeout records create_unknown and aborts the signal while the provider still waits before its gate.
    expect((await pending).kind).toBe("provider_unavailable");
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    expect(row.status).toBe("create_unknown");
    pause.release();
    await scenarios.settled(row.id, "failed");
    expect(provider.source.calls.createPayment).toBe(0);
    expect(await world.payment(row.id)).toMatchObject({
      failure_code: "create_gate_refused",
      needs_attention: false,
    });
    expect(await scenarios.confirmed(row.id)).toBe(true);
    provider.beforeCreateGate = undefined;
    const next = await world.createService.createPaymentForOrder({
      orderId: placed.id,
      idempotencyKey: randomUUID(),
      createdBy: "guest",
      providerCode: "wayforpay",
    });
    expect(next).toMatchObject({ kind: "created", payment: { status: "awaiting_customer" } });
    expect(next.kind === "created" && next.payment.paymentId).not.toBe(row.id);
    expect(provider.source.calls.createPayment).toBe(1);
  });

  it("an on-time answer after the invoice elapsed leaves the attempt unresolved and blocks later absence", async () => {
    const pause = barrier();
    provider.afterCreateTransport = pause.wait;
    const { placed, create } = await scenarios.openReference();
    const pending = create();
    await pause.ready;
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    world.clock.advanceMinutes(30);
    pause.release();
    expect((await pending).kind).toBe("provider_unavailable");
    expect(await world.payment(row.id)).toMatchObject({
      status: "create_unknown",
      provider_payment_id: row.id,
      redirect_url: null,
    });
    expect(provider.source.calls.createPayment).toBe(1);
    // The accepted answer proves an invoice exists: authenticated absence after the horizon cannot close it.
    provider.source.reset();
    world.clock.advanceMinutes(30);
    await scenarios.read(row.id, "job11");
    expect(await world.payment(row.id)).toMatchObject({
      status: "create_unknown",
      needs_attention: true,
    });
    expect(await scenarios.confirmed(row.id)).toBe(false);
  });

  it("prebinds the same reference and captures a late URL once without a duplicate CREATE", async () => {
    const pause = barrier();
    provider.afterCreateTransport = pause.wait;
    const { placed, create } = await scenarios.openReference();
    const pending = create();
    await pause.ready;
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    expect(row.provider_payment_id).toBe(row.id);
    expect(provider.source.invoices[0]?.providerPaymentId).toBe(row.id);
    expect((await pending).kind).toBe("provider_unavailable");
    expect((await world.payment(row.id)).status).toBe("create_unknown");
    pause.release();
    const recovered = await scenarios.settled(row.id, "awaiting_customer");
    expect(recovered.redirect_url).toBe(`https://secure.wayforpay.com/invoice/${row.id}`);
    expect(recovered.next_check_at).toEqual(recovered.expires_at);
    await create();
    expect(provider.source.calls.createPayment).toBe(1);
  });

  it.each(["poll", "webhook", "expiry"])(
    "late URL after %s cannot resurrect a shopper handoff",
    async (interleaving) => {
      const pause = barrier();
      provider.afterCreateTransport = pause.wait;
      const { placed, create } = await scenarios.openReference();
      const pending = create();
      await pause.ready;
      const [row] = await world.paymentsOf(placed.id);
      if (row === undefined) throw new Error("missing attempt");
      await pending;
      if (interleaving === "poll") await scenarios.read(row.id, "admin");
      if (interleaving === "webhook") {
        provider.source.setStatus(row.id, "succeeded");
        expect(
          (await world.webhook(provider.webhookFor(row.id), { provider: "wayforpay" })).status,
        ).toBe(200);
      }
      if (interleaving === "expiry") world.clock.advanceMinutes(30);
      pause.release();
      await new Promise((resolve) => setTimeout(resolve, 30));
      const final = await world.payment(row.id);
      expect(final.redirect_url).toBeNull();
      expect(final.status).toBe(
        interleaving === "poll"
          ? "processing"
          : interleaving === "webhook"
            ? "succeeded"
            : "create_unknown",
      );
      expect(provider.source.calls.createPayment).toBe(1);
      expect((await create()).kind).toBe("created");
      expect(provider.source.calls.createPayment).toBe(1);
    },
  );

  it.each(["job11", "shopper", "admin"] as const)(
    "%s polling before the paused transport cannot close or prevent the original CREATE",
    async (path) => {
      const pause = barrier();
      provider.beforeCreateGate = pause.wait;
      const { placed, create } = await scenarios.openReference();
      const pending = create();
      await pause.ready;
      const [row] = await world.paymentsOf(placed.id);
      if (row === undefined) throw new Error("missing attempt");
      await world.pool.query("update payment set next_check_at = $2 where id = $1", [
        row.id,
        world.clock.now(),
      ]);
      await scenarios.read(row.id, path);
      // ADR 0062 §3: a creating attempt is polled only once abandoned; an in-flight create keeps the stored view.
      expect(provider.source.calls.getPayment).toBe(0);
      expect((await world.payment(row.id)).status).toBe("creating");
      pause.release();
      expect((await pending).kind).toBe("created");
      expect(await world.payment(row.id)).toMatchObject({
        status: "awaiting_customer",
        provider_payment_id: row.id,
      });
      expect(provider.source.calls.createPayment).toBe(1);
    },
  );

  it("a diagnostic-only unknown observation does not suppress the original late URL", async () => {
    const pause = barrier();
    provider.afterCreateTransport = pause.wait;
    const { placed, create } = await scenarios.openReference();
    const pending = create();
    await pause.ready;
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    await pending;
    provider.source.setUnknownStatus(row.id, "FutureDiagnostic");
    await scenarios.read(row.id, "admin");
    expect((await world.payment(row.id)).status).toBe("create_unknown");
    pause.release();
    expect((await scenarios.settled(row.id, "awaiting_customer")).redirect_url).not.toBeNull();
    expect(provider.source.calls.createPayment).toBe(1);
  });

  it.each(["before-proof", "after-proof"])(
    "a late create completion %s invalidates absence evidence without restoring its URL",
    async (ordering) => {
      const pause = barrier();
      provider.afterCreateTransport = pause.wait;
      const { placed, create } = await scenarios.openReference();
      const pending = create();
      await pause.ready;
      const [row] = await world.paymentsOf(placed.id);
      if (row === undefined) throw new Error("missing attempt");
      await pending;
      world.clock.advanceMinutes(30);
      const absent = {
        ok: false as const,
        reason: "not_found" as const,
        providerCodes: ["reference_absent_authenticated"],
      };
      if (ordering === "after-proof") {
        vi.spyOn(provider, "getPayment").mockResolvedValue(absent);
        await scenarios.read(row.id, "admin");
        expect(await scenarios.confirmed(row.id)).toBe(true);
        pause.release();
      } else {
        const readPause = barrier();
        vi.spyOn(provider, "getPayment").mockImplementation(async () => {
          await readPause.wait();
          return absent;
        });
        const reading = scenarios.read(row.id, "admin");
        await readPause.ready;
        pause.release();
        await vi.waitFor(async () =>
          expect(
            (await world.eventsOf(row.id)).some((event) =>
              event.dedupe_key?.startsWith("create:reference-created:"),
            ),
          ).toBe(true),
        );
        readPause.release();
        await reading;
      }
      await vi.waitFor(async () =>
        expect(
          (await world.eventsOf(row.id)).some((event) =>
            event.dedupe_key?.startsWith("create:reference-created:"),
          ),
        ).toBe(true),
      );
      expect(await scenarios.confirmed(row.id)).toBe(false);
      expect(await scenarios.generationConfirmed(row.id)).toBe(false);
      expect(await world.payment(row.id)).toMatchObject({
        redirect_url: null,
        needs_attention: true,
      });
      expect((await world.payment(row.id)).next_check_at).not.toBeNull();
    },
  );

  it("a mismatched late create ID invalidates an old proof while preserving the prebound identity", async () => {
    const original = provider.createPayment.bind(provider);
    vi.spyOn(provider, "createPayment").mockImplementation(async (...args) => {
      const answer = await original(...args);
      return answer.ok
        ? { ok: true, value: { ...answer.value, providerPaymentId: randomUUID() } }
        : answer;
    });
    const pause = barrier();
    provider.afterCreateTransport = pause.wait;
    const { placed, create } = await scenarios.openReference();
    const pending = create();
    await pause.ready;
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    await pending;
    world.clock.advanceMinutes(30);
    vi.spyOn(provider, "getPayment").mockResolvedValue({
      ok: false,
      reason: "not_found",
      providerCodes: ["reference_absent_authenticated"],
    });
    await scenarios.read(row.id, "admin");
    expect(await scenarios.confirmed(row.id)).toBe(true);
    pause.release();
    await vi.waitFor(async () =>
      expect(
        (await world.eventsOf(row.id)).some((event) =>
          event.dedupe_key?.startsWith("create:reference-created:"),
        ),
      ).toBe(true),
    );
    expect(await scenarios.confirmed(row.id)).toBe(false);
    expect(await scenarios.generationConfirmed(row.id)).toBe(false);
    expect(await world.payment(row.id)).toMatchObject({
      provider_payment_id: row.id,
      redirect_url: null,
      needs_attention: true,
      attention_code: "fact_not_bound",
    });
  });

  it("a local refusal after an accepted create answer cannot close the attempt as unsent", async () => {
    const row = await scenarios.creatingRow();
    const recorder = scenarios.referenceCreate();
    await recorder.record(row, {
      ok: true,
      value: {
        providerPaymentId: randomUUID(),
        redirectUrl: `https://secure.wayforpay.com/invoice/${row.id}`,
      },
    });
    expect(await world.payment(row.id)).toMatchObject({ status: "create_unknown" });
    await recorder.record(row, {
      ok: false,
      reason: "not_sent",
      providerCodes: ["create_gate_refused"],
    });
    expect((await world.payment(row.id)).status).toBe("create_unknown");
    expect(
      (await world.eventsOf(row.id)).some(
        (event) => event.dedupe_key === `system:reference-unsent:${row.id}`,
      ),
    ).toBe(false);
    expect(await scenarios.confirmed(row.id)).toBe(false);
  });

  it("a create answer for a changed binding is not applied and raises attention", async () => {
    const row = await scenarios.creatingRow();
    const captured = { ...row, amount: row.amount + 1 };
    await scenarios.referenceCreate().record(captured, {
      ok: true,
      value: {
        providerPaymentId: row.id,
        redirectUrl: `https://secure.wayforpay.com/invoice/${row.id}`,
      },
    });
    expect(await world.payment(row.id)).toMatchObject({
      status: "creating",
      redirect_url: null,
      needs_attention: true,
      attention_code: "fact_not_bound",
    });
  });
});
