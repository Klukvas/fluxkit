import { createHash } from "node:crypto";
import type { Logger } from "@nestjs/common";
import {
  paymentProviderFailure,
  PROVIDER_PAYMENT_ID_PATTERN,
  type IntegrationTransportGate,
  type PaymentCreated,
  type PaymentProviderResult,
  type ProviderAbortSignal,
} from "@fluxkit/core";
import type { Clock } from "../auth/clock.js";
import { retryOnDeadlock } from "../common/deadlock-retry.js";
import { withTransaction, type Transaction } from "../common/transaction.js";
import type { Database } from "../database/database.module.js";
import type { OrdersRepository } from "../orders/orders.repository.js";
import {
  isAcceptedReferenceResult,
  referenceResultKey,
  referenceUnsentKey,
} from "./attempts/payment-attempt-safety.js";
import type { PaymentChanges } from "./attempts/payment-changes.js";
import type {
  PaymentEventRow,
  PaymentRow,
  PaymentsRepository,
} from "./attempts/payments.repository.js";
import { isRecognisedReferenceStatus } from "./payment-observation-policy.js";
import { errorNameOf } from "./payment-provider-call.js";
import type { PaymentProviders } from "./registry/payment-providers.js";

/** The local `not_sent` code of a create the fence refused before its transport started (ADR 0062 §3). */
export const CREATE_GATE_REFUSED = "create_gate_refused";

const MAX_PAGE_URL_LENGTH = 2048;

/** A provider's page URL may reach a browser only as `https`, visible ASCII, at most 2048 characters (decision 14). */
function isSafePageUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_PAGE_URL_LENGTH || !/^[!-~]+$/.test(value)) {
    return false;
  }
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/** An `ok` answer whose id or page URL is unusable is a malformed answer: `unavailable`, so `create_unknown`. */
export function checkCreated(
  result: PaymentProviderResult<PaymentCreated>,
): PaymentProviderResult<PaymentCreated> {
  if (!result.ok) {
    return result;
  }
  const { providerPaymentId, redirectUrl } = result.value;
  if (
    typeof providerPaymentId !== "string" ||
    !PROVIDER_PAYMENT_ID_PATTERN.test(providerPaymentId) ||
    !isSafePageUrl(redirectUrl)
  ) {
    return { ok: false, reason: "unavailable", providerCodes: [] };
  }
  return result;
}

/**
 * `PaymentCreateFence`: a refusal before `begin` resolves as a local `not_sent` failure, which a reference provider passes
 * through as its result. `start` is typed by the transport's value, so the failure is handed over through `unknown`.
 */
function gateRefusal<T>(): T {
  const refused: unknown = paymentProviderFailure("not_sent", {
    providerCodes: [CREATE_GATE_REFUSED],
  });
  return refused as T;
}

export interface ReferenceCreateDependencies {
  readonly database: Database;
  readonly payments: PaymentsRepository;
  readonly changes: PaymentChanges;
  readonly orders: OrdersRepository;
  readonly registry: PaymentProviders;
  readonly clock: Clock;
  readonly logger: Logger;
}

/**
 * The create side of a reference-lookup provider (ADR 0062 §3): the complete authority gate the provider starts its CREATE
 * transport in, and the fenced recorder of its answer, on time or late. Holds no locks across HTTP completion.
 */
export class ReferenceCreate {
  constructor(private readonly deps: ReferenceCreateDependencies) {}

  /**
   * One short transaction under order -> attempt locks, then `begin` with no await in between. Any refusal before `begin`
   * (changed state or binding, authority, abort, expiry, a lock or deadlock failure) is a provable non-send; a failure
   * after `begin`, or a second `start`, is ambiguous and rejects.
   */
  gate(captured: PaymentRow): IntegrationTransportGate {
    let used = false;
    return {
      start: async (signal, begin) => {
        if (used) throw new Error("reference_create_gate_reentered");
        used = true;
        let started: ReturnType<typeof begin> | undefined;
        try {
          const refusal = await retryOnDeadlock(
            () =>
              withTransaction(this.deps.database, async (tx) => {
                if (started !== undefined) throw new Error("reference_create_gate_retried");
                const locked = await this.lockedRefusal(tx, captured);
                if (locked !== undefined) return locked;
                // No await after this check: begin serializes/signs/starts the transport synchronously under the locks.
                const immediate = this.immediateRefusal(signal, captured);
                if (immediate !== undefined) return immediate;
                started = begin();
                void started.completion.catch((error: unknown) => {
                  this.deps.logger.warn(
                    `Payment ${captured.id}: reference_create_transport_rejected error=${errorNameOf(error)}`,
                  );
                });
                return undefined;
              }),
            (message) => this.deps.logger.warn(message),
          );
          if (refusal !== undefined) return this.refuse(captured, refusal);
        } catch (error) {
          if (started !== undefined) throw error;
          return this.refuse(captured, `error_${errorNameOf(error)}`);
        }
        if (started === undefined) throw new Error("reference_create_gate_not_started");
        return started.completion;
      },
    };
  }

