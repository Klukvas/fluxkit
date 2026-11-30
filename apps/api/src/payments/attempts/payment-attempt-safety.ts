import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { AttemptSummary } from "@fluxkit/core";
import type { DbExecutor } from "../../common/transaction.js";
import { STATUS_PRECEDENCE_PROVIDER } from "../payment-observation-policy.js";
import { PaymentProviders } from "../registry/payment-providers.js";
import { paymentStatusOf } from "./payment-changes.js";
import {
  PaymentsRepository,
  type PaymentRow,
  type PaymentEventRow,
} from "./payments.repository.js";

/** A bounded system entry in payment_event, never a cleared schedule or local timer. */
export const CANCELLATION_CONFIRMED_KEY = "system:cancellation-confirmed:";

/** One cancellation confirmation per observed history, independent of journal timestamps and UUID ordering. */
export function cancellationEvidenceKey(
  paymentId: string,
  events: readonly PaymentEventRow[],
): string {
  const observations = events
    .filter(
      (event) =>
        event.paymentId === paymentId && (event.source === "poll" || event.source === "webhook"),
    )
    .map((event) => event.id)
    .sort();
  const digest = createHash("sha256").update(observations.join("\n")).digest("hex");
  return `${CANCELLATION_CONFIRMED_KEY}${paymentId}:${digest}`;
}

/** A journal row in the reference observation set: remote observations, create results and absence notes. */
function isReferenceObservation(event: PaymentEventRow, paymentId: string): boolean {
  return (
    event.paymentId === paymentId &&
    (event.source === "poll" ||
      event.source === "webhook" ||
      event.source === "create" ||
      event.dedupeKey?.startsWith("system:reference-absence:") === true)
  );
}

/** The observation set is independent of unknown provider chronology. Create results also fence in-flight reads. */
export function referenceObservationKey(
  paymentId: string,
  events: readonly PaymentEventRow[],
): string {
  const ids = events
    .filter((event) => isReferenceObservation(event, paymentId))
    .map((event) => event.id)
    .sort();
  return `system:reference-closed:${paymentId}:${createHash("sha256").update(ids.join("\n")).digest("hex")}`;
}

const REFERENCE_CREATED_PREFIX = "create:reference-created:";
const REFERENCE_RESULT_PREFIX = "create:reference-result:";

/** A journalled create answer: an accepted one proves the invoice exists, any other is only a completion. */
export function referenceResultKey(paymentId: string, accepted: boolean, digest: string): string {
  return `${accepted ? REFERENCE_CREATED_PREFIX : REFERENCE_RESULT_PREFIX}${paymentId}:${digest}`;
}

export function isAcceptedReferenceResult(event: PaymentEventRow): boolean {
  return (
    event.source === "create" && event.dedupeKey?.startsWith(REFERENCE_CREATED_PREFIX) === true
  );
}

export function referenceUnsentKey(paymentId: string): string {
  return `system:reference-unsent:${paymentId}`;
}

/** Durable capability admission; retained policy must survive a temporarily unavailable provider. */
export function referenceCreateKey(paymentId: string): string {
  return `system:reference-create:${paymentId}`;
}

export function isReferenceAttempt(row: PaymentRow, events: readonly PaymentEventRow[]): boolean {
  return (
    row.providerCode === STATUS_PRECEDENCE_PROVIDER ||
    events.some(
      (event) =>
        event.paymentId === row.id &&
        event.source === "system" &&
        event.dedupeKey === referenceCreateKey(row.id),
    )
  );
}

/** One bounded, replay-safe validation note per terminal fact; the journal remains append-only. */
export function nonCollectionEvidenceKey(paymentId: string, factKey: string): string {
  const digest = createHash("sha256").update(factKey).digest("hex");
  return `system:non-collection-confirmed:${paymentId}:${digest}`;
}

