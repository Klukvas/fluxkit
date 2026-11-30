import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  bindFact,
  isProviderPaymentFact,
  PAYMENT_PROVIDER_TIMEOUT_MS,
  type PaymentProviderPort,
  type ProviderPaymentFact,
} from "@fluxkit/core";
import { CLOCK, type Clock } from "../auth/clock.js";
import { applyJobLimits, type JobLimits } from "../common/job-limits.js";
import { withTransaction, type Transaction } from "../common/transaction.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { OrdersRepository } from "../orders/orders.repository.js";
import { PaymentChanges, paymentStatusOf } from "./attempts/payment-changes.js";
import {
  confirmedHistory,
  isAcceptedReferenceResult,
  referenceCreateKey,
  referenceObservationKey,
} from "./attempts/payment-attempt-safety.js";
import {
  PaymentsRepository,
  type PaymentRow,
  type PaymentEventRow,
} from "./attempts/payments.repository.js";
import { PaymentFactsService, moneyOf } from "./payment-facts.service.js";
import {
  callPaymentProvider,
  describePaymentCall,
  type PaymentCallOutcome,
} from "./payment-provider-call.js";
import { PaymentProviders } from "./registry/payment-providers.js";
import { PAYMENT_TIMINGS, PAYMENTS_CONFIG, type PaymentsConfig } from "./payments-config.js";
import { scheduleAfterPoll } from "./payment-schedule.js";
import { isUnpaidReferenceStatus } from "./payment-observation-policy.js";

type ReferenceReadOutcome = PaymentCallOutcome<ProviderPaymentFact> & {
  readonly closureRecorded?: boolean;
};

/** Shared by job 11, shopper polling and admin resync. This capability never implies CREATE idempotency. */
@Injectable()
export class PaymentReferenceRecovery {
  private readonly logger = new Logger("Payments");

