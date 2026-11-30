import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { barrier } from "../test/barrier.js";
import type { PaymentWorld } from "../test/payment-world.js";
import type { ReferenceTestPaymentProvider } from "../test/reference-provider.js";
import { startReferenceWorld, type ReferenceScenarios } from "../test/reference-recovery-world.js";

/**
 * ADR 0062 §3 and Open question 3 against real Postgres/Redis: unknown-clock observation sets, lookup generations,
 * terminal-read proof and its invalidation. Synthetic WayForPay-shaped fixtures; S1 semantics are assumed only where a
 * test says so.
 */
describe("reference observation generations (real Postgres/Redis)", () => {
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

  it("uses the observation set for Processing -> Declined despite identical unknown clocks, then invalidates proof on a new observation", async () => {
    scenarios.assumeS1TerminalReadSemantics();
    const { placed, create } = await scenarios.openReference();
    await create();
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    await scenarios.read(row.id, "admin");
    provider.source.setStatus(row.id, "failed");
    await world.webhook(provider.webhookFor(row.id), { provider: "wayforpay" });
    expect(await scenarios.confirmed(row.id)).toBe(false); // callback alone never unlocks replacement
    world.clock.advanceMinutes(30);
    await scenarios.read(row.id, "admin");
    expect(await scenarios.confirmed(row.id)).toBe(true);
    provider.source.setUnknownStatus(row.id, "RefundInProcessing");
    await world.webhook(provider.webhookFor(row.id), { provider: "wayforpay" });
    expect(await scenarios.confirmed(row.id)).toBe(false);
    expect((await world.payment(row.id)).next_check_at).not.toBeNull();
  });

  it("a fresh Processing poll repeated after Declined invalidates the proof despite the exact same sentinel fact", async () => {
    scenarios.assumeS1TerminalReadSemantics();
    const { placed, create } = await scenarios.openReference();
    await create();
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    await scenarios.read(row.id, "admin");
    provider.source.setStatus(row.id, "failed");
    world.clock.advanceMinutes(30);
    await scenarios.read(row.id, "admin");
    expect(await scenarios.confirmed(row.id)).toBe(true);
    const before = (await world.eventsOf(row.id)).length;
    provider.source.setStatus(row.id, "created"); // same exact Pending/sentinel fact as the first lookup
    await scenarios.read(row.id, "admin");
    expect((await world.eventsOf(row.id)).length).toBeGreaterThan(before);
    expect(await scenarios.confirmed(row.id)).toBe(false);
    expect((await world.payment(row.id)).next_check_at).not.toBeNull();
  });

  it("a repeated Processing lookup during a suspended terminal read prevents proof of that older generation", async () => {
    scenarios.assumeS1TerminalReadSemantics();
    const { placed, create } = await scenarios.openReference();
    await create();
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    await scenarios.read(row.id, "admin");
    provider.source.setStatus(row.id, "failed");
    const terminal = provider.factOf(row.id);
    const pause = barrier();
    vi.spyOn(provider, "getPayment").mockImplementationOnce(async () => {
      await pause.wait();
      return { ok: true, value: terminal };
    });
    world.clock.advanceMinutes(30);
    const first = scenarios.read(row.id, "admin");
    await pause.ready;
    provider.source.setStatus(row.id, "created");
    await scenarios.read(row.id, "job11");
    pause.release();
    await first;
    expect(await scenarios.confirmed(row.id)).toBe(false);
    expect((await world.payment(row.id)).next_check_at).not.toBeNull();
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
      const created = await scenarios.createWithFake(placed);
      if (created.kind !== "created") throw new Error(`fixture create answered ${created.kind}`);
      const id = created.payment.paymentId;
      provider.source.setStatus(id, "processing");
      await scenarios.read(id, "admin");
      const processingAt = provider.source.factOf(id).modifiedAt;
      provider.source.setStatus(id, "failed");
      if (scenario === "tied") provider.source.override(id, { modifiedAt: processingAt });
      await scenarios.read(id, "admin");
      expect(await scenarios.confirmed(id)).toBe(false);
      world.clock.advanceMinutes(30);
      if (scenario === "fresh") provider.source.setStatus(id, "failed");
      if (scenario === "stale")
        provider.source.override(id, { modifiedAt: new Date(processingAt.getTime() - 1) });
      await scenarios.read(id, "admin");
      expect(await scenarios.confirmed(id)).toBe(scenario === "fresh");
      expect(await scenarios.generationConfirmed(id)).toBe(scenario === "fresh");
    },
  );

  it("blocks WayForPay terminal-read closure until S1: a fresh Declined after the horizon writes no proof", async () => {
    const { placed, create } = await scenarios.openReference();
    await create();
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    await scenarios.read(row.id, "admin");
    provider.source.setStatus(row.id, "failed");
    world.clock.advanceMinutes(30);
    await scenarios.read(row.id, "admin");
    expect((await world.payment(row.id)).status).toBe("failed");
    expect(
      (await world.eventsOf(row.id)).some((event) =>
        event.dedupe_key?.startsWith(`system:reference-closed:${row.id}:`),
      ),
    ).toBe(false);
    expect(await scenarios.confirmed(row.id)).toBe(false);
  });

  it("identical consecutive lookups share one journal row; a new observation starts a new generation", async () => {
    const { placed, create } = await scenarios.openReference();
    await create();
    const [row] = await world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    const polls = async () =>
      (await world.eventsOf(row.id)).filter((event) => event.source === "poll").length;
    await scenarios.read(row.id, "admin");
    await scenarios.read(row.id, "admin");
    await scenarios.read(row.id, "job11");
    expect(await polls()).toBe(1);
    provider.source.setStatus(row.id, "failed");
    await scenarios.read(row.id, "admin");
    await scenarios.read(row.id, "admin");
    expect(await polls()).toBe(2);
    // The same Pending fact as the first lookup is fresh again after Declined: it is journaled, not deduplicated.
    provider.source.setStatus(row.id, "created");
    await scenarios.read(row.id, "admin");
    expect(await polls()).toBe(3);
  });

  it("a lookup that straddles a signed Declined is a new observation: its repeated Processing is journaled with attention", async () => {
    const row = await scenarios.createdReference();
    await scenarios.read(row.id, "admin");
    const before = await scenarios.polls(row.id);
    const processing = provider.factOf(row.id);
    const pause = barrier();
    vi.spyOn(provider, "getPayment").mockImplementationOnce(async () => {
      await pause.wait();
      return { ok: true, value: processing };
    });
    const reading = scenarios.read(row.id, "admin");
    await pause.ready;
    provider.source.setStatus(row.id, "failed");
    expect(
      (await world.webhook(provider.webhookFor(row.id), { provider: "wayforpay" })).status,
    ).toBe(200);
    expect(await world.payment(row.id)).toMatchObject({ status: "failed", needs_attention: false });
    pause.release();
    await reading;
    // The same Processing fact as the first lookup, but the generation now includes the Declined callback.
    expect(await scenarios.polls(row.id)).toBe(before + 1);
    expect(await world.payment(row.id)).toMatchObject({
      status: "failed",
      needs_attention: true,
      attention_code: "unexpected_provider_status",
    });
    expect(await scenarios.generationConfirmed(row.id)).toBe(false);
  });
});
