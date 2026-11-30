/** Longest normalized discount code. A feature may restrict its own codes further (the coupons plan uses 3 to 32). */
export const DISCOUNT_CODE_MAX_LENGTH = 64;

/** Longest raw input, whitespace included, that normalization looks at; anything longer is refused unread. */
export const DISCOUNT_CODE_RAW_MAX_LENGTH = 128;

/**
 * A normalized code: ASCII upper-case letters and digits, `_` and `-`, starting with a letter or digit. The cart selection
 * and the order discount snapshot CHECKs mirror this pattern (`apps/api/src/database/schema`).
 */
export const DISCOUNT_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{0,63}$/;

// ASCII whitespace only: Unicode spaces (no-break space and friends) stay in the code and make it invalid.
const ASCII_EDGE_WHITESPACE = /^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g;
const ASCII_LOWER = /[a-z]/g;

export function isDiscountCode(value: unknown): value is string {
  return typeof value === "string" && DISCOUNT_CODE_PATTERN.test(value);
}

/**
 * The one normalization of a code a shopper typed (discounts plan, section 10): trim ASCII whitespace, upper-case ASCII
 * letters, then the pattern above. Non-ASCII input is refused, never case-folded or mapped, so no confusable or
 * locale-dependent mapping ("ß" to "SS") can turn one code into another. Returns `null` for anything invalid.
 */
export function normalizeDiscountCode(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > DISCOUNT_CODE_RAW_MAX_LENGTH) {
    return null;
  }
  const code = raw
    .replace(ASCII_EDGE_WHITESPACE, "")
    .replace(ASCII_LOWER, (letter) => letter.toUpperCase());
  return isDiscountCode(code) ? code : null;
}