  constructor(
    @Inject(DRIZZLE) private readonly database: Database,
    @Inject(PaymentsRepository) private readonly payments: PaymentsRepository,
    @Inject(PaymentChanges) private readonly changes: PaymentChanges,
    @Inject(OrdersRepository) private readonly orders: OrdersRepository,
    @Inject(PaymentFactsService) private readonly facts: PaymentFactsService,
    @Inject(PaymentProviders) private readonly providers: PaymentProviders,
    @Inject(PAYMENTS_CONFIG) private readonly config: PaymentsConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async read(
    row: PaymentRow,
    provider: PaymentProviderPort,
    job: boolean,
    limits?: JobLimits,
  ): Promise<ReferenceReadOutcome> {
    const snapshot = await withTransaction(this.database, async (tx) => {
      if (limits !== undefined) await applyJobLimits(tx, limits);
      await this.orders.lockById(tx, row.orderId);
      let locked = await this.payments.lockById(tx, row.id);
      if (locked === undefined) throw new Error("Reference attempt disappeared");
      if (!sameBinding(locked, row) || locked.providerCode !== provider.code)
        throw new Error("Reference binding changed before lookup");
      await this.changes.note(tx, row.id, {
        source: "system",
        dedupeKey: referenceCreateKey(row.id),
      });
      const startedAt = this.clock.now();
      if (
        locked.status === "creating" &&
        startedAt.getTime() >= locked.createdAt.getTime() + PAYMENT_TIMINGS.createRecoveryMs
      ) {
        const moved = await this.changes.transition(tx, locked, "create_unknown", "system", {
          now: startedAt,
          columns: { nextCheckAt: startedAt },
          entry: { source: "system" },
        });
        if (!moved.ok) throw new Error("Reference crash recovery was refused");
        locked = moved.row;
      }
      return {
        row: locked,
        generation: randomUUID(),
        startedAt,
        key: referenceObservationKey(row.id, await this.payments.listEvents(tx, row.id)),
      };
    });
    const id = snapshot.row.providerPaymentId;
    if (id === null)
      return {
        kind: "failed",
        result: { ok: false, reason: "unavailable", providerCodes: ["missing_reference"] },
      };
    const call = await callPaymentProvider(
      (signal) => provider.getPayment(id, signal),
      this.config.providerTimeoutMs,
    );
    const result =
      call.result.ok && !isProviderPaymentFact(call.result.value)
        ? { ok: false as const, reason: "unavailable" as const, providerCodes: ["malformed_fact"] }
        : call.result;
    if (!result.ok) {
      const outcome = result === call.result ? call : { result, kind: "failed" as const };
      this.logger.warn(`Payment ${row.id}: reference getPayment ${describePaymentCall(outcome)}`);
    }
    const closureRecorded = await withTransaction(this.database, async (tx) => {
      if (limits !== undefined) await applyJobLimits(tx, limits);
      await this.orders.lockById(tx, row.orderId);
      const locked = await this.payments.lockById(tx, row.id);
      if (locked === undefined) throw new Error("Reference attempt disappeared");
      if (!sameBinding(locked, snapshot.row)) return;
      await this.providers.assertFactAuthority(
        tx,
        locked,
        snapshot.row.integrationCredentialVersionId,
      );
      const now = this.clock.now();
      const before = await this.payments.listEvents(tx, row.id);
      const unchanged =
        referenceObservationKey(row.id, before) === snapshot.key &&
        locked.status === snapshot.row.status;
      const afterHorizon =
        snapshot.startedAt.getTime() >=
        locked.expiresAt.getTime() +
          Math.max(PAYMENT_PROVIDER_TIMEOUT_MS, this.config.providerTimeoutMs);
      if (result.ok) {
        await this.facts.applyIn(tx, row.id, row.orderId, {
          providerCode: row.providerCode,
          fact: result.value,
          source: "poll",
          referenceLookupGeneration: snapshot.generation,
          now,
          ...(job ? { polledPaymentId: row.id } : { readPaymentId: row.id }),
        });
        const fact = result.value;
        if (
          unchanged &&
          afterHorizon &&
          (fact.status === "failed" || fact.status === "expired") &&
          bindFact(fact, {
            id: locked.id,
            providerPaymentId: id,
            amount: moneyOf(locked.amount, locked.currency),
          }).ok &&
          terminalReadConfirmsReference(locked, fact, before)
        ) {
          const current = await this.payments.lockById(tx, row.id);
          if (
            current !== undefined &&
            ["failed", "expired", "invalidated"].includes(current.status)
          ) {
            await this.proveClosed(tx, current, now);
          }
        }
        return;
      }
      // Only a trusted adapter's explicit authenticated-absence discriminator can prove absence.
      // Real WayForPay intentionally does NOT emit it before S1; generic 404/1127 stay ambiguous.
      const absent =
        result.reason === "not_found" &&
        result.providerCodes.includes("reference_absent_authenticated");
      if (
        absent &&
        unchanged &&
        afterHorizon &&
        ["creating", "create_unknown"].includes(locked.status) &&
        !contradictory(before, true)
      ) {
        await this.changes.note(tx, row.id, {
          source: "system",
          dedupeKey: `system:reference-absence:${row.id}:${randomUUID()}`,
        });
        const moved = await this.changes.transition(tx, locked, "failed", "system", {
          now,
          columns: {
            redirectUrl: null,
            failureCode: "create_unknown",
            nextCheckAt: null,
            checkAttempts: 0,
          },
          entry: { source: "system" },
        });
        if (!moved.ok) throw new Error("Reference absence closure was refused");
        await this.proveClosed(tx, moved.row, now);
        return true;
      }
      // A failed advisory read supplies no new observation and cannot erase settled refund work or a valid proof.
      if (locked.status === "succeeded" || confirmedHistory(locked, before)) return;
      const schedule = scheduleAfterPoll(
        {
          status: paymentStatusOf(locked.status),
          previousStatus: paymentStatusOf(locked.status),
          expiresAt: locked.expiresAt,
          nextCheckAt: locked.nextCheckAt,
          checkAttempts: locked.checkAttempts,
          refundStatuses: [],
          unresolvedClosed: ["failed", "expired", "invalidated"].includes(locked.status),
        },
        now,
      );
      const updated = await this.changes.update(tx, locked, schedule.schedule, now);
      if (schedule.gaveUp || (afterHorizon && (!absent || contradictory(before, true)))) {
        await this.changes.raiseAttention(tx, updated, "reconcile_gave_up", now);
      }
    });
    return { ...call, result, ...(closureRecorded === true ? { closureRecorded: true } : {}) };
  }

  private async proveClosed(tx: Transaction, row: PaymentRow, now: Date): Promise<void> {
    await this.changes.note(tx, row.id, {
      source: "system",
      dedupeKey: referenceObservationKey(row.id, await this.payments.listEvents(tx, row.id)),
    });
    await this.changes.update(
      tx,
      row,
      { redirectUrl: null, nextCheckAt: null, checkAttempts: 0 },
      now,
    );
  }
}

function sameBinding(current: PaymentRow, captured: PaymentRow): boolean {
  return (
    current.providerCode === captured.providerCode &&
    current.providerPaymentId === captured.providerPaymentId &&
    current.integrationCredentialVersionId === captured.integrationCredentialVersionId &&
    current.expiresAt.getTime() === captured.expiresAt.getTime() &&
    current.amount === captured.amount &&
    current.currency === captured.currency &&
    current.orderId === captured.orderId
  );
}

/**
 * Evidence that the reference exists or collected money. For absence any remote observation or accepted create answer
 * contradicts it; for a terminal read only an observation outside the unpaid statuses does.
 */
function contradictory(events: readonly PaymentEventRow[], absence: boolean): boolean {
  return events.some(
    (event) =>
      (absence && isAcceptedReferenceResult(event)) ||
      ((event.source === "poll" || event.source === "webhook") &&
        (absence || !isUnpaidReferenceStatus(event.providerStatus))),
  );
}

/** Current terminal confirmation at a trusted reference lookup boundary. */
export function terminalReadConfirmsReference(
  row: PaymentRow,
  fact: ProviderPaymentFact,
  events: readonly PaymentEventRow[],
): boolean {
  if (fact.status !== "failed" && fact.status !== "expired") return false;
  const remote = events.filter(
    (event) =>
      event.paymentId === row.id && (event.source === "poll" || event.source === "webhook"),
  );
  if (row.providerCode === "wayforpay")
    return fact.modifiedAt.getTime() === 0 && !contradictory(remote, false);
  // Other providers retain their actual chronology. An unchanged local generation cannot make a stale/tied read fresh.
  const at = fact.modifiedAt.getTime();
  if (row.providerModifiedAt !== null && row.providerModifiedAt.getTime() > at) return false;
  return !remote.some(
    (event) =>
      event.providerModifiedAt === null ||
      event.providerModifiedAt.getTime() > at ||
      (event.providerModifiedAt.getTime() === at && event.providerStatus !== fact.providerStatus) ||
      event.toStatus === "succeeded" ||
      (event.amount !== null && event.finalAmount !== null && event.finalAmount < event.amount) ||
      (!event.applied && event.providerStatus !== fact.providerStatus),
  );
}
