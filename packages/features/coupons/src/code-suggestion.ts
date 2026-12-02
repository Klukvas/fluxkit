import { randomBytes } from "node:crypto";

/** RFC 4648 base32: A to Z and 2 to 7 (no 0, 1, 8, 9: nothing to confuse with O, I, L or B when read aloud). */
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export const SUGGESTED_CODE_LENGTH = 16;

/** 16 characters of 5 bits are exactly 10 bytes: 80 bits from the operating system's CSPRNG, no modulo bias. */
const SUGGESTED_CODE_BYTES = (SUGGESTED_CODE_LENGTH * 5) / 8;

/**
 * One random coupon code suggestion (discounts plan 3 "Deletion/generation"): 16 base32 characters from
 * `crypto.randomBytes`, always a valid coupon code. `random` is for tests only (a fixed byte source); production uses the
 * default. Nothing is reserved: the admin creates the coupon with it (or not).
 */
export function suggestCouponCode(random: (size: number) => Uint8Array = randomBytes): string {
  const bytes = random(SUGGESTED_CODE_BYTES);
  if (bytes.length !== SUGGESTED_CODE_BYTES) {
    throw new Error("The random source returned the wrong number of bytes");
  }
  let bits = 0;
  let value = 0;
  let code = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      code += BASE32_ALPHABET[(value >>> bits) & 31];
    }
    value &= (1 << bits) - 1;
  }
  return code;
}
