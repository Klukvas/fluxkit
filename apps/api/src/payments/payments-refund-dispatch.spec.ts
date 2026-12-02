import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaymentProviderResult, ProviderRefundStatus } from "@fluxkit/core";
import type { PaymentWorld } from "../test/payment-world.js";
import {
  evidence,
  PAST_WINDOW_MINUTES,
  startRefundWorld,
  type RefundScenarios,
} from "../test/refund-world.js";

/** Shorter than the fixture's answer would ever take, so a provider that never answers times out quickly. */
const CALL_TIMEOUT_MS = 1_000;

/**
 * ADR 0062 §5 dispatch-gate evidence against real Postgres/Redis with the TEST-ONLY WayForPay-shaped fixture provider
 * (synthetic, not vendor evidence): only a gate that refused before transport proves a refund unsent, and the send
 * deadline and the resolution window are measured on the database clock (no fake database clock in this spec).
 */
describe("refund dispatch gate (real Postgres/Redis)", () => {
  let world: PaymentWorld;
  let scenarios: RefundScenarios;

  beforeAll(async () => {
    ({ world, scenarios } = await startRefundWorld({ paymentCallTimeoutMs: CALL_TIMEOUT_MS }));
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    scenarios.reset();
  });

  afterAll(async () => {
    if (world !== undefined) await world.stop();
  });

  it.each(["timed_out", "threw"] as const)(
    "a provider that transmits outside its dispatch gate and then %s leaves the refund unknown and never claims it again",
    async (ending) => {
      const target = await scenarios.requested();
      const { provider } = scenarios;
      // TEST ONLY mutant breaking the port obligation: it is given the gate but transmits without starting it.
      vi.spyOn(provider, "refund").mockImplementation(async (input, signal) => {
        void provider.source.refund(input, signal);
        if (ending === "threw") throw new Error("connection reset after the request was written");
        return new Promise<PaymentProviderResult<{ status: ProviderRefundStatus }>>(
          () => undefined,
        );
      });

      expect(await world.refunds.sendRefund(target.refundId, world.clock.now())).toEqual({
        kind: "unknown",
      });
      expect(await scenarios.refundRow(target.refundId)).toMatchObject({ status: "unknown" });
      expect(await world.refunds.sendRefund(target.refundId, world.clock.now())).toEqual({
        kind: "skipped",
      });
      await world.job11(new Date(world.clock.now().getTime() + 3_600_000));
      expect(scenarios.transportsOf(target.paymentId)).toBe(1);
      expect(await scenarios.sendJournal(target.paymentId, target.refundId)).toEqual({
        claims: [`system:refund-send:${target.refundId}:1`],
        retries: [],
      });
    },
  );

  it("an API clock running ahead of the database still sends inside the claim's database-time deadline", async () => {
    const target = await scenarios.requested();
    // More than the 2-minute send deadline ahead of the database, which stamped the claim.
    world.clock.advanceMinutes(2.5);
    expect(await world.refunds.sendRefund(target.refundId, world.clock.now())).toEqual({
      kind: "answered",
      status: "succeeded",
    });
    expect(scenarios.transportsOf(target.paymentId)).toBe(1);
  });

  it("an API clock running ahead of the database cannot open the resolution window early", async () => {
    const target = await scenarios.uncertain();
    world.clock.advanceMinutes(PAST_WINDOW_MINUTES);
    const early = await scenarios.resolve(target.paymentId, target.refundId, evidence("succeeded"));
    expect(early.status).toBe(409);
    expect(early.body.rule).toBe("refund_resolution_not_allowed");
    expect(await scenarios.refundRow(target.refundId)).toMatchObject({
      status: "unknown",
      resolution_outcome: null,
    });
  });
});
