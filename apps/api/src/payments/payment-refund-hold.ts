import type { DbExecutor } from "../common/transaction.js";
import type {
  PaymentEventRow,
  PaymentRow,
  PaymentsRepository,
  RefundRow,
} from "./attempts/payments.repository.js";
import { STATUS_PRECEDENCE_PROVIDER } from "./payment-observation-policy.js";

/**
 * The journal-derived refund hold of ADR 0062 §4: a signed (webhook) or credential-authenticated (poll) observation of a
 * WayForPay refund status means money may already have gone back outside the shop. While it is unexplained, no refund is
 * admitted (automatic or manual) and no requested refund is sent, whatever `needs_attention` says (an attention clear
 * releases nothing). An API policy over the existing journal, never a refund status of its own.
 */
const REFUND_INDICATION_STATUSES: ReadonlySet<string> = new Set([
  "RefundInProcessing",
  "Refunded",
  "Voided",
]);

/** Statuses a credential-authenticated read reports for a completed full reversal. */
const REVERSED_STATUSES: ReadonlySet<string> = new Set(["Refunded", "Voided"]);

/** Only verified provider facts are journaled with these sources; an admin or system note never indicates a refund. */
const OBSERVATION_SOURCES: ReadonlySet<string> = new Set(["webhook", "poll"]);

export interface RefundHoldInput {
  /** The attempt's stored provider code (trusted, written by the API); never a field of an incoming fact. */
  readonly providerCode: string;
  readonly paymentAmount: number;
  readonly currency: string;
  readonly events: readonly Pick<PaymentEventRow, "source" | "providerStatus" | "createdAt">[];
  readonly refunds: readonly Pick<
    RefundRow,
    "status" | "amount" | "currency" | "paymentAmount" | "createdAt"
  >[];
}

function indicatesRefund(event: RefundHoldInput["events"][number]): boolean {
  return (
    OBSERVATION_SOURCES.has(event.source) &&
    event.providerStatus !== null &&
    REFUND_INDICATION_STATUSES.has(event.providerStatus)
  );
}

/**
 * The indication is accounted for only by the ONE non-failed local refund, a durably succeeded full refund that existed
 * before every indication, plus a corroborating credential-authenticated read (a `poll` row) reporting the reversal.
 * Callbacks alone never release it. In the stub phase there is no S1 evidence that could disprove an indication.
 * "Before" is LOCAL ordering only: the journal rows' and the refund's `created_at` are our own write times, never the
 * provider's chronology (WayForPay facts carry no usable clock, ADR 0062 §4).
 */
function accountedForByLocalFullRefund(input: RefundHoldInput): boolean {
  const active = input.refunds.filter((refund) => refund.status !== "failed");
  const [only] = active;
  if (
    active.length !== 1 ||
    only === undefined ||
    only.status !== "succeeded" ||
    only.amount !== input.paymentAmount ||
    only.paymentAmount !== input.paymentAmount ||
    only.currency !== input.currency
  ) {
    return false;
  }
  const indications = input.events.filter(indicatesRefund);
  return (
    indications.every((event) => event.createdAt.getTime() >= only.createdAt.getTime()) &&
    indications.some(
      (event) =>
        event.source === "poll" &&
        event.providerStatus !== null &&
        REVERSED_STATUSES.has(event.providerStatus),
    )
  );
}

/** Whether refund admission and sending are held for this attempt (see the file comment). Legacy providers: never. */
export function hasRefundHold(input: RefundHoldInput): boolean {
  if (input.providerCode !== STATUS_PRECEDENCE_PROVIDER) {
    return false;
  }
  return input.events.some(indicatesRefund) && !accountedForByLocalFullRefund(input);
}

/**
 * Reads the attempt's journal and decides the hold. The caller holds the attempt and refund row locks, so no fact can be
 * journaled for the attempt between this read and its decision. Legacy providers read nothing.
 */
export async function loadRefundHold(
  db: DbExecutor,
  payments: PaymentsRepository,
  row: PaymentRow,
  refunds: readonly RefundRow[],
): Promise<boolean> {
  if (row.providerCode !== STATUS_PRECEDENCE_PROVIDER) {
    return false;
  }
  return hasRefundHold({
    providerCode: row.providerCode,
    paymentAmount: row.amount,
    currency: row.currency,
    events: await payments.listEvents(db, row.id),
    refunds,
  });
}
