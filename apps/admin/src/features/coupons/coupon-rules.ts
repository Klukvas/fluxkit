/*
 * The coupon rules the editor repeats for early feedback (the API decides; `coupon-rules.spec.ts` compares each with the
 * feature package and core, so a change there fails here). Copied, not imported: the admin bundle never carries
 * `@fluxkit/core` or a feature package.
 */

/** A coupon code after ASCII trimming and upper-casing (`packages/features/coupons/src/code.ts`). */
export const COUPON_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{2,31}$/;
/** The native `pattern` of the code field is not set: the field takes lower case and spaces, which the API normalizes. */
export const COUPON_CODE_MAX_LENGTH = 32;
/** The most targets a coupon may have (`MAX_COUPON_TARGETS`). */
export const MAX_COUPON_TARGETS = 100;
/** The largest use limit (`MAX_COUPON_LIMIT`, a Postgres `integer`). */
export const MAX_COUPON_LIMIT = 2_147_483_647;
/** The page sizes of the list and of the uses (the API allows 1 to 100). */
export const COUPON_LIST_LIMIT = 20;
export const COUPON_USES_LIMIT = 20;

const ASCII_SPACE = /^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g;

/** Core's normalization (`normalizeDiscountCode`): ASCII whitespace trimmed, ASCII letters upper-cased, nothing mapped. */
export function normalizeCode(text: string): string {
  return text.replace(ASCII_SPACE, "").replace(/[a-z]/g, (letter) => letter.toUpperCase());
}
