import { createHash, timingSafeEqual } from "node:crypto";

/*
 * The request fingerprint of a checkout (ADR 0015, Idempotency): SHA-256 of the normalized request plus the id of the
 * cart it was made from. The same `Idempotency-Key` with the same fingerprint is a retry and gets the same order; with
 * another fingerprint it is `idempotency_key_reused`. Including the cart id means a replay is only answered to whoever
 * can still reach that cart (its cookie or the account session), because a replay hands out a new guest access token.
 * Nothing here is a secret: the fingerprint never leaves the API.
 */

export interface FingerprintInput {
  readonly cartId: string;
  readonly paymentMethod?: string;
  /** Already gated on the signed-in owner by checkout. */
  readonly saveAddress?: boolean;
  /** The values after normalization (trimmed, lower-cased email, `+digits` phone), never the raw request text. */
  readonly email: string;
  readonly phone: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly shippingAddress: Readonly<Record<string, string>> | null;
  readonly billingAddress: Readonly<Record<string, string>> | null;
  /** The locale actually used (the default when the request sent none). */
  readonly locale: string;
  readonly expectedTotal: { readonly amount: number; readonly currency: string };
  /** The normalized shipping member (version 2); `null` when none was sent. */
  readonly shipping: { readonly methodCode: string; readonly pickupPointRef?: string } | null;
  /** The normalized submitted code (discounts plan 6.3); never the cart's selection or a definition lookup. */
  readonly discountCode?: string | undefined;
  /** The signed discount total the shopper agreed to; sent together with `discountCode`. */
  readonly expectedDiscountTotal?:
    { readonly amount: number; readonly currency: string } | undefined;
}

/**
 * A request without any optional member (paymentMethod, discountCode, expectedDiscountTotal, saveAddress) keeps the deployed
 * version-2 layout byte for byte. Any optional member sent makes it version 3, which carries exactly the optional members
 * that were sent (payment choice #372 and discounts share this one layout). Never add absent members as null/defaults.
 */
export const FINGERPRINT_VERSION = 2;

/**
 * JSON with the keys of every object sorted, so that equal values give equal text whatever the order the keys were
 * written in. Only what JSON carries exactly is accepted; anything else is a bug of the caller (RangeError).
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new RangeError("A fingerprint can not contain a number that is not finite");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
  }
  throw new RangeError(`A fingerprint can not contain a value of type ${typeof value}`);
}

export function requestFingerprint(input: FingerprintInput): string {
  const { paymentMethod, discountCode, expectedDiscountTotal, saveAddress, ...legacy } = input;
  const optional = {
    ...(saveAddress === true ? { saveAddress } : {}),
    ...(paymentMethod === undefined ? {} : { paymentMethod }),
    ...(discountCode === undefined ? {} : { discountCode }),
    ...(expectedDiscountTotal === undefined
      ? {}
      : {
          expectedDiscountTotal: {
            amount: expectedDiscountTotal.amount,
            currency: expectedDiscountTotal.currency,
          },
        }),
  };
  const fields =
    Object.keys(optional).length === 0
      ? { v: FINGERPRINT_VERSION, ...legacy }
      : { v: 3, ...legacy, ...optional };
  return createHash("sha256").update(canonicalJson(fields)).digest("hex");
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Constant-time comparison of two stored fingerprints; false (never an error) for anything that is not a SHA-256 hex. */
export function fingerprintsEqual(a: string, b: string): boolean {
  if (!SHA256_HEX.test(a) || !SHA256_HEX.test(b)) {
    return false;
  }
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}
