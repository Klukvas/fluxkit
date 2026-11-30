import {
  PAYMENT_CODE_PATTERN,
  PAYMENT_PROVIDER_STATUS_PATTERN,
  type CreatePaymentInput,
  type ProviderPaymentFact,
  type ProviderPaymentStatus,
} from "@fluxkit/core";
import { majorAmountOf, minorAmountOf } from "./payload-money.js";
import { scalarFields, signatureValid, unambiguousText, type RawObject } from "./signature.js";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const FACT_FIELDS = [
  "merchantAccount",
  "orderReference",
  "amount",
  "currency",
  "authCode",
  "cardPan",
  "transactionStatus",
  "reasonCode",
] as const;
export const REFUND_FIELDS = [
  "merchantAccount",
  "orderReference",
  "transactionStatus",
  "reasonCode",
] as const;

const STATUSES: Readonly<Record<string, ProviderPaymentStatus>> = Object.freeze({
  InProcessing: "processing",
  Pending: "processing",
  WaitingAuthComplete: "authorized",
  Approved: "succeeded",
  Expired: "expired",
  Declined: "failed",
});

export function invoiceUrlValid(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length > 2048 ||
    !/^[\x21-\x7e]+$/.test(value) ||
    value.includes("\\")
  )
    return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "secure.wayforpay.com" &&
      (url.port === "" || url.port === "443") &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

export function trustedUrl(value: string): URL | undefined {
  if (typeof value !== "string" || value.length > 2048 || /[\s\\]/.test(value)) return undefined;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) &&
      url.hostname !== "" &&
      url.username === "" &&
      url.password === ""
      ? url
      : undefined;
  } catch {
    return undefined;
  }
}

export function basketOf(input: CreatePaymentInput): {
  productName: string[];
  productCount: number[];
  productPrice: string[];
} {
  const usable =
    input.lines.length > 0 &&
    input.lines.length <= 100 &&
    input.lines.every(
      (line) =>
        Number.isSafeInteger(line.quantity) &&
        line.quantity > 0 &&
        line.unitAmount.currency === input.amount.currency &&
        line.total.currency === input.amount.currency &&
        Number.isSafeInteger(line.unitAmount.amount) &&
        line.unitAmount.amount >= 0 &&
        Number.isSafeInteger(line.total.amount) &&
        line.total.amount >= 0 &&
        BigInt(line.unitAmount.amount) * BigInt(line.quantity) === BigInt(line.total.amount) &&
        line.name.length > 0 &&
        [...line.name].length <= 280 &&
        unambiguousText(line.name),
    ) &&
    input.lines.reduce((sum, line) => sum + BigInt(line.total.amount), 0n) ===
      BigInt(input.amount.amount);
  return usable
    ? {
        productName: input.lines.map((line) => line.name),
        productCount: input.lines.map((line) => line.quantity),
        productPrice: input.lines.map((line) => majorAmountOf(line.unitAmount.amount)),
      }
    : {
        productName: [input.description],
        productCount: [1],
        productPrice: [majorAmountOf(input.amount.amount)],
      };
}

export function factOf(
  raw: RawObject,
  merchant: string,
  secret: string,
  expectedReference?: string,
  expectedAmount?: number,
): ProviderPaymentFact | undefined {
  const fields = scalarFields(raw, FACT_FIELDS);
  if (fields === undefined || !signatureValid(fields, raw.values.merchantSignature, secret))
    return undefined;
  const { merchantAccount, orderReference, currency, transactionStatus, reasonCode } = raw.values;
  const minor = minorAmountOf(raw.scalars.amount ?? "");
  if (
    merchantAccount !== merchant ||
    typeof orderReference !== "string" ||
    !UUID.test(orderReference) ||
    (expectedReference !== undefined && orderReference !== expectedReference) ||
    currency !== "UAH" ||
    minor === undefined ||
    minor <= 0 ||
    (expectedAmount !== undefined && minor !== expectedAmount) ||
    typeof transactionStatus !== "string" ||
    !PAYMENT_PROVIDER_STATUS_PATTERN.test(transactionStatus)
  )
    return undefined;
  const code =
    typeof reasonCode === "string" || typeof reasonCode === "number"
      ? raw.scalars.reasonCode
      : undefined;
  if (code === undefined || !PAYMENT_CODE_PATTERN.test(code)) return undefined;
  return {
    providerPaymentId: orderReference,
    reference: orderReference,
    amount: { amount: minor, currency },
    status: Object.hasOwn(STATUSES, transactionStatus)
      ? (STATUSES[transactionStatus] ?? null)
      : null,
    providerStatus: transactionStatus,
    finalAmount: null,
    modifiedAt: new Date(0),
    refunds: [],
    card: null,
    failureCode: transactionStatus === "Declined" ? code : null,
  };
}
