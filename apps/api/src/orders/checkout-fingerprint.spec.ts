import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  FINGERPRINT_VERSION,
  fingerprintsEqual,
  requestFingerprint,
  type FingerprintInput,
} from "./checkout-fingerprint.js";

const base: FingerprintInput = {
  cartId: "11111111-1111-4111-8111-111111111111",
  email: "buyer@example.com",
  phone: "+380501234567",
  firstName: "Іван",
  lastName: "Петренко",
  shippingAddress: { countryCode: "UA", city: "Київ", line1: "вул. Хрещатик 1" },
  billingAddress: null,
  locale: "uk",
  expectedTotal: { amount: 12_500, currency: "UAH" },
  shipping: null,
};

describe("canonicalJson", () => {
  it("sorts object keys at every depth and keeps array order", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, 2, 1], c: null } })).toBe(
      '{"a":{"c":null,"d":[3,2,1]},"b":1}',
    );
  });

  it("is the same for any key order of the input", () => {
    expect(canonicalJson({ a: 1, b: 2, c: { x: 1, y: 2 } })).toBe(
      canonicalJson({ c: { y: 2, x: 1 }, b: 2, a: 1 }),
    );
  });

  it("refuses values JSON cannot carry exactly (a bug of the caller)", () => {
    expect(() => canonicalJson({ a: undefined })).toThrow(RangeError);
    expect(() => canonicalJson({ a: Number.NaN })).toThrow(RangeError);
    expect(() => canonicalJson({ a: () => 1 })).toThrow(RangeError);
    expect(() => canonicalJson({ a: 10n })).toThrow(RangeError);
  });
});

describe("requestFingerprint", () => {
  it("preserves the exact deployed v2 digest for omitted paymentMethod", () => {
    expect(requestFingerprint({ ...base, paymentMethod: undefined })).toBe(
      requestFingerprint(base),
    );
    expect(requestFingerprint(base)).toBe(
      "888dac59eb62020a896f1d3202ffb0a4eb6917dd1bf64651fd461323dd39de4e",
    );
  });

  it("uses v3 only for explicit intent and distinguishes changed methods", () => {
    const input = { ...base, paymentMethod: "fake" };
    const expected = createHash("sha256")
      .update(canonicalJson({ v: 3, ...input }))
      .digest("hex");
    expect(requestFingerprint(input)).toBe(expected);
    expect(requestFingerprint(input)).not.toBe(
      requestFingerprint({ ...input, paymentMethod: "liqpay" }),
    );
  });

  it("is a SHA-256 hex digest, stable for the same request", () => {
    const fingerprint = requestFingerprint(base);
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(requestFingerprint({ ...base })).toBe(fingerprint);
  });

  it("does not depend on the key order of the address", () => {
    const reordered: FingerprintInput = {
      ...base,
      shippingAddress: { line1: "вул. Хрещатик 1", city: "Київ", countryCode: "UA" },
    };
    expect(requestFingerprint(reordered)).toBe(requestFingerprint(base));
  });

  const changes: [string, Partial<FingerprintInput>][] = [
    ["the cart", { cartId: "22222222-2222-4222-8222-222222222222" }],
    ["the email", { email: "other@example.com" }],
    ["the phone", { phone: "+380501234568" }],
    ["the first name", { firstName: "Іваn" }],
    ["the last name", { lastName: "Петренко " }],
    ["the shipping address", { shippingAddress: { countryCode: "UA", city: "Львів", line1: "x" } }],
    ["a missing shipping address", { shippingAddress: null }],
    ["the billing address", { billingAddress: { countryCode: "UA", city: "Київ", line1: "y" } }],
    ["the locale", { locale: "en" }],
    ["the expected amount", { expectedTotal: { amount: 12_501, currency: "UAH" } }],
    ["the expected currency", { expectedTotal: { amount: 12_500, currency: "USD" } }],
    ["a shipping method", { shipping: { methodCode: "courier" } }],
    ["a pickup point", { shipping: { methodCode: "courier", pickupPointRef: "point-1" } }],
  ];

  it.each(changes)("changes with %s", (_name, change) => {
    expect(requestFingerprint({ ...base, ...change })).not.toBe(requestFingerprint(base));
  });

  it("tells methods and pickup points apart", () => {
    const point = (pickupPointRef: string) =>
      requestFingerprint({ ...base, shipping: { methodCode: "branch", pickupPointRef } });
    expect(point("a")).not.toBe(point("b"));
    expect(requestFingerprint({ ...base, shipping: { methodCode: "a" } })).not.toBe(
      requestFingerprint({ ...base, shipping: { methodCode: "b" } }),
    );
  });

  it("is version 2 (ADR 0029): the same request never matches a version 1 fingerprint", () => {
    expect(FINGERPRINT_VERSION).toBe(2);
    const version1Fields: Record<string, unknown> = { ...base };
    delete version1Fields["shipping"];
    const version1 = createHash("sha256")
      .update(canonicalJson({ v: 1, ...version1Fields }))
      .digest("hex");
    expect(requestFingerprint(base)).not.toBe(version1);
    expect(fingerprintsEqual(version1, requestFingerprint(base))).toBe(false);
  });

  it("cannot be confused by moving text between fields (no ambiguous concatenation)", () => {
    const one = requestFingerprint({ ...base, firstName: "ab", lastName: "c" });
    const two = requestFingerprint({ ...base, firstName: "a", lastName: "bc" });
    expect(one).not.toBe(two);
  });
});

describe("fingerprintsEqual", () => {
  const fingerprint = requestFingerprint(base);

  it("is true for the same digest and false for any other", () => {
    expect(fingerprintsEqual(fingerprint, fingerprint)).toBe(true);
    expect(fingerprintsEqual(fingerprint, requestFingerprint({ ...base, locale: "en" }))).toBe(
      false,
    );
  });

  it("is false (never throws) for a different length or a malformed value", () => {
    expect(fingerprintsEqual(fingerprint, fingerprint.slice(0, 63))).toBe(false);
    expect(fingerprintsEqual(fingerprint, "")).toBe(false);
    expect(fingerprintsEqual("not hex", "not hex")).toBe(false);
    expect(fingerprintsEqual(fingerprint, `${fingerprint}0`)).toBe(false);
  });

  it("differs in the last character only: still false", () => {
    const flipped = `${fingerprint.slice(0, 63)}${fingerprint.endsWith("0") ? "1" : "0"}`;
    expect(fingerprintsEqual(fingerprint, flipped)).toBe(false);
  });
});
