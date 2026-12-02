import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  bindFact,
  isProviderPaymentFact,
  paymentProviderFailure,
  REFERENCE_ABSENT_AUTHENTICATED,
  type PaymentProviderFailure,
  type PaymentProviderPort,
  type ProviderPaymentFact,
} from "@fluxkit/core";
import { CLOCK, type Clock } from "../auth/clock.js";
import { retryOnDeadlock } from "../common/deadlock-retry.js";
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
import { PaymentFactsService, moneyOf, pollDedupeKey } from "./payment-facts.service.js";
import {
  callPaymentProvider,
  describePaymentCall,
  type PaymentCallOutcome,
} from "./payment-provider-call.js";
import { PaymentProviders } from "./registry/payment-providers.js";
import {
  PAYMENT_TIMINGS,
  PAYMENTS_CONFIG,
  referenceRecoveryMarginMs,
  type PaymentsConfig,
} from "./payments-config.js";
import { scheduleAfterPoll } from "./payment-schedule.js";
import {
  isUnpaidReferenceStatus,
  STATUS_PRECEDENCE_PROVIDER,
  terminalReadClosure,
} from "./payment-observation-policy.js";

type ReferenceReadOutcome = PaymentCallOutcome<ProviderPaymentFact> & {
  readonly closureRecorded?: boolean;
  /** A `creating` attempt younger than the create-recovery time: its CREATE may still be in flight, nothing was read. */
  readonly createInFlight?: boolean;
};

/** The attempt and its journal before the lookup; the later locked recheck compares against it (ADR 0062 §3). */
interface LookupSnapshot {
  readonly row: PaymentRow;
  readonly events: readonly PaymentEventRow[];
  readonly startedAt: Date;
  readonly key: string;
}

/** What the locked settle step knows about the attempt after the lookup. */
interface SettleContext {
  readonly locked: PaymentRow;
  readonly before: readonly PaymentEventRow[];
  readonly now: Date;
  /** No observation, create completion or status change since the snapshot. */
  readonly unchanged: boolean;
  /** The lookup started at or after `expiresAt + margin`. */
  readonly afterHorizon: boolean;
}

