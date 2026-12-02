import type {
  AdminCodClosureDisposition,
  AdminOrder,
  CloseAdminCodOrderBody,
  ConfirmAdminShipmentAbsentBody,
  RecordManualAdminShipmentBody,
  ResolveAdminCodAttentionBody,
  SettleAdminCodOrderBody,
} from "@fluxkit/api-client";
import { amountToInputText, parseMoneyInput } from "../../lib/money-input";
import type { MessageDescriptor } from "../../lib/problem-messages";
import { checkActionText } from "./action-text";

/**
 * The models of the cash-on-delivery dialogs (ADR 0063 §3, §4, §6, §10; `docs/api/orders.md`, "Cash on delivery"): the
 * payout, the closure, the attention resolution and the confirm-absent reason. Pure. The forms check before sending what
 * the API checks too; the API stays the authority (it also compares the gross with the order total under its lock).
 */

/** The API's limit of the closure reason and evidence, the resolution note and the confirm-absent reason. */
export const COD_TEXT_MAX_LENGTH = 500;
/** core's `COD_PAYOUT_REFERENCE_MAX_LENGTH`, in code points after trimming and NFC. */
export const COD_PAYOUT_REFERENCE_MAX_LENGTH = 128;

/*
 * core's `canonicalPayoutReference` rule, copied (the SPA does not bundle core; `cod-forms.spec.ts` compares the two):
 * letters, digits, punctuation, symbols and the ASCII space only, and none of the letters that render blank.
 */
const REFERENCE_CHARACTERS = /^[\p{L}\p{N}\p{P}\p{S} ]+$/u;
const BLANK_LOOKING_CHARACTER = /[ᅟᅠㅤﾠ⠀]/u;

export type PayoutReferenceIssue = "required" | "too_long" | "invalid_payout_reference";

/** The payout reference as the API stores it (trimmed, NFC), or why it would be refused. */
export function checkPayoutReference(
  text: string,
): { ok: true; value: string } | { ok: false; issue: PayoutReferenceIssue } {
  const value = text.trim().normalize("NFC");
  const length = [...value].length;
  if (length === 0) return { ok: false, issue: "required" };
  if (length > COD_PAYOUT_REFERENCE_MAX_LENGTH) return { ok: false, issue: "too_long" };
  if (!REFERENCE_CHARACTERS.test(value) || BLANK_LOOKING_CHARACTER.test(value)) {
    return { ok: false, issue: "invalid_payout_reference" };
  }
  return { ok: true, value };
}

// ------------------------------------------------------------------ payout

export interface SettleValues {
  reference: string;
  /** Decimal text in the order currency, prefilled with the order total. */
  gross: string;
  /** Decimal text; empty means "not known" (not sent). */
  net: string;
}

export function settleDefaults(order: Pick<AdminOrder, "total">, exponent: number): SettleValues {
  return { reference: "", gross: amountToInputText(order.total.amount, exponent), net: "" };
}

export interface SettleIssues {
  payoutReference?: MessageDescriptor;
  gross?: MessageDescriptor;
  net?: MessageDescriptor;
}

export type SettlePlan =
  { ok: true; body: SettleAdminCodOrderBody } | { ok: false; issues: SettleIssues };

function moneyIssue(reason: string, exponent: number): MessageDescriptor {
  return { key: `shipment.money.${reason}`, values: { decimals: exponent } };
}

export const EMPTY_MANUAL_WAYBILL = { trackingNumber: "", codAmount: "" };
export type ManualWaybillValues = typeof EMPTY_MANUAL_WAYBILL;
export type ManualWaybillIssues = Partial<Record<keyof ManualWaybillValues, MessageDescriptor>>;
export const MANUAL_WAYBILL_FIELDS = ["trackingNumber", "codAmount"] as const;

/** Core's CARRIER_REFERENCE_PATTERN (the SPA does not bundle core). */
export const MANUAL_WAYBILL_NUMBER_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function planManualWaybill(
  values: ManualWaybillValues,
  currency: string,
  exponent: number,
): { ok: true; body: RecordManualAdminShipmentBody } | { ok: false; issues: ManualWaybillIssues } {
  const issues: ManualWaybillIssues = {};
  const trackingNumber = values.trackingNumber.trim();
  if (trackingNumber === "") issues.trackingNumber = { key: "errors.reason.required" };
  else if (!MANUAL_WAYBILL_NUMBER_PATTERN.test(trackingNumber)) {
    issues.trackingNumber = { key: "shipment.manual.numberFormat" };
  }
  const amount = parseMoneyInput(values.codAmount, exponent);
  if (!amount.ok) issues.codAmount = moneyIssue(amount.reason, exponent);
  if (!amount.ok || issues.trackingNumber !== undefined) return { ok: false, issues };
  // The target amount is intentionally not an input here. The API compares the re-entered amount under its lock.
  return { ok: true, body: { trackingNumber, codAmount: { amount: amount.amount, currency } } };
}

/**
 * The payout body. A gross other than the total is NOT refused here: the API refuses it (`amount_mismatch`) and records a
 * partial payout for attention, which is how such a payout reaches the shop's records. The dialog warns before sending.
 */
