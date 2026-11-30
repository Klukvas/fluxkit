import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PaymentWorld } from "../test/payment-world.js";
import { testPaymentProviders } from "../test/test-payment-provider.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { PaymentsRepository } from "./attempts/payments.repository.js";
import { PaymentMethodsService } from "./payment-methods.service.js";
import { PaymentReadsService } from "./payment-reads.service.js";
import {
  ReferenceTestPaymentProvider,
  referenceTestPaymentProviders,
} from "../test/reference-provider.js";
import { offerStubOnlyWayForPay } from "../test/reference-recovery-world.js";

/**
 * ADR 0062 §3 (review R2-M3): prebinding makes `providerPaymentId` non-null while a CREATE is in flight, so a status read
 * of a young `creating` attempt must not run. A long API timeout keeps the create answer on time.
 */
describe("reference lookups during an in-flight create (real Postgres/Redis)", () => {
  let world: PaymentWorld;
  let provider: ReferenceTestPaymentProvider;
  beforeAll(async () => {
    world = await PaymentWorld.start({
      extraPaymentProviders: [...testPaymentProviders(), ...referenceTestPaymentProviders()],
      paymentCallTimeoutMs: 10_000,
    });
    provider = world.app.app.get(ReferenceTestPaymentProvider);
  });
  beforeEach(() => {
    vi.restoreAllMocks();
    // WayForPay is stub-only (ADR 0062 §7): the TEST ONLY fixture is offered explicitly, as the real gate would refuse it.
    offerStubOnlyWayForPay(world, provider);
    provider.source.reset();
    provider.beforeCreateGate = undefined;
    provider.afterCreateTransport = undefined;
    world.clock.advanceMinutes(1);
  });
  afterAll(async () => {
    if (world !== undefined) await world.stop();
  });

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

  async function read(id: string, path: string) {
    const repository = world.app.app.get(PaymentsRepository);
    const row = await repository.findById(world.app.app.get<Database>(DRIZZLE), id);
    if (row === undefined) throw new Error("missing fixture");
    if (path === "job11") {
      // Due now only by hand: job 11 normally reaches a creating attempt after its create-recovery time.
      await world.pool.query("update payment set next_check_at = $2 where id = $1", [
        id,
        world.clock.now(),
      ]);
      await world.reconcile.reconcileOne(id, world.clock.now(), new Set());
    } else if (path === "shopper") {
      await world.app.app.get(PaymentReadsService).refreshForShopper(row);
    } else {
      await world.app.app.get(PaymentReadsService).readNow(row);
    }
  }

  it.each(["job11", "shopper", "admin"])(
    "%s reading while the CREATE answer is in flight keeps the on-time URL",
    async (path) => {
      const placed = await world.place();
      // TEST ONLY eligibility injection, as in payments-reference-recovery.spec.ts.
      vi.spyOn(world.app.app.get(PaymentMethodsService), "effective").mockResolvedValue({
        configured: ["wayforpay"],
        providers: [{ code: "wayforpay", versionId: null, port: provider }],
        reasons: [],
      });
      const pause = barrier();
      // The invoice already exists at the provider; only its answer has not reached the API yet.
      provider.afterCreateTransport = pause.wait;
      const pending = world.createService.createPaymentForOrder({
        orderId: placed.id,
        idempotencyKey: randomUUID(),
        createdBy: "guest",
        providerCode: "wayforpay",
      });
      await pause.ready;
      const [row] = await world.paymentsOf(placed.id);
      if (row === undefined) throw new Error("missing attempt");
      await read(row.id, path);
      expect(provider.source.calls.getPayment).toBe(0);
      expect((await world.payment(row.id)).status).toBe("creating");
      pause.release();
      const created = await pending;
      expect(created).toMatchObject({
        kind: "created",
        payment: {
          status: "awaiting_customer",
          redirectUrl: `https://secure.wayforpay.com/invoice/${row.id}`,
        },
      });
    },
  );
});