  private refuse<T>(captured: PaymentRow, reason: string): T {
    this.deps.logger.warn(`Payment ${captured.id}: ${CREATE_GATE_REFUSED} reason=${reason}`);
    return gateRefusal<T>();
  }

  private async lockedRefusal(tx: Transaction, captured: PaymentRow): Promise<string | undefined> {
    const order = await this.deps.orders.lockById(tx, captured.orderId);
    const current = await this.deps.payments.lockById(tx, captured.id);
    if (current === undefined || !sameCreateBinding(current, captured)) return "binding_changed";
    if (order?.status !== "awaiting_payment" || current.status !== "creating")
      return "status_changed";
    await this.deps.registry.assertFactAuthority(
      tx,
      current,
      captured.integrationCredentialVersionId,
    );
    return undefined;
  }

  private immediateRefusal(signal: ProviderAbortSignal, captured: PaymentRow): string | undefined {
    if (signal.aborted) return "aborted";
    if (this.deps.clock.now().getTime() >= captured.expiresAt.getTime()) return "expired";
    return undefined;
  }

  /**
   * Records the answer under order -> attempt locks and only for the captured binding. A URL is accepted only while the
   * attempt is unresolved, payable and unsuperseded; a provably local refusal closes it; everything else leaves it
   * unresolved (`creating` becomes `create_unknown`) and journals the completion, which invalidates an older closure proof.
   */
  async record(
    captured: PaymentRow,
    result: PaymentProviderResult<PaymentCreated>,
  ): Promise<PaymentRow> {
    const checked = checkCreated(result);
    return retryOnDeadlock(
      () =>
        withTransaction(this.deps.database, async (tx) => {
          const order = await this.deps.orders.lockById(tx, captured.orderId);
          const row = await this.deps.payments.lockById(tx, captured.id);
          if (row === undefined) {
            throw new Error("A reference attempt disappeared before its create was recorded");
          }
          const now = this.deps.clock.now();
          if (!sameCreateBinding(row, captured)) {
            // The answer belongs to a binding this attempt no longer has: never applied, but never silently dropped.
            this.deps.logger.warn(`Payment ${row.id}: reference_create_binding_changed`);
            return this.deps.changes.raiseAttention(tx, row, "fact_not_bound", now);
          }
          if (checked.ok && checked.value.providerPaymentId !== captured.id) {
            // A different ID never replaces the prebound one: it is an uncertain, malformed answer.
            const flagged = await this.deps.changes.raiseAttention(tx, row, "fact_not_bound", now);
            return this.keepUnresolved(tx, flagged, checked, now);
          }
          const events = await this.deps.payments.listEvents(tx, row.id);
          if (checked.ok) {
            if (row.status === "awaiting_customer" && row.redirectUrl === checked.value.redirectUrl)
              return row;
            if (acceptsUrl(order?.status, row, events, now))
              return this.recoverUrl(tx, row, checked.value.redirectUrl, now);
          } else if (checked.reason === "not_sent" && closesUnsent(row, events)) {
            return this.closeUnsent(tx, row, checked.providerCodes, now);
          }
          return this.keepUnresolved(tx, row, checked, now);
        }),
      (message) => this.deps.logger.warn(message),
    );
  }

  private async recoverUrl(
    tx: Transaction,
    row: PaymentRow,
    redirectUrl: string,
    now: Date,
  ): Promise<PaymentRow> {
    const moved = await this.deps.changes.transition(tx, row, "awaiting_customer", "system", {
      now,
      // The only caller of the guarded create_unknown -> awaiting_customer recovery (ADR 0062 §6).
      context: { referenceCreateRecovery: true },
      columns: { redirectUrl, nextCheckAt: row.expiresAt, checkAttempts: 0 },
      entry: { source: "create" },
    });
    if (!moved.ok)
      throw new Error(`Recovering a reference create URL was refused: ${moved.reason}`);
    return moved.row;
  }