/** Closed state is not enough: newer contradictory facts invalidate earlier non-collection evidence. */
export function confirmedHistory(
  row: PaymentRow,
  events: readonly PaymentEventRow[],
  referenceLookup = false,
): boolean {
  if (!["failed", "expired", "invalidated"].includes(row.status)) return false;
  const own = events.filter((event) => event.paymentId === row.id);
  const referenceProof = own.some(
    (event) =>
      event.source === "system" &&
      (event.dedupeKey === referenceObservationKey(row.id, own) ||
        (event.dedupeKey === referenceUnsentKey(row.id) &&
          !own.some(
            (observation) => observation.source === "poll" || observation.source === "webhook",
          ))),
  );
  if (referenceProof) return true;
  if (referenceLookup || isReferenceAttempt(row, own)) return false;
  const remote = own.filter(
    (event) =>
      (event.source === "poll" || event.source === "webhook") && event.providerModifiedAt !== null,
  );
  const cancellationKey = cancellationEvidenceKey(row.id, own);
  if (own.some((event) => event.source === "system" && event.dedupeKey === cancellationKey))
    return true;
  const latest = remote.reduce<PaymentEventRow | undefined>(
    (newest, event) =>
      newest === undefined ||
      (event.providerModifiedAt?.getTime() ?? 0) >= (newest.providerModifiedAt?.getTime() ?? 0)
        ? event
        : newest,
    undefined,
  );
  // Preserve pre-generation confirmations only while no later contradictory observation exists.
  const cancellation = own.find(
    (event) =>
      event.source === "system" && event.dedupeKey === `${CANCELLATION_CONFIRMED_KEY}${row.id}`,
  );
  if (
    cancellation !== undefined &&
    (latest === undefined || own.indexOf(latest) <= own.indexOf(cancellation))
  )
    return true;
  if (latest !== undefined) {
    // A tied contradictory fact is ambiguous regardless of insertion order or UUID order in the journal.
    if (
      remote.some(
        (event) =>
          event.providerModifiedAt?.getTime() === latest.providerModifiedAt?.getTime() &&
          event.providerStatus !== latest.providerStatus,
      )
    )
      return false;
    if (
      latest.dedupeKey !== null &&
      own.some(
        (event) =>
          event.source === "system" &&
          event.dedupeKey === nonCollectionEvidenceKey(row.id, latest.dedupeKey ?? ""),
      )
    )
      return true;
    // Legacy terminal transitions remain evidence; repeated facts use the explicit validation note above.
    return (
      latest.applied &&
      (row.status === "failed" || row.status === "expired") &&
      latest.toStatus === row.status
    );
  }
  return (
    row.status === "failed" &&
    row.providerPaymentId === null &&
    own.some((event) => event.source === "create" && event.applied && event.toStatus === "failed")
  );
}

/** Durable non-collection evidence for ALL attempts; caller holds order then attempt locks on mutations. */
@Injectable()
export class PaymentAttemptSafety {
  constructor(
    @Inject(PaymentsRepository) private readonly payments: PaymentsRepository,
    @Inject(PaymentProviders) private readonly providers: PaymentProviders,
  ) {}

  async summaries(db: DbExecutor, attempts: readonly PaymentRow[]): Promise<AttemptSummary[]> {
    if (attempts.length === 0) return [];
    const events = await this.payments.listEventsOfPayments(
      db,
      attempts.map((row) => row.id),
    );
    const result: AttemptSummary[] = [];
    for (const row of attempts) {
      const status = paymentStatusOf(row.status);
      let confirmed = false;
      if (["failed", "expired", "invalidated"].includes(status)) {
        // A deleted/revoked provider cannot establish that historical invoices are safely drained.
        const port = await this.providers.forPayment(row, db);
        confirmed =
          port !== undefined &&
          !row.needsAttention &&
          confirmedHistory(row, events, port.capabilities.referenceLookup === true);
      }
      result.push({ id: row.id, status, nonCollectionConfirmed: confirmed });
    }
    return result;
  }
}