export function planSettlement(
  values: SettleValues,
  order: Pick<AdminOrder, "currency">,
  exponent: number,
): SettlePlan {
  const issues: SettleIssues = {};
  const reference = checkPayoutReference(values.reference);
  if (!reference.ok) issues.payoutReference = { key: `order.field.${reference.issue}` };
  const gross = parseMoneyInput(values.gross, exponent);
  if (!gross.ok) issues.gross = moneyIssue(gross.reason, exponent);
  else if (gross.amount === 0) issues.gross = { key: "order.field.not_positive" };
  const netText = values.net.trim();
  const net = netText === "" ? null : parseMoneyInput(netText, exponent);
  if (net !== null && !net.ok) issues.net = moneyIssue(net.reason, exponent);
  else if (net !== null && gross.ok && net.amount > gross.amount) {
    issues.net = { key: "order.field.net_above_gross" };
  }
  if (!reference.ok || !gross.ok || Object.keys(issues).length > 0) return { ok: false, issues };
  return {
    ok: true,
    body: {
      payoutReference: reference.value,
      gross: { amount: gross.amount, currency: order.currency },
      ...(net === null || !net.ok ? {} : { net: { amount: net.amount, currency: order.currency } }),
    },
  };
}

/** Whether the typed gross is a valid amount other than the order total (the API refuses it and records attention). */
export function grossDiffersFromTotal(
  values: SettleValues,
  order: Pick<AdminOrder, "total">,
  exponent: number,
): boolean {
  const gross = parseMoneyInput(values.gross, exponent);
  return gross.ok && gross.amount !== order.total.amount;
}

export function isSettleDirty(values: SettleValues, defaults: SettleValues): boolean {
  return (
    values.reference !== defaults.reference ||
    values.gross !== defaults.gross ||
    values.net !== defaults.net
  );
}

/** The dialog after a lost answer: what was sent (the identical payout again answers the settled order). */
export function settleValuesForRetry(
  sent: SettleAdminCodOrderBody,
  exponent: number,
): SettleValues {
  return {
    reference: sent.payoutReference,
    gross: amountToInputText(sent.gross.amount, exponent),
    net: sent.net === undefined ? "" : amountToInputText(sent.net.amount, exponent),
  };
}

// ------------------------------------------------------------------ closure

export const COD_CLOSURE_DISPOSITIONS = [
  "returned",
  "lost",
] as const satisfies readonly AdminCodClosureDisposition[];

export interface CloseValues {
  disposition: AdminCodClosureDisposition | "";
  reason: string;
  evidence: string;
}

export const EMPTY_CLOSE: CloseValues = { disposition: "", reason: "", evidence: "" };

/** The dispatch shipment's statuses that prove a return by themselves (the API: `returned` needs no evidence then). */
const RETURN_STATUSES: readonly string[] = ["returning", "returned"];

/** The shipment the COD order was dispatched on (`codShipmentId`), or `null`. */
export function dispatchShipment(
  order: Pick<AdminOrder, "codShipmentId" | "shipments">,
): AdminOrder["shipments"][number] | null {
  return order.shipments.find((shipment) => shipment.id === order.codShipmentId) ?? null;
}

/** The API's rule: `lost` always needs the carrier's confirmation; `returned` unless the waybill shows the return. */
export function evidenceRequired(
  disposition: CloseValues["disposition"],
  order: Pick<AdminOrder, "codShipmentId" | "shipments">,
): boolean {
  if (disposition === "lost") return true;
  if (disposition !== "returned") return false;
  const shipment = dispatchShipment(order);
  return shipment === null || !RETURN_STATUSES.includes(shipment.status);
}

export interface CloseIssues {
  disposition?: MessageDescriptor;
  reason?: MessageDescriptor;
  evidenceReference?: MessageDescriptor;
}

export type ClosePlan =
  { ok: true; body: CloseAdminCodOrderBody } | { ok: false; issues: CloseIssues };

export function planClosure(
  values: CloseValues,
  order: Pick<AdminOrder, "codShipmentId" | "shipments">,
): ClosePlan {
  const issues: CloseIssues = {};
  if (values.disposition === "") issues.disposition = { key: "order.field.required" };
  const reason = checkActionText(values.reason, COD_TEXT_MAX_LENGTH);
  if (!reason.ok) issues.reason = { key: `order.field.${reason.issue}` };
  const typed = values.evidence.trim() !== "";
  const evidence = checkActionText(values.evidence, COD_TEXT_MAX_LENGTH);
  if (!evidence.ok && (typed || evidenceRequired(values.disposition, order))) {
    issues.evidenceReference = { key: `order.field.${evidence.issue}` };
  }
  if (values.disposition === "" || !reason.ok || Object.keys(issues).length > 0) {
    return { ok: false, issues };
  }
  return {
    ok: true,
    body: {
      disposition: values.disposition,
      reason: reason.value,
      ...(evidence.ok ? { evidenceReference: evidence.value } : {}),
    },
  };
}

export function isCloseDirty(values: CloseValues): boolean {
  return values.disposition !== "" || values.reason !== "" || values.evidence !== "";
}

// ------------------------------------------------------------------ one-text forms

/** The note of an attention resolution and the reason of a confirm-absent: trimmed, 1 to 500 characters. */
export function planNote(
  text: string,
): { ok: true; body: ResolveAdminCodAttentionBody } | { ok: false; issue: MessageDescriptor } {
  const note = checkActionText(text, COD_TEXT_MAX_LENGTH);
  return note.ok
    ? { ok: true, body: { note: note.value } }
    : { ok: false, issue: { key: `order.field.${note.issue}` } };
}

export function planConfirmAbsent(
  text: string,
): { ok: true; body: ConfirmAdminShipmentAbsentBody } | { ok: false; issue: MessageDescriptor } {
  const plan = planNote(text);
  return plan.ok ? { ok: true, body: { reason: plan.body.note } } : plan;
}
