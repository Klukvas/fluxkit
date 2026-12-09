import { basename, resolve } from "node:path";
import { money } from "./admin.ts";
import type { AdminOwnedOrder, Money } from "./admin-policy.ts";
import { Ledger, object, type RecordedOrder } from "./ledger.ts";

export const refundPrecondition =
  "Refund requires explicit current-run ledger, order and minor-unit amount.";
export type RefundSelection = { ledger: string; number: string; amount: number };

export function refundSelection(values: {
  ledger?: string;
  number?: string;
  amount?: string;
}): RefundSelection | undefined {
  if (!values.ledger || !values.number || !values.amount) return undefined;
  if (
    !/^\d{1,13}$/.test(values.amount) ||
    !Number.isSafeInteger(Number(values.amount)) ||
    Number(values.amount) < 1
  )
    throw new Error("Refund amount must be positive integer minor units.");
  return { ledger: resolve(values.ledger), number: values.number, amount: Number(values.amount) };
}

export function refundPlan(
  ledger: Pick<Ledger, "path" | "orders" | "payments" | "accounts" | "checkouts">,
  selected: RefundSelection,
  current: AdminOwnedOrder,
  raw: unknown,
): {
  order: RecordedOrder;
  paymentId: string;
  amount: Money;
  refundedBefore: number;
  expectedRefunded: number;
  full: boolean;
} {
  const filename = basename(ledger.path);
  if (!/^ledger-payment-operator-[a-z0-9]+-[a-f0-9]{8}\.json$/.test(filename))
    throw new Error("Refund requires the current operator-only ledger marker.");
  const tag = basename(ledger.path, ".json").replace(/^ledger-/, "smoke-");
  const order = ledger.orders.find((entry) => entry.number === selected.number);
  const intent = ledger.checkouts.find((entry) => entry.id === order?.id);
  const attempt = ledger.payments.find((entry) => entry.orderId === order?.id);
  const identity = ledger.accounts.find((entry) => entry.email === intent?.data["email"]);
  if (
    selected.ledger !== resolve(ledger.path) ||
    !order ||
    order.access !== "guest" ||
    order.status !== "paid-retained" ||
    !intent ||
    intent.state !== "captured" ||
    !identity ||
    identity.guestOnly !== true ||
    identity.state !== "reserved" ||
    identity.password !== "" ||
    !identity.tag.startsWith(`${tag}-`) ||
    ledger.accounts.some(
      (entry) => entry.guestOnly !== true || entry.password !== "" || entry.state !== "reserved",
    ) ||
    ledger.orders.length !== 1 ||
    ledger.payments.length !== 1 ||
    !attempt ||
    attempt.mode !== "human" ||
    attempt.state !== "paid" ||
    !attempt.paymentId ||
    current.number !== selected.number ||
    current.status !== "paid" ||
    current.paymentMethod !== "monobank" ||
    current.shipmentCount !== 0
  )
    throw new Error(
      "Refund continuation requires the exact owned human TEST ledger and paid order.",
    );
  const original = money(intent.data["expectedTotal"]);
  if (original.amount !== current.total.amount || original.currency !== current.total.currency)
    throw new Error("Refund order differs from the original checkout total.");
  const items = object(raw)["items"];
  if (!Array.isArray(items) || items.length !== 1)
    throw new Error("Refund requires the sole owned payment.");
  const payment = object(items[0]);
  const paid = money(payment["amount"]);
  const remaining = money(payment["refundableAmount"]);
  const refunded = money(payment["refundedAmount"]);
  if (
    payment["id"] !== attempt.paymentId ||
    payment["providerCode"] !== "monobank" ||
    payment["status"] !== "succeeded" ||
    paid.amount !== original.amount ||
    paid.currency !== original.currency ||
    remaining.currency !== paid.currency ||
    refunded.currency !== paid.currency ||
    !Array.isArray(payment["refunds"]) ||
    payment["refunds"].length !== 0 ||
    refunded.amount !== 0 ||
    remaining.amount !== paid.amount ||
    selected.amount > remaining.amount
  )
    throw new Error("Refund amount or owned payment state changed; never replay.");
  return {
    order,
    paymentId: attempt.paymentId,
    amount: { amount: selected.amount, currency: paid.currency },
    refundedBefore: refunded.amount,
    expectedRefunded: refunded.amount + selected.amount,
    full: selected.amount === remaining.amount,
  };
}

export function refundInput(amount: Money): string {
  const digits = new Intl.NumberFormat("en", {
    style: "currency",
    currency: amount.currency,
  }).resolvedOptions().maximumFractionDigits;
  if (digits === undefined) throw new Error("Unsupported refund currency precision.");
  const scale = 10 ** digits;
  return digits
    ? `${String(Math.floor(amount.amount / scale))}.${String(amount.amount % scale).padStart(digits, "0")}`
    : String(amount.amount);
}
