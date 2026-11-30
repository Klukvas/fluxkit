import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PaymentWorld } from "../test/payment-world.js";
import { TEST_PAYMENT_PROVIDER_CODE, testPaymentProviders } from "../test/test-payment-provider.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { PaymentsRepository } from "./attempts/payments.repository.js";
import { PaymentChanges } from "./attempts/payment-changes.js";
import { CLOCK, type Clock } from "../auth/clock.js";
import { OrdersRepository } from "../orders/orders.repository.js";
import { PaymentProviders } from "./registry/payment-providers.js";
import { ReferenceCreate } from "./payment-reference-create.js";
import { AdminPaymentsService } from "./admin/admin-payments.service.js";
import { PaymentMethodsService } from "./payment-methods.service.js";
import { confirmedHistory } from "./attempts/payment-attempt-safety.js";
import { PaymentAttemptSafety } from "./attempts/payment-attempt-safety.js";
import { PaymentReadsService } from "./payment-reads.service.js";
import { terminalReadClosure } from "./payment-observation-policy.js";
import {
  ReferenceTestPaymentProvider,
  referenceTestPaymentProviders,
} from "./test-support/reference-provider.js";

describe("reference create recovery (real Postgres/Redis; hypothetical authenticated absence)", () => {
  let world: PaymentWorld;
  let provider: ReferenceTestPaymentProvider;
  beforeAll(async () => {
    world = await PaymentWorld.start({
      extraPaymentProviders: [...testPaymentProviders(), ...referenceTestPaymentProviders()],
    });
    provider = world.app.app.get(ReferenceTestPaymentProvider);
  });
  beforeEach(() => {
    vi.restoreAllMocks();
    provider.source.reset();
    provider.beforeCreateGate = undefined;
    provider.afterCreateTransport = undefined;
    provider.authenticatedAbsence = true;
    world.clock.advanceMinutes(1);
  });
  afterAll(async () => {
    if (world !== undefined) await world.stop();
  });
  async function unresolved() {
    const placed = await world.place();
    const id = randomUUID();
    await world.pool.query(
      `insert into payment (id, order_id, provider_code, provider_payment_id, amount, currency, status, expires_at, next_check_at, created_by, idempotency_key) values ($1::uuid, $2::uuid, 'wayforpay', $1::uuid::text, $3, 'UAH', 'create_unknown', $4, $5, 'guest', $6::uuid)`,
      [
        id,
        placed.id,
        placed.total,
        new Date(world.clock.now().getTime() + 600000),
        world.clock.now(),
        randomUUID(),
      ],
    );
    return id;
  }
  async function read(id: string, path: string) {
    const repository = world.app.app.get(PaymentsRepository);
    const row = await repository.findById(world.app.app.get<Database>(DRIZZLE), id);
    if (row === undefined) throw new Error("missing fixture");
    if (path === "job11") await world.reconcile.reconcileOne(id, world.clock.now(), new Set());
    else if (path === "shopper")
      await world.app.app.get(PaymentReadsService).refreshForShopper(row);
    else await world.app.app.get(PaymentReadsService).readNow(row);
  }
  it.each(["job11", "shopper", "admin"])(
    "%s retains prebound creates before the horizon then proves absence after it",
    async (path) => {
      const id = await unresolved();
      await read(id, path);
      expect(await world.payment(id)).toMatchObject({
        status: "create_unknown",
        provider_payment_id: id,
      });
      world.clock.advanceMinutes(11);
      await read(id, path);
      expect(await world.payment(id)).toMatchObject({
        status: "failed",
        provider_payment_id: id,
        next_check_at: null,
      });
      expect(
        (await world.eventsOf(id)).some((event) =>
          event.dedupe_key?.startsWith(`system:reference-closed:${id}:`),
        ),
      ).toBe(true);
    },
  );
  function barrier() {
    let release: () => void = () => {
      throw new Error("barrier not initialized");
    };
    let entered: () => void = () => {
      throw new Error("barrier not initialized");
    };
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    return {
      ready,
      release,
      wait: async () => {
        entered();
        await waiting;
      },
    };
  }
  async function openReference() {
    const placed = await world.place();
    // TEST ONLY eligibility injection: production eligibility and real WayForPay wiring belong to step 5.
    vi.spyOn(world.app.app.get(PaymentMethodsService), "effective").mockResolvedValue({
      configured: ["wayforpay"],
      providers: [{ code: "wayforpay", versionId: null, port: provider }],
      reasons: [],
    });
    const key = randomUUID();
    const create = () =>
      world.createService.createPaymentForOrder({
        orderId: placed.id,
        idempotencyKey: key,
        createdBy: "guest",
        providerCode: "wayforpay",
      });
    return { placed, key, create };
  }
  /** Both test providers are enabled, so an order placed without a method must name the fake one explicitly. */
  function createWithFake(placed: { id: string }) {
    return world.createService.createPaymentForOrder({
      orderId: placed.id,
      idempotencyKey: randomUUID(),
      createdBy: "guest",
      providerCode: TEST_PAYMENT_PROVIDER_CODE,
    });
  }
  async function settled(id: string, status: string) {
    for (let tries = 0; tries < 100; tries++) {
      const row = await world.payment(id);
      if (row.status === status) return row;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`late recorder never reached ${status}`);
  }
  async function confirmed(id: string) {
    const repository = world.app.app.get(PaymentsRepository);
    const db = world.app.app.get<Database>(DRIZZLE);
    const row = await repository.findById(db, id);
    if (row === undefined) throw new Error("missing fixture");
    return (await world.app.app.get(PaymentAttemptSafety).summaries(db, [row]))[0]
      ?.nonCollectionConfirmed;
  }

  async function generationConfirmed(id: string) {
    const repository = world.app.app.get(PaymentsRepository);
    const db = world.app.app.get<Database>(DRIZZLE);
    const row = await repository.findById(db, id);
    if (row === undefined) throw new Error("missing fixture");
    return confirmedHistory(row, await repository.listEvents(db, id));
  }

  /** TEST ONLY: hypothetical post-S1 current-status semantics; the code-owned switch is blocked for WayForPay. */
  function assumeS1TerminalReadSemantics() {
    vi.spyOn(terminalReadClosure, "allows").mockReturnValue(true);
  }

  it.each(["job11", "shopper", "admin"])(
    "%s keeps generic not_found ambiguous after expiry plus margin",
    async (path) => {
      const id = await unresolved();
      provider.authenticatedAbsence = false;
      world.clock.advanceMinutes(11);
      await read(id, path);
      expect(await world.payment(id)).toMatchObject({
        status: "create_unknown",
        provider_payment_id: id,
        needs_attention: true,
      });
      expect(await confirmed(id)).toBe(false);
    },
  );

  it.each(["job11", "shopper", "admin"])(
    "%s refuses a pre-horizon absence read that completes after the horizon",
    async (path) => {
      const id = await unresolved();
      const release = provider.source.hold("getPayment");
      const pending = read(id, path);
      await vi.waitFor(() => expect(provider.source.calls.getPayment).toBe(1));
      world.clock.advanceMinutes(11);
      release();
      await pending;
      expect((await world.payment(id)).status).toBe("create_unknown");
      expect(await confirmed(id)).toBe(false);
    },
  );

  it.each(["closure", "expiry"])(
    "a suspended final send resumed after %s starts zero requests",
    async (mode) => {
      const pause = barrier();
      provider.beforeCreateGate = pause.wait;
      const { placed, create } = await openReference();
      const pending = create();
      await pause.ready;
      const [prebound] = await world.paymentsOf(placed.id);
      expect(prebound).toMatchObject({ status: "creating", provider_payment_id: prebound?.id });
      if (prebound === undefined) throw new Error("not prebound");
      await pending; // API timeout preserves the original worker, without resending.
      world.clock.advanceMinutes(30);
      if (mode === "closure") await read(prebound.id, "admin");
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
    const { placed, create } = await openReference();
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
    expect(await confirmed(row.id)).toBe(true);
  });

  it("a gate refusal after the API timeout changed the attempt closes it unsent and admits a new attempt", async () => {
    const pause = barrier();
    provider.beforeCreateGate = pause.wait;
    const { placed, create } = await openReference();
    const pending = create();
    await pause.ready;
    // The API timeout records create_unknown and aborts the signal while the provider still waits before its gate.
    expect((await pending).kind).toBe("provider_unavailable");
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    expect(row.status).toBe("create_unknown");
    pause.release();
    await settled(row.id, "failed");
    expect(provider.source.calls.createPayment).toBe(0);
    expect(await world.payment(row.id)).toMatchObject({
      failure_code: "create_gate_refused",
      needs_attention: false,
    });
    expect(await confirmed(row.id)).toBe(true);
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
    const { placed, create } = await openReference();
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
    await read(row.id, "job11");
    expect(await world.payment(row.id)).toMatchObject({
      status: "create_unknown",
      needs_attention: true,
    });
    expect(await confirmed(row.id)).toBe(false);
  });

  it("legacy providers keep a two-argument create, no prebound ID and dropped late results", async () => {
    const fake = world.provider();
    fake.reset();
    const createSpy = vi.spyOn(fake, "createPayment");
    const release = fake.hold("createPayment");
    const placed = await world.place();
    const result = await createWithFake(placed);
    expect(result.kind).toBe("provider_unavailable");
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(createSpy.mock.calls.map((call) => call.length)).toEqual([2]);
    expect(await world.payment(row.id)).toMatchObject({
      status: "create_unknown",
      provider_payment_id: null,
      redirect_url: null,
    });
    expect(
      (await world.eventsOf(row.id)).filter((event) =>
        /^(system:reference-|create:reference-)/.test(event.dedupe_key ?? ""),
      ),
    ).toEqual([]);
  });

  it("prebinds the same reference and captures a late URL once without a duplicate CREATE", async () => {
    const pause = barrier();
    provider.afterCreateTransport = pause.wait;
    const { placed, create } = await openReference();
    const pending = create();
    await pause.ready;
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    expect(row.provider_payment_id).toBe(row.id);
    expect(provider.source.invoices[0]?.providerPaymentId).toBe(row.id);
    expect((await pending).kind).toBe("provider_unavailable");
    expect((await world.payment(row.id)).status).toBe("create_unknown");
    pause.release();
    const recovered = await settled(row.id, "awaiting_customer");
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
      const { placed, create } = await openReference();
      const pending = create();
      await pause.ready;
      const [row] = await world.paymentsOf(placed.id);
      if (row === undefined) throw new Error("missing attempt");
      await pending;
      if (interleaving === "poll") await read(row.id, "admin");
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

  it("closes a provably local unsent create immediately despite its prebound reference", async () => {
    provider.source.failNext({ operation: "createPayment", reason: "not_sent" });
    const { placed, create } = await openReference();
    await create();
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    expect(row).toMatchObject({ status: "failed", provider_payment_id: row.id });
    expect(await confirmed(row.id)).toBe(true);
    expect(
      (await world.eventsOf(row.id)).some(
        (event) => event.dedupe_key === `system:reference-unsent:${row.id}`,
      ),
    ).toBe(true);
  });

  it("recovers crash-before-send through job11 without sending CREATE", async () => {
    const id = await unresolved();
    await world.pool.query(
      "update payment set status = 'creating', created_at = $2 where id = $1",
      [id, new Date(world.clock.now().getTime() - 180000)],
    );
    await read(id, "job11");
    expect((await world.payment(id)).status).toBe("create_unknown");
    expect(provider.source.calls.createPayment).toBe(0);
  });

  it("discovers a crash-after-send by the same prebound ID without inventing a URL", async () => {
    provider.source.failNext({
      operation: "createPayment",
      reason: "unavailable",
      afterEffect: true,
    });
    const { placed, create } = await openReference();
    await create();
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    await read(row.id, "admin");
    expect(await world.payment(row.id)).toMatchObject({
      status: "processing",
      provider_payment_id: row.id,
      redirect_url: null,
    });
    expect(provider.source.calls.createPayment).toBe(1);
  });

  it("uses the observation set for Processing -> Declined despite identical unknown clocks, then invalidates proof on a new observation", async () => {
    assumeS1TerminalReadSemantics();
    const { placed, create } = await openReference();
    await create();
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    await read(row.id, "admin");
    provider.source.setStatus(row.id, "failed");
    await world.webhook(provider.webhookFor(row.id), { provider: "wayforpay" });
    expect(await confirmed(row.id)).toBe(false); // callback alone never unlocks replacement
    world.clock.advanceMinutes(30);
    await read(row.id, "admin");
    expect(await confirmed(row.id)).toBe(true);
    provider.source.setUnknownStatus(row.id, "RefundInProcessing");
    await world.webhook(provider.webhookFor(row.id), { provider: "wayforpay" });
    expect(await confirmed(row.id)).toBe(false);
    expect((await world.payment(row.id)).next_check_at).not.toBeNull();
  });

  it.each(["job11", "shopper", "admin"])(
    "%s polling before the paused transport cannot close or prevent the original CREATE",
    async (path) => {
      const pause = barrier();
      provider.beforeCreateGate = pause.wait;
      const { placed, create } = await openReference();
      const pending = create();
      await pause.ready;
      const [row] = await world.paymentsOf(placed.id);
      if (row === undefined) throw new Error("missing attempt");
      await world.pool.query("update payment set next_check_at = $2 where id = $1", [
        row.id,
        world.clock.now(),
      ]);
      await read(row.id, path);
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
    const { placed, create } = await openReference();
    const pending = create();
    await pause.ready;
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    await pending;
    provider.source.setUnknownStatus(row.id, "FutureDiagnostic");
    await read(row.id, "admin");
    expect((await world.payment(row.id)).status).toBe("create_unknown");
    pause.release();
    expect((await settled(row.id, "awaiting_customer")).redirect_url).not.toBeNull();
    expect(provider.source.calls.createPayment).toBe(1);
  });
  it("real admin resync returns the updated failed view after successful authenticated absence recovery", async () => {
    const id = await unresolved();
    world.clock.advanceMinutes(11);
    const row = await world.payment(id);
    expect(await world.app.app.get(AdminPaymentsService).resync(row.order_id, id)).toMatchObject({
      id,
      status: "failed",
    });
  });

  it.each(["requested", "unknown", "processing"])(
    "an unavailable resync preserves existing %s refund work",
    async (status) => {
      const { placed, create } = await openReference();
      await create();
      const [row] = await world.paymentsOf(placed.id);
      if (row === undefined) throw new Error("missing attempt");
      provider.source.setStatus(row.id, "succeeded");
      await world.webhook(provider.webhookFor(row.id), { provider: "wayforpay" });
      const next = new Date(world.clock.now().getTime() + 60000);
      await world.pool.query(
        "insert into payment_refund (id, payment_id, amount, currency, payment_amount, status, reason) values ($1, $2, $3, 'UAH', $3, $4, 'late_payment')",
        [randomUUID(), row.id, row.amount, status],
      );
      await world.pool.query(
        "update payment set next_check_at = $2, check_attempts = 99 where id = $1",
        [row.id, next],
      );
      provider.source.failNext({ operation: "getPayment", reason: "unavailable" });
      await read(row.id, "admin");
      expect(await world.payment(row.id)).toMatchObject({
        status: "succeeded",
        next_check_at: next,
        check_attempts: 99,
      });
    },
  );

  it.each(["before-proof", "after-proof"])(
    "a late create completion %s invalidates absence evidence without restoring its URL",
    async (ordering) => {
      const pause = barrier();
      provider.afterCreateTransport = pause.wait;
      const { placed, create } = await openReference();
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
        await read(row.id, "admin");
        expect(await confirmed(row.id)).toBe(true);
        pause.release();
      } else {
        const readPause = barrier();
        vi.spyOn(provider, "getPayment").mockImplementation(async () => {
          await readPause.wait();
          return absent;
        });
        const reading = read(row.id, "admin");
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
      expect(await confirmed(row.id)).toBe(false);
      expect(await generationConfirmed(row.id)).toBe(false);
      expect(await world.payment(row.id)).toMatchObject({
        redirect_url: null,
        needs_attention: true,
      });
      expect((await world.payment(row.id)).next_check_at).not.toBeNull();
    },
  );

  it("a fresh Processing poll repeated after Declined invalidates the proof despite the exact same sentinel fact", async () => {
    assumeS1TerminalReadSemantics();
    const { placed, create } = await openReference();
    await create();
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    await read(row.id, "admin");
    provider.source.setStatus(row.id, "failed");
    world.clock.advanceMinutes(30);
    await read(row.id, "admin");
    expect(await confirmed(row.id)).toBe(true);
    const before = (await world.eventsOf(row.id)).length;
    provider.source.setStatus(row.id, "created"); // same exact Pending/sentinel fact as the first lookup
    await read(row.id, "admin");
    expect((await world.eventsOf(row.id)).length).toBeGreaterThan(before);
    expect(await confirmed(row.id)).toBe(false);
    expect((await world.payment(row.id)).next_check_at).not.toBeNull();
  });

  it.each(["not_sent", "absence"])(
    "a generic reference-capable provider retains %s proof with a prebound UUID",
    async (scenario) => {
      const fake = world.provider();
      const capabilities = { ...fake.capabilities, referenceLookup: true };
      vi.spyOn(fake, "capabilities", "get").mockReturnValue(capabilities);
      vi.spyOn(fake, "createPayment").mockImplementation((input, signal) =>
        provider.createPayment(input, signal),
      );
      vi.spyOn(fake, "getPayment").mockImplementation((id, signal) =>
        provider.getPayment(id, signal),
      );
      if (scenario === "not_sent")
        provider.source.failNext({ operation: "createPayment", reason: "not_sent" });
      else provider.source.failNext({ operation: "createPayment", reason: "unavailable" });
      const placed = await world.place();
      const result = await createWithFake(placed);
      if (result.kind !== "provider_unavailable")
        throw new Error(`fixture create unexpectedly answered ${result.kind}`);
      const id = result.payment.paymentId;
      expect((await world.payment(id)).provider_payment_id).toBe(id);
      if (scenario === "absence") {
        world.clock.advanceMinutes(30);
        await read(id, "admin");
      }
      expect(await confirmed(id)).toBe(true);
    },
  );
  it("a repeated Processing lookup during a suspended terminal read prevents proof of that older generation", async () => {
    assumeS1TerminalReadSemantics();
    const { placed, create } = await openReference();
    await create();
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    await read(row.id, "admin");
    provider.source.setStatus(row.id, "failed");
    const terminal = provider.factOf(row.id);
    const pause = barrier();
    vi.spyOn(provider, "getPayment").mockImplementationOnce(async () => {
      await pause.wait();
      return { ok: true, value: terminal };
    });
    world.clock.advanceMinutes(30);
    const first = read(row.id, "admin");
    await pause.ready;
    provider.source.setStatus(row.id, "created");
    await read(row.id, "job11");
    pause.release();
    await first;
    expect(await confirmed(row.id)).toBe(false);
    expect((await world.payment(row.id)).next_check_at).not.toBeNull();
  });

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
    const { placed, create } = await openReference();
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
    await read(row.id, "admin");
    expect(await confirmed(row.id)).toBe(true);
    pause.release();
    await vi.waitFor(async () =>
      expect(
        (await world.eventsOf(row.id)).some((event) =>
          event.dedupe_key?.startsWith("create:reference-created:"),
        ),
      ).toBe(true),
    );
    expect(await confirmed(row.id)).toBe(false);
    expect(await generationConfirmed(row.id)).toBe(false);
    expect(await world.payment(row.id)).toMatchObject({
      provider_payment_id: row.id,
      redirect_url: null,
      needs_attention: true,
      attention_code: "fact_not_bound",
    });
  });
  it.each(["fresh", "stale", "tied"])(
    "a generic terminal lookup with %s actual-clock evidence handles provider-specific raw statuses safely",
    async (scenario) => {
      const fake = world.provider();
      const capabilities = { ...fake.capabilities, referenceLookup: true };
      vi.spyOn(fake, "capabilities", "get").mockReturnValue(capabilities);
      vi.spyOn(fake, "createPayment").mockImplementation((input, signal) =>
        provider.createPayment(input, signal),
      );
      vi.spyOn(fake, "getPayment").mockImplementation((id, signal) =>
        provider.source.getPayment(id, signal),
      );
      const placed = await world.place();
      const created = await createWithFake(placed);
      if (created.kind !== "created") throw new Error(`fixture create answered ${created.kind}`);
      const id = created.payment.paymentId;
      provider.source.setStatus(id, "processing");
      await read(id, "admin");
      const processingAt = provider.source.factOf(id).modifiedAt;
      provider.source.setStatus(id, "failed");
      if (scenario === "tied") provider.source.override(id, { modifiedAt: processingAt });
      await read(id, "admin");
      expect(await confirmed(id)).toBe(false);
      world.clock.advanceMinutes(30);
      if (scenario === "fresh") provider.source.setStatus(id, "failed");
      if (scenario === "stale")
        provider.source.override(id, { modifiedAt: new Date(processingAt.getTime() - 1) });
      await read(id, "admin");
      expect(await confirmed(id)).toBe(scenario === "fresh");
      expect(await generationConfirmed(id)).toBe(scenario === "fresh");
    },
  );

  it("blocks WayForPay terminal-read closure until S1: a fresh Declined after the horizon writes no proof", async () => {
    const { placed, create } = await openReference();
    await create();
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    await read(row.id, "admin");
    provider.source.setStatus(row.id, "failed");
    world.clock.advanceMinutes(30);
    await read(row.id, "admin");
    expect((await world.payment(row.id)).status).toBe("failed");
    expect(
      (await world.eventsOf(row.id)).some((event) =>
        event.dedupe_key?.startsWith(`system:reference-closed:${row.id}:`),
      ),
    ).toBe(false);
    expect(await confirmed(row.id)).toBe(false);
  });

  it("identical consecutive lookups share one journal row; a new observation starts a new generation", async () => {
    const { placed, create } = await openReference();
    await create();
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    const polls = async () =>
      (await world.eventsOf(row.id)).filter((event) => event.source === "poll").length;
    await read(row.id, "admin");
    await read(row.id, "admin");
    await read(row.id, "job11");
    expect(await polls()).toBe(1);
    provider.source.setStatus(row.id, "failed");
    await read(row.id, "admin");
    await read(row.id, "admin");
    expect(await polls()).toBe(2);
    // The same Pending fact as the first lookup is fresh again after Declined: it is journaled, not deduplicated.
    provider.source.setStatus(row.id, "created");
    await read(row.id, "admin");
    expect(await polls()).toBe(3);
  });

  function referenceCreate() {
    const nest = world.app.app;
    return new ReferenceCreate({
      database: nest.get<Database>(DRIZZLE),
      payments: nest.get(PaymentsRepository),
      changes: nest.get(PaymentChanges),
      orders: nest.get(OrdersRepository),
      registry: nest.get(PaymentProviders),
      clock: nest.get<Clock>(CLOCK),
      logger: new Logger("Payments"),
    });
  }
  async function creatingRow() {
    const id = await unresolved();
    await world.pool.query("update payment set status = 'creating' where id = $1", [id]);
    const row = await world.app.app
      .get(PaymentsRepository)
      .findById(world.app.app.get<Database>(DRIZZLE), id);
    if (row === undefined) throw new Error("missing fixture");
    return row;
  }

  it("a local refusal after an accepted create answer cannot close the attempt as unsent", async () => {
    const row = await creatingRow();
    const recorder = referenceCreate();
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
    expect(await confirmed(row.id)).toBe(false);
  });

  it("a create answer for a changed binding is not applied and raises attention", async () => {
    const row = await creatingRow();
    const captured = { ...row, amount: row.amount + 1 };
    await referenceCreate().record(captured, {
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

  it("the shopper status read never throws for a changed binding; it answers the stored view", async () => {
    const id = await unresolved();
    const row = await world.app.app
      .get(PaymentsRepository)
      .findById(world.app.app.get<Database>(DRIZZLE), id);
    if (row === undefined) throw new Error("missing fixture");
    const stale = { ...row, amount: row.amount + 1 };
    const answered = await world.app.app.get(PaymentReadsService).refreshForShopper(stale);
    expect(answered).toMatchObject({ id, amount: row.amount, status: "create_unknown" });
    expect(provider.source.calls.getPayment).toBe(0);
  });
});
