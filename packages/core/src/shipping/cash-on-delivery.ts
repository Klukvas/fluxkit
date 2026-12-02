import { isSupportedCurrency } from "../pricing/currency.js";
import { MAX_AMOUNT } from "../pricing/limits.js";
import type { Money } from "../pricing/money.js";
import type { CashOnDeliveryCapability, ShippingProviderPort } from "./provider-port.js";

/*
 * Cash on delivery at the shipping port (ADR 0063 §8): the shape of the optional capability, whether a provider offers it
 * for a currency, and how a carrier's echo of the COD amount is read. Pure; the API applies them at provider load, before
 * a COD waybill is requested and when it stores what the carrier confirmed.
 */

/** Most currencies one provider may declare for cash on delivery. */
export const MAX_CASH_ON_DELIVERY_CURRENCIES = 10;

/**
 * Whether `value` is a valid `cashOnDelivery` member: absent (`undefined`, a carrier without COD) or
 * a list of 1 to `MAX_CASH_ON_DELIVERY_CURRENCIES` distinct supported currencies, with an optional bank profile
 * requirement (literal `true` only). Anything else is a provider bug that stops the provider from loading.
 */
export function isCashOnDeliveryCapability(
  value: unknown,
): value is CashOnDeliveryCapability | undefined {
  if (value === undefined) {
    return true;
  }
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { currencies, requiresBankProfile, maxAmountMinor, acceptsRoute } = value as {
    currencies?: unknown;
    requiresBankProfile?: unknown;
    maxAmountMinor?: unknown;
    acceptsRoute?: unknown;
  };
  return (
    (requiresBankProfile === undefined || requiresBankProfile === true) &&
    (maxAmountMinor === undefined ||
      (typeof maxAmountMinor === "number" &&
        Number.isSafeInteger(maxAmountMinor) &&
        maxAmountMinor > 0 &&
        maxAmountMinor <= MAX_AMOUNT)) &&
    (acceptsRoute === undefined || typeof acceptsRoute === "function") &&
    Array.isArray(currencies) &&
    currencies.length >= 1 &&
    currencies.length <= MAX_CASH_ON_DELIVERY_CURRENCIES &&
    currencies.every((code: unknown) => isSupportedCurrency(code)) &&
    new Set(currencies).size === currencies.length
  );
}

/** Whether the provider collects cash on delivery in `currency` (a provider without the capability never does). */
export function offersCashOnDelivery(
  provider: Pick<ShippingProviderPort, "cashOnDelivery">,
  currency: string,
): boolean {
  return provider.cashOnDelivery?.currencies.includes(currency) ?? false;
}

export interface CodEchoReading {
  /** The carrier's echo when it is well-formed money (positive, at most `MAX_AMOUNT`, a supported currency); else `null`. */
  readonly confirmed: Money | null;
  /** The echo equals the requested amount and currency: only then may the order be dispatched on this waybill. */
  readonly matches: boolean;
}

/**
 * Reads the `cod` a carrier echoed for a waybill against what was `requested`. A missing or malformed echo confirms nothing;
 * a well-formed different one is kept as the carrier's word (the shipment stores it) but does not match.
 */
export function confirmCodEcho(requested: Money, echo: unknown): CodEchoReading {
  const candidate = echo as { amount?: unknown; currency?: unknown } | null | undefined;
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    !Number.isSafeInteger(candidate.amount) ||
    (candidate.amount as number) <= 0 ||
    (candidate.amount as number) > MAX_AMOUNT ||
    !isSupportedCurrency(candidate.currency)
  ) {
    return { confirmed: null, matches: false };
  }
  const confirmed: Money = { amount: candidate.amount as number, currency: candidate.currency };
  return {
    confirmed,
    matches: confirmed.amount === requested.amount && confirmed.currency === requested.currency,
  };
}
