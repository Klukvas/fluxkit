import { MAX_AMOUNT } from "../pricing/limits.js";
import {
  COD_MODES,
  SHIPPING_METHOD_KINDS,
  type CodMode,
  type ShippingMethodKind,
} from "../shipping/limits.js";

/*
 * Whether an order may be paid cash on delivery (ADR 0063 §7). Pure: discovery and placement read the facts (the shop's
 * COD switch and cap, the locked total, the selected shipping method and its provider's declared COD currencies) and ask
 * here, so both answer the same. No clock, no I/O. Configuration or data the API should never pass (a missing cap with COD
 * on, a fractional total, an unknown kind) is a bug and throws a RangeError.
 */

/** The selected shipping method as COD sees it. */
export interface CodShippingMethodFacts {
  /** `shipping_method.cod_enabled`. */
  readonly codEnabled: boolean;
  readonly codMode: CodMode;
  readonly kind: ShippingMethodKind;
  /** Manual COD still needs a provider enabled for new delivery work. */
  readonly providerAvailable: boolean;
  /** The currencies the method's provider declares for COD (`cashOnDelivery.currencies`); `null` when it declares none. */
  readonly providerCodCurrencies: readonly string[] | null;
  readonly codRouteSupported?: boolean;
  readonly providerCodMaxAmount?: number;
  readonly bankProfileMissing?: boolean;
}

export interface CodEligibilityInput {
  /** `PAYMENT_COD_ENABLED`. */
  readonly codEnabled: boolean;
  /** `PAYMENT_COD_MAX_AMOUNT` in minor units; required when COD is enabled. */
  readonly maxAmount: number | null;
  /** The order total in minor units, after discounts. */
  readonly total: number;
  readonly currency: string;
  /** False when any line is backordered: COD dispatch commits every line at once, so it never waits for stock. */
  readonly allLinesOnHand: boolean;
  /** `null` when the order has no delivery (digital goods only). */
  readonly shippingMethod: CodShippingMethodFacts | null;
}

/** The reasons, in the order they are checked (ADR 0063 §7): the first that applies is the answer. */
export const COD_INELIGIBLE_REASONS = Object.freeze([
  "cod_disabled",
  "no_shipping_method",
  "shipping_not_cod",
  "carrier_no_cod",
  "currency_not_supported",
  "store_pickup",
  "backorder_lines",
  "zero_total",
  "cod_amount_limit",
  "cod_profile_missing",
] as const);

export type CodIneligibleReason = (typeof COD_INELIGIBLE_REASONS)[number];

export type CodEligibility =
  { readonly eligible: true } | { readonly eligible: false; readonly reason: CodIneligibleReason };

const ELIGIBLE: CodEligibility = Object.freeze({ eligible: true as const });

function ineligible(reason: CodIneligibleReason): CodEligibility {
  return Object.freeze({ eligible: false as const, reason });
}

function isAmount(value: unknown, minimum: number): value is number {
  return (
    Number.isSafeInteger(value) && (value as number) >= minimum && (value as number) <= MAX_AMOUNT
  );
}

function assertInput(input: CodEligibilityInput): void {
  if (typeof input.codEnabled !== "boolean" || typeof input.allLinesOnHand !== "boolean") {
    throw new RangeError("codEnabled and allLinesOnHand must be booleans");
  }
  if (!isAmount(input.total, 0)) {
    throw new RangeError("The order total must be a non-negative amount in minor units");
  }
  const method = input.shippingMethod;
  if (method === null) {
    return;
  }
  if (!SHIPPING_METHOD_KINDS.includes(method.kind)) {
    throw new RangeError(`Unknown shipping method kind: ${String(method.kind)}`);
  }
  if (!COD_MODES.includes(method.codMode)) {
    throw new RangeError(`Unknown COD mode: ${String(method.codMode)}`);
  }
  if (
    method.codMode === "carrier" &&
    method.providerCodCurrencies !== null &&
    !Array.isArray(method.providerCodCurrencies)
  ) {
    throw new RangeError("providerCodCurrencies must be a list or null");
  }
}

function methodReason(
  method: CodShippingMethodFacts | null,
  currency: string,
): CodIneligibleReason | null {
  if (method === null) return "no_shipping_method";
  if (method.codEnabled !== true) return "shipping_not_cod";
  if (method.codMode === "carrier") {
    if (method.providerCodCurrencies === null) return "carrier_no_cod";
    if (!method.providerCodCurrencies.includes(currency)) return "currency_not_supported";
  }
  // Even a COD-marked method of a COD carrier: at store pickup no carrier hands the parcel over or collects the money.
  if (method.kind === "store_pickup") return "store_pickup";
  if (method.codMode === "manual" && !method.providerAvailable) return "shipping_not_cod";
  if (method.codMode === "carrier" && method.codRouteSupported === false) return "shipping_not_cod";
  return null;
}

/**
 * Whether the order may choose `cod`, with the first reason it may not (see `COD_INELIGIBLE_REASONS`). The cap includes
 * its bound: a total equal to `maxAmount` is eligible. An order with a backordered line is not eligible (ADR 0063 review,
 * M7): dispatch must commit every reservation at once.
 */
export function decideCodEligibility(input: CodEligibilityInput): CodEligibility {
  assertInput(input);
  if (!input.codEnabled) {
    return ineligible("cod_disabled");
  }
  if (!isAmount(input.maxAmount, 1)) {
    throw new RangeError(
      "PAYMENT_COD_MAX_AMOUNT must be a positive amount in minor units when COD is enabled",
    );
  }
  const methodProblem = methodReason(input.shippingMethod, input.currency);
  if (methodProblem !== null) return ineligible(methodProblem);
  if (!input.allLinesOnHand) return ineligible("backorder_lines");
  if (input.total === 0) return ineligible("zero_total");
  const carrier = input.shippingMethod?.codMode === "carrier" ? input.shippingMethod : undefined;
  const providerMax = carrier?.providerCodMaxAmount;
  if (input.total > input.maxAmount || (providerMax !== undefined && input.maxAmount > providerMax))
    return ineligible("cod_amount_limit");
  if (carrier?.bankProfileMissing === true) return ineligible("cod_profile_missing");
  return ELIGIBLE;
}
