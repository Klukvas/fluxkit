import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaymentWorld } from "../test/payment-world.js";
import type { ReferenceTestPaymentProvider } from "../test/reference-provider.js";
import { startReferenceWorld, type ReferenceScenarios } from "../test/reference-recovery-world.js";
import { AdminPaymentsService } from "./admin/admin-payments.service.js";
import { PaymentReadsService } from "./payment-reads.service.js";

/**
 * ADR 0062 §3 against real Postgres/Redis: lost-create recovery by the prebound reference and the expiry-plus-margin
 * horizon of the three lookup paths. Authenticated absence is a hypothetical contract fixture, never a vendor answer.
 * The create fence lives in `payments-reference-create-fence.spec.ts`, observation generations in
 * `payments-reference-generation.spec.ts`.
 */
describe("reference create recovery (real Postgres/Redis; hypothetical authenticated absence)", () => {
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

  it.each(["job11", "shopper", "admin"] as const)(
    "%s retains prebound creates before the horizon then proves absence after it",
    async (path) => {
      const id = await scenarios.unresolved();
      await scenarios.read(id, path);
      expect(await world.payment(id)).toMatchObject({
        status: "create_unknown",
        provider_payment_id: id,
      });
      world.clock.advanceMinutes(11);
      await scenarios.read(id, path);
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

  it.each(["job11", "shopper", "admin"] as const)(
    "%s keeps generic not_found ambiguous after expiry plus margin",
    async (path) => {
      const id = await scenarios.unresolved();
      provider.authenticatedAbsence = false;
      world.clock.advanceMinutes(11);
      await scenarios.read(id, path);
      expect(await world.payment(id)).toMatchObject({
        status: "create_unknown",
        provider_payment_id: id,
        needs_attention: true,
      });
      expect(await scenarios.confirmed(id)).toBe(false);
    },
  );

  it.each(["job11", "shopper", "admin"] as const)(
    "%s refuses a pre-horizon absence read that completes after the horizon",
    async (path) => {
      const id = await scenarios.unresolved();
      const release = provider.source.hold("getPayment");
      const pending = scenarios.read(id, path);
      await vi.waitFor(() => expect(provider.source.calls.getPayment).toBe(1));
      world.clock.advanceMinutes(11);
      release();
      await pending;
      expect((await world.payment(id)).status).toBe("create_unknown");
      expect(await scenarios.confirmed(id)).toBe(false);
    },
  );

  it("legacy providers keep a two-argument create, no prebound ID and dropped late results", async () => {
    const fake = world.provider();
    fake.reset();
    const createSpy = vi.spyOn(fake, "createPayment");
    const release = fake.hold("createPayment");
    const placed = await world.place();
    const result = await scenarios.createWithFake(placed);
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

  it("closes a provably local unsent create immediately despite its prebound reference", async () => {
    provider.source.failNext({ operation: "createPayment", reason: "not_sent" });
    const { placed, create } = await scenarios.openReference();
    await create();
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    expect(row).toMatchObject({ status: "failed", provider_payment_id: row.id });
    expect(await scenarios.confirmed(row.id)).toBe(true);
    expect(
      (await world.eventsOf(row.id)).some(
        (event) => event.dedupe_key === `system:reference-unsent:${row.id}`,
      ),
    ).toBe(true);
  });

  it("recovers crash-before-send through job11 without sending CREATE", async () => {
    const id = await scenarios.unresolved();
    await world.pool.query(
      "update payment set status = 'creating', created_at = $2 where id = $1",
      [id, new Date(world.clock.now().getTime() - 180000)],
    );
    await scenarios.read(id, "job11");
    expect((await world.payment(id)).status).toBe("create_unknown");
    expect(provider.source.calls.createPayment).toBe(0);
  });

  it("discovers a crash-after-send by the same prebound ID without inventing a URL", async () => {
    provider.source.failNext({
      operation: "createPayment",
      reason: "unavailable",
      afterEffect: true,
    });
    const { placed, create } = await scenarios.openReference();
    await create();
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    await scenarios.read(row.id, "admin");
    expect(await world.payment(row.id)).toMatchObject({
      status: "processing",
      provider_payment_id: row.id,
      redirect_url: null,
    });
    expect(provider.source.calls.createPayment).toBe(1);
  });

  it("real admin resync returns the updated failed view after successful authenticated absence recovery", async () => {
    const id = await scenarios.unresolved();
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
      const { placed, create } = await scenarios.openReference();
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
      await scenarios.read(row.id, "admin");
      expect(await world.payment(row.id)).toMatchObject({
        status: "succeeded",
        next_check_at: next,
        check_attempts: 99,
      });
    },
  );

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
      const result = await scenarios.createWithFake(placed);
      if (result.kind !== "provider_unavailable")
        throw new Error(`fixture create unexpectedly answered ${result.kind}`);
      const id = result.payment.paymentId;
      expect((await world.payment(id)).provider_payment_id).toBe(id);
      if (scenario === "absence") {
        world.clock.advanceMinutes(30);
        await scenarios.read(id, "admin");
      }
      expect(await scenarios.confirmed(id)).toBe(true);
    },
  );

  it("the shopper status read never throws for a changed binding; it answers the stored view", async () => {
    const id = await scenarios.unresolved();
    const row = await scenarios.row(id);
    const stale = { ...row, amount: row.amount + 1 };
    const answered = await world.app.app.get(PaymentReadsService).refreshForShopper(stale);
    expect(answered).toMatchObject({ id, amount: row.amount, status: "create_unknown" });
    expect(provider.source.calls.getPayment).toBe(0);
  });
});
