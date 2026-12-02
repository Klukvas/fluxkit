import { describe, expect, it } from "vitest";
import { normalizeCouponCode } from "./code.js";
import { suggestCouponCode } from "./code-suggestion.js";

/* Discounts plan 3 "Deletion/generation" and 9: one cryptographically random 16-character base32 suggestion. */
describe("suggestCouponCode", () => {
  it("is 16 characters of RFC 4648 base32 and always a valid coupon code", () => {
    for (let index = 0; index < 200; index += 1) {
      const code = suggestCouponCode();
      expect(code).toMatch(/^[A-Z2-7]{16}$/);
      expect(normalizeCouponCode(code)).toBe(code);
    }
  });

  it("encodes exactly 10 bytes, 5 bits per character, most significant bits first", () => {
    expect(suggestCouponCode(() => new Uint8Array(10))).toBe("AAAAAAAAAAAAAAAA");
    expect(suggestCouponCode(() => new Uint8Array(10).fill(255))).toBe("7777777777777777");
    // RFC 4648 test vector: "fooba" is MZXW6YTB; twice is 10 bytes.
    const fooba = new TextEncoder().encode("foobafooba");
    expect(suggestCouponCode(() => fooba)).toBe("MZXW6YTBMZXW6YTB");
  });

  it("asks the random source for 10 bytes and refuses a short answer", () => {
    const sizes: number[] = [];
    suggestCouponCode((size) => {
      sizes.push(size);
      return new Uint8Array(size);
    });
    expect(sizes).toEqual([10]);
    expect(() => suggestCouponCode(() => new Uint8Array(9))).toThrow(/wrong number of bytes/);
  });

  it("does not repeat and uses the whole alphabet (crypto source)", () => {
    const codes = new Set<string>();
    const seen = new Set<string>();
    for (let index = 0; index < 2_000; index += 1) {
      const code = suggestCouponCode();
      codes.add(code);
      for (const character of code) seen.add(character);
    }
    expect(codes.size).toBe(2_000);
    expect(seen.size).toBe(32);
  });
});