  /** The separate durable create-failure proof: prebinding must not hide that nothing was sent (ADR 0062 §3). */
  private async closeUnsent(
    tx: Transaction,
    row: PaymentRow,
    providerCodes: readonly string[],
    now: Date,
  ): Promise<PaymentRow> {
    const moved = await this.deps.changes.transition(tx, row, "failed", "system", {
      now,
      columns: {
        failureCode: providerCodes[0] ?? "not_sent",
        redirectUrl: null,
        nextCheckAt: null,
        checkAttempts: 0,
      },
      entry: { source: "create" },
    });
    if (!moved.ok)
      throw new Error(`Closing an unsent reference create was refused: ${moved.reason}`);
    await this.deps.changes.note(tx, row.id, {
      source: "system",
      dedupeKey: referenceUnsentKey(row.id),
    });
    return moved.row;
  }

  /** An unusable answer: a still-`creating` attempt becomes `create_unknown`, any other only journals the completion. */
  private async keepUnresolved(
    tx: Transaction,
    row: PaymentRow,
    checked: PaymentProviderResult<PaymentCreated>,
    now: Date,
  ): Promise<PaymentRow> {
    if (row.status !== "creating") return this.noteCompletion(tx, row, checked, now);
    // An accepted but unusable answer proves an invoice exists; absence can never close this attempt afterwards.
    if (checked.ok) await this.noteResult(tx, row.id, checked);
    const moved = await this.deps.changes.transition(tx, row, "create_unknown", "system", {
      now,
      columns: { redirectUrl: null, nextCheckAt: row.expiresAt, checkAttempts: 0 },
      entry: { source: "create" },
    });
    if (!moved.ok)
      throw new Error(`Recording a reference create answer was refused: ${moved.reason}`);
    return moved.row;
  }

  /** Even an unusable late completion is existence/uncertainty evidence and invalidates an older closure generation. */
  private async noteCompletion(
    tx: Transaction,
    row: PaymentRow,
    checked: PaymentProviderResult<PaymentCreated>,
    now: Date,
  ): Promise<PaymentRow> {
    const inserted = await this.noteResult(tx, row.id, checked);
    if (!inserted || row.status === "succeeded" || row.status === "processing") return row;
    const updated = await this.deps.changes.update(
      tx,
      row,
      { nextCheckAt: now, checkAttempts: 0 },
      now,
    );
    if (
      ["failed", "expired", "invalidated"].includes(row.status) ||
      now.getTime() >= row.expiresAt.getTime()
    ) {
      return this.deps.changes.raiseAttention(tx, updated, "unexpected_provider_status", now);
    }
    return updated;
  }

  /** One bounded, replay-safe journal note per distinct create answer; never the URL or provider text itself. */
  private noteResult(
    tx: Transaction,
    paymentId: string,
    checked: PaymentProviderResult<PaymentCreated>,
  ): Promise<boolean> {
    const digest = createHash("sha256").update(JSON.stringify(checked)).digest("hex");
    return this.deps.changes.note(tx, paymentId, {
      source: "create",
      dedupeKey: referenceResultKey(paymentId, checked.ok, digest),
    });
  }
}

function sameCreateBinding(current: PaymentRow, captured: PaymentRow): boolean {
  return (
    current.providerCode === captured.providerCode &&
    current.providerPaymentId === captured.id &&
    current.integrationCredentialVersionId === captured.integrationCredentialVersionId &&
    current.expiresAt.getTime() === captured.expiresAt.getTime() &&
    current.amount === captured.amount &&
    current.currency === captured.currency &&
    current.orderId === captured.orderId
  );
}

/** Only an unresolved, payable, unexpired attempt without a URL or a stronger observation regains a URL. */
function acceptsUrl(
  orderStatus: string | undefined,
  row: PaymentRow,
  events: readonly PaymentEventRow[],
  now: Date,
): boolean {
  return (
    (row.status === "creating" || row.status === "create_unknown") &&
    orderStatus === "awaiting_payment" &&
    now.getTime() < row.expiresAt.getTime() &&
    row.redirectUrl === null &&
    !events.some(blocksUrl)
  );
}

/**
 * A local refusal proves nothing was sent, unless the reference was already observed remotely or an earlier answer of
 * this create was accepted (that proves an invoice exists).
 */
function closesUnsent(row: PaymentRow, events: readonly PaymentEventRow[]): boolean {
  return (
    (row.status === "creating" || row.status === "create_unknown") &&
    !events.some((event) => isRemoteObservation(event) || isAcceptedReferenceResult(event))
  );
}

function isRemoteObservation(event: PaymentEventRow): boolean {
  return event.source === "poll" || event.source === "webhook";
}

/** Diagnostic-only unknown observations do not supersede the original create result; any recognised one does. */
function blocksUrl(event: PaymentEventRow): boolean {
  return (
    isRemoteObservation(event) &&
    (event.applied || isRecognisedReferenceStatus(event.providerStatus))
  );
}