const CREATE_IN_FLIGHT: ReferenceReadOutcome = {
  kind: "failed",
  result: paymentProviderFailure("unavailable", { providerCodes: ["create_in_flight"] }),
  createInFlight: true,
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

  /**
   * One reference lookup (ADR 0062 §3): snapshot, provider read with no transaction open, then one locked settle step.
   * A `creating` attempt is read only once abandoned (past the create-recovery time); a younger one answers
   * `createInFlight` and the stored view stays, so a read can never pre-empt the on-time URL of its own CREATE.
   */
  async read(
    row: PaymentRow,
    provider: PaymentProviderPort,
    job: boolean,
    limits?: JobLimits,
  ): Promise<ReferenceReadOutcome> {
    const snapshot = await this.snapshot(row, provider, limits);
    if (snapshot === undefined) return CREATE_IN_FLIGHT;
    const id = snapshot.row.providerPaymentId;
    if (id === null)
      return {
        kind: "failed",
        result: { ok: false, reason: "unavailable", providerCodes: ["missing_reference"] },
      };
    const call = await this.lookup(row.id, provider, id);
    const closureRecorded = await this.inTransaction(limits, (tx) =>
      this.settle(tx, snapshot, call, job, id),
    );
    return closureRecorded ? { ...call, closureRecorded: true } : call;
  }

  /**
   * Reads the attempt and its journal without row locks; the locked path runs only when something must be written (the
   * durable capability note is missing, or an abandoned `creating` becomes `create_unknown`). `undefined`: in flight.
   */
  private async snapshot(
    row: PaymentRow,
    provider: PaymentProviderPort,
    limits: JobLimits | undefined,
  ): Promise<LookupSnapshot | undefined> {
    const observed = await this.inTransaction(limits, async (tx) => ({
      row: checkedBinding(await this.payments.findById(tx, row.id), row, provider),
      events: await this.payments.listEvents(tx, row.id),
    }));
    const startedAt = this.clock.now();
    if (isCreateInFlight(observed.row, startedAt)) return undefined;
    if (observed.row.status !== "creating" && hasCreateNote(row.id, observed.events))
      return snapshotOf(observed.row, observed.events, startedAt);
    return this.inTransaction(limits, async (tx) => {
      await this.orders.lockById(tx, row.orderId);
      let locked = checkedBinding(await this.payments.lockById(tx, row.id), row, provider);
      const now = this.clock.now();
      if (isCreateInFlight(locked, now)) return undefined;
      await this.changes.note(tx, row.id, {
        source: "system",
        dedupeKey: referenceCreateKey(row.id),
      });
      if (locked.status === "creating") locked = await this.closeAbandonedCreate(tx, locked, now);
      return snapshotOf(locked, await this.payments.listEvents(tx, row.id), now);
    });
  }

  private async closeAbandonedCreate(
    tx: Transaction,
    locked: PaymentRow,
    now: Date,
  ): Promise<PaymentRow> {
    const moved = await this.changes.transition(tx, locked, "create_unknown", "system", {
      now,
      columns: { nextCheckAt: now },
      entry: { source: "system" },
    });
    if (!moved.ok) throw new Error("Reference crash recovery was refused");
    return moved.row;
  }

  private async lookup(
    paymentId: string,
    provider: PaymentProviderPort,
    providerPaymentId: string,
  ): Promise<PaymentCallOutcome<ProviderPaymentFact>> {
    const call = await callPaymentProvider(
      (signal) => provider.getPayment(providerPaymentId, signal),
      this.config.providerTimeoutMs,
    );
    const outcome: PaymentCallOutcome<ProviderPaymentFact> =
      call.result.ok && !isProviderPaymentFact(call.result.value)
        ? {
            kind: "failed",
            result: { ok: false, reason: "unavailable", providerCodes: ["malformed_fact"] },
          }
        : call;
    if (!outcome.result.ok)
      this.logger.warn(
        `Payment ${paymentId}: reference getPayment ${describePaymentCall(outcome)}`,
      );
    return outcome;
  }

  /** Under order -> attempt locks: recheck the snapshot, then apply the read or its failure. `true`: absence closed it. */
  private async settle(
    tx: Transaction,
    snapshot: LookupSnapshot,
    call: PaymentCallOutcome<ProviderPaymentFact>,
    job: boolean,
    providerPaymentId: string,
  ): Promise<boolean> {
    const captured = snapshot.row;
    await this.orders.lockById(tx, captured.orderId);
    const locked = await this.payments.lockById(tx, captured.id);
    if (locked === undefined) throw new Error("Reference attempt disappeared");
    if (!sameBinding(locked, captured)) return false;
    await this.providers.assertFactAuthority(tx, locked, captured.integrationCredentialVersionId);
    const before = await this.payments.listEvents(tx, captured.id);
    const context: SettleContext = {
      locked,
      before,
      now: this.clock.now(),
      unchanged:
        referenceObservationKey(captured.id, before) === snapshot.key &&
        locked.status === captured.status,
      afterHorizon:
        snapshot.startedAt.getTime() >=
        locked.expiresAt.getTime() + referenceRecoveryMarginMs(this.config),
    };
    if (call.result.ok) {
      await this.applyRead(tx, snapshot, context, call.result.value, job, providerPaymentId);
      return false;
    }
    return this.applyFailure(tx, context, call.result);
  }

  private async applyRead(
    tx: Transaction,
    snapshot: LookupSnapshot,
    context: SettleContext,
    fact: ProviderPaymentFact,
    job: boolean,
    providerPaymentId: string,
  ): Promise<void> {
    const { id, orderId, providerCode } = snapshot.row;
    await this.facts.applyIn(tx, id, orderId, {
      providerCode,
      fact,
      source: "poll",
      // The LOCKED journal, never the snapshot: an observation journaled while the lookup ran (a callback) must start a
      // new generation, or a repeated fact would be deduplicated and its contradiction lost (ADR 0062 Open question 3).
      referenceLookupGeneration: referenceLookupGeneration(
        id,
        context.before,
        fact,
        context.afterHorizon,
      ),
      now: context.now,
      ...(job ? { polledPaymentId: id } : { readPaymentId: id }),
    });
    if (!confirmsByTerminalRead(context, fact, providerPaymentId)) return;
    const current = await this.payments.lockById(tx, id);
    if (current !== undefined && ["failed", "expired", "invalidated"].includes(current.status)) {
      await this.proveClosed(tx, current, context.now);
    }
  }

  /**
   * Only a trusted adapter's explicit authenticated-absence code can prove absence; real WayForPay does NOT emit it before
   * S1, and generic 404/1127 stay ambiguous. Any other failure backs off and, after the horizon, raises attention.
   */
  private async applyFailure(
    tx: Transaction,
    context: SettleContext,
    failure: PaymentProviderFailure,
  ): Promise<boolean> {
    const { locked, before, now, unchanged, afterHorizon } = context;
    const absent =
      failure.reason === "not_found" &&
      failure.providerCodes.includes(REFERENCE_ABSENT_AUTHENTICATED);
    if (
      absent &&
      unchanged &&
      afterHorizon &&
      ["creating", "create_unknown"].includes(locked.status) &&
      !contradictory(before, true)
    ) {
      await this.closeAbsent(tx, locked, now);
      return true;
    }
    // A failed advisory read supplies no new observation and cannot erase settled refund work or a valid proof.
    if (locked.status === "succeeded" || confirmedHistory(locked, before)) return false;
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
    // Before the horizon an unanswered or ambiguous read only backs off; attention comes when the schedule gives up.
    if (schedule.gaveUp || (afterHorizon && (!absent || contradictory(before, true)))) {
      await this.changes.raiseAttention(tx, updated, "reconcile_gave_up", now);
    }
    return false;
  }

  private async closeAbsent(tx: Transaction, locked: PaymentRow, now: Date): Promise<void> {
    await this.changes.note(tx, locked.id, {
      source: "system",
      dedupeKey: `system:reference-absence:${locked.id}:${randomUUID()}`,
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

  private inTransaction<T>(
    limits: JobLimits | undefined,
    work: (tx: Transaction) => Promise<T>,
  ): Promise<T> {
    return retryOnDeadlock(
      () =>
        withTransaction(this.database, async (tx) => {
          if (limits !== undefined) await applyJobLimits(tx, limits);
          return work(tx);
        }),
      (message) => this.logger.warn(message),
    );
  }
}

function checkedBinding(
  current: PaymentRow | undefined,
  captured: PaymentRow,
  provider: PaymentProviderPort,
): PaymentRow {
  if (current === undefined) throw new Error("Reference attempt disappeared");
  if (!sameBinding(current, captured) || current.providerCode !== provider.code)
    throw new Error("Reference binding changed before lookup");
  return current;
}

function isCreateInFlight(row: PaymentRow, now: Date): boolean {
  return (
    row.status === "creating" &&
    now.getTime() < row.createdAt.getTime() + PAYMENT_TIMINGS.createRecoveryMs
  );
}

function hasCreateNote(paymentId: string, events: readonly PaymentEventRow[]): boolean {
  return events.some(
    (event) => event.source === "system" && event.dedupeKey === referenceCreateKey(paymentId),
  );
}

function snapshotOf(
  row: PaymentRow,
  events: readonly PaymentEventRow[],
  startedAt: Date,
): LookupSnapshot {
  return { row, events, startedAt, key: referenceObservationKey(row.id, events) };
}

/**
 * The deterministic poll generation of one lookup (ADR 0062 §3, Open question 3): the observation-set key of the journal
 * read under the settle step's locks, plus the horizon side. A read identical to the latest observation reuses that observation's generation, so repeats share one
 * journal row; anything observed in between, or crossing the horizon, gives a new generation and a new row.
 */
export function referenceLookupGeneration(
  paymentId: string,
  events: readonly PaymentEventRow[],
  fact: ProviderPaymentFact,
  afterHorizon: boolean,
): string {
  const side = afterHorizon ? "after-horizon" : "before-horizon";
  const generationOf = (set: readonly PaymentEventRow[]) =>
    `${referenceObservationKey(paymentId, set)}:${side}`;
  const without = (excluded: PaymentEventRow) => events.filter((event) => event !== excluded);
  // A poll row whose key equals this fact's key over "everything but itself" was the latest observation of this fact.
  const repeated = events.find(
    (event) =>
      event.paymentId === paymentId &&
      event.source === "poll" &&
      event.dedupeKey === pollDedupeKey(paymentId, fact, generationOf(without(event))),
  );
  return generationOf(repeated === undefined ? events : without(repeated));
}

/** ADR 0062 §3: a fresh bound terminal read after the horizon, with nothing new since the snapshot. */
function confirmsByTerminalRead(
  context: SettleContext,
  fact: ProviderPaymentFact,
  providerPaymentId: string,
): boolean {
  const { locked } = context;
  return (
    terminalReadClosure.allows(locked.providerCode) &&
    context.unchanged &&
    context.afterHorizon &&
    (fact.status === "failed" || fact.status === "expired") &&
    bindFact(fact, {
      id: locked.id,
      providerPaymentId,
      amount: moneyOf(locked.amount, locked.currency),
    }).ok &&
    terminalReadConfirmsReference(locked, fact, context.before)
  );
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
  if (row.providerCode === STATUS_PRECEDENCE_PROVIDER)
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
