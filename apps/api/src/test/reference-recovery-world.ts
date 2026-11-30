import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import { vi } from "vitest";
import { CLOCK, type Clock } from "../auth/clock.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { OrdersRepository } from "../orders/orders.repository.js";
import {
  confirmedHistory,
  PaymentAttemptSafety,
} from "../payments/attempts/payment-attempt-safety.js";
import { PaymentChanges } from "../payments/attempts/payment-changes.js";
import { PaymentsRepository, type PaymentRow } from "../payments/attempts/payments.repository.js";
import { PaymentMethodsService } from "../payments/payment-methods.service.js";
import { terminalReadClosure } from "../payments/payment-observation-policy.js";
import { PaymentReadsService } from "../payments/payment-reads.service.js";
import { ReferenceCreate } from "../payments/payment-reference-create.js";
import { PaymentProviders } from "../payments/registry/payment-providers.js";
import { PaymentWorld, type PaymentRowForTest } from "./payment-world.js";
import {
  ReferenceTestPaymentProvider,
  referenceTestPaymentProviders,
} from "./reference-provider.js";
import { TEST_PAYMENT_PROVIDER_CODE, testPaymentProviders } from "./test-payment-provider.js";

/**
 * TEST ONLY: offers the stub-only WayForPay fixture for new work. Production eligibility and admission refuse it (ADR 0062
 * §7, `STUB_ONLY_PAYMENT_PROVIDERS`); these specs exercise the stub-phase create path behind that gate. Undone by
 * `vi.restoreAllMocks()`.
 */
export function offerStubOnlyWayForPay(
  world: PaymentWorld,
  provider: ReferenceTestPaymentProvider,
): void {
  vi.spyOn(world.app.app.get(PaymentMethodsService), "effective").mockResolvedValue({
    configured: ["wayforpay"],
    providers: [{ code: "wayforpay", versionId: null, port: provider }],
    reasons: [],
  });
  const registry = world.app.app.get(PaymentProviders);
  const admit = registry.admit.bind(registry);
  // Env mode admits with no credential version (`null`); every other provider keeps the real admission.
  vi.spyOn(registry, "admit").mockImplementation((tx, code) =>
    code === "wayforpay" ? Promise.resolve(null) : admit(tx, code),
  );
  // The fixture has no installed manifest whose `locateWebhook` finds the bound attempt (the real package's path), so
  // its signed callbacks reach it through the active list, as before the stub-only gate.
  const active = registry.active.bind(registry);
  vi.spyOn(registry, "active").mockImplementation(async (executor) => [
    ...(await active(executor)),
    { code: "wayforpay", versionId: null, port: provider },
  ]);
}

/** The three paths that share `PaymentReferenceRecovery` (ADR 0062 §3). */
export type ReadPath = "job11" | "shopper" | "admin";

/**
 * TEST ONLY. Shared scenarios of the reference create recovery specs (ADR 0062 §3) against real Postgres/Redis with the
 * synthetic WayForPay-shaped reference provider; its authenticated absence is a hypothetical contract fixture, never a
 * vendor response.
 */
export async function startReferenceWorld(): Promise<{
  world: PaymentWorld;
  scenarios: ReferenceScenarios;
}> {
  const world = await PaymentWorld.start({
    extraPaymentProviders: [...testPaymentProviders(), ...referenceTestPaymentProviders()],
  });
  return { world, scenarios: new ReferenceScenarios(world) };
}

export class ReferenceScenarios {
  readonly provider: ReferenceTestPaymentProvider;

  constructor(private readonly world: PaymentWorld) {
    this.provider = world.app.app.get(ReferenceTestPaymentProvider);
  }

  private get database(): Database {
    return this.world.app.app.get<Database>(DRIZZLE);
  }

  private get repository(): PaymentsRepository {
    return this.world.app.app.get(PaymentsRepository);
  }

  reset(): void {
    this.provider.source.reset();
    this.provider.beforeCreateGate = undefined;
    this.provider.afterCreateTransport = undefined;
    this.provider.authenticatedAbsence = true;
    this.world.clock.advanceMinutes(1);
  }

  /** An unresolved prebound `create_unknown` attempt that expires in 10 minutes. */
  async unresolved(): Promise<string> {
    const world = this.world;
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

  async row(id: string): Promise<PaymentRow> {
    const row = await this.repository.findById(this.database, id);
    if (row === undefined) throw new Error("missing fixture");
    return row;
  }

  /** One reference lookup of the attempt through job 11, the shopper status read or the admin resync. */
  async read(id: string, path: ReadPath): Promise<void> {
    const row = await this.row(id);
    if (path === "job11")
      await this.world.reconcile.reconcileOne(id, this.world.clock.now(), new Set());
    else if (path === "shopper")
      await this.world.app.app.get(PaymentReadsService).refreshForShopper(row);
    else await this.world.app.app.get(PaymentReadsService).readNow(row);
  }

  /** A WayForPay order and its create call (TEST ONLY: `offerStubOnlyWayForPay`). */
  async openReference() {
    const world = this.world;
    const placed = await world.place();
    offerStubOnlyWayForPay(world, this.provider);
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

  /** A created WayForPay attempt (its CREATE answered on time). */
  async createdReference(): Promise<PaymentRowForTest> {
    const { placed, create } = await this.openReference();
    await create();
    const [row] = await this.world.paymentsOf(placed.id);
    if (row === undefined) throw new Error("missing attempt");
    return row;
  }

  /** Both test providers are enabled, so an order placed without a method must name the fake one explicitly. */
  createWithFake(placed: { id: string }) {
    return this.world.createService.createPaymentForOrder({
      orderId: placed.id,
      idempotencyKey: randomUUID(),
      createdBy: "guest",
      providerCode: TEST_PAYMENT_PROVIDER_CODE,
    });
  }

  async settled(id: string, status: string): Promise<PaymentRowForTest> {
    for (let tries = 0; tries < 100; tries++) {
      const row = await this.world.payment(id);
      if (row.status === status) return row;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`late recorder never reached ${status}`);
  }

  async confirmed(id: string): Promise<boolean | undefined> {
    const row = await this.row(id);
    return (await this.world.app.app.get(PaymentAttemptSafety).summaries(this.database, [row]))[0]
      ?.nonCollectionConfirmed;
  }

  async generationConfirmed(id: string): Promise<boolean> {
    return confirmedHistory(
      await this.row(id),
      await this.repository.listEvents(this.database, id),
    );
  }

  async polls(id: string): Promise<number> {
    return (await this.world.eventsOf(id)).filter((event) => event.source === "poll").length;
  }

  async hasEventPrefix(id: string, prefix: string): Promise<boolean> {
    return (await this.world.eventsOf(id)).some((event) => event.dedupe_key?.startsWith(prefix));
  }

  /** TEST ONLY: hypothetical post-S1 current-status semantics; the code-owned switch is blocked for WayForPay. */
  assumeS1TerminalReadSemantics(): void {
    vi.spyOn(terminalReadClosure, "allows").mockReturnValue(true);
  }

  referenceCreate(): ReferenceCreate {
    const nest = this.world.app.app;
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

  async creatingRow(): Promise<PaymentRow> {
    const id = await this.unresolved();
    await this.world.pool.query("update payment set status = 'creating' where id = $1", [id]);
    return this.row(id);
  }
}
