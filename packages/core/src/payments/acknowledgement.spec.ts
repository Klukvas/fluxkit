import { describe, expect, it } from "vitest";
import { serializePaymentWebhookAcknowledgement } from "./acknowledgement.js";

describe("bounded webhook acknowledgement", () => {
  it("serializes one to eight own scalar data properties", () => {
    expect(
      serializePaymentWebhookAcknowledgement({
        reference: "x",
        status: true,
        count: 0,
        extra: null,
      }),
    ).toBe('{"reference":"x","status":true,"count":0,"extra":null}');
    expect(
      serializePaymentWebhookAcknowledgement({ ["a".repeat(64)]: "x".repeat(256) }),
    ).not.toBeNull();
    expect(
      serializePaymentWebhookAcknowledgement(
        Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`a${i}`, i])),
      ),
    ).not.toBeNull();
  });
  it("rejects malformed shape and keys without executing accessors or custom serialization", () => {
    let calls = 0;
    const getter = Object.defineProperty({}, "value", {
      enumerable: true,
      get: () => {
        calls++;
        return "bad";
      },
    });
    for (const value of [
      null,
      [],
      {},
      { a: [] },
      { a: {} },
      { a: undefined },
      { a: 1.5 },
      { a: NaN },
      { a: Number.MAX_SAFE_INTEGER + 1 },
      { "1bad": "x" },
      { ["a".repeat(65)]: "x" },
      { a: "x".repeat(257) },
      getter,
      {
        toJSON: () => {
          calls++;
          return {};
        },
      },
      new Date(),
      Object.create({ inherited: true }),
      Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`a${i}`, i])),
      { [Symbol("a")]: 1, a: 1 },
      Object.defineProperty({}, "a", { value: 1 }),
    ])
      expect(serializePaymentWebhookAcknowledgement(value)).toBeNull();
    expect(calls).toBe(0);
  });
  it("bounds the serialized UTF-8 bytes, including escaping and multibyte strings", () => {
    expect(serializePaymentWebhookAcknowledgement({ a: "я".repeat(256) })).not.toBeNull();
    expect(serializePaymentWebhookAcknowledgement({ a: "😀".repeat(256) })).not.toBeNull();
    const exact = Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [`a${i}`, "x".repeat(i === 7 ? 191 : 256)]),
    );
    expect(serializePaymentWebhookAcknowledgement(exact)?.length).toBe(2048);
    expect(serializePaymentWebhookAcknowledgement({ ...exact, a7: "x".repeat(192) })).toBeNull();
    expect(
      serializePaymentWebhookAcknowledgement(
        Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`a${i}`, "я".repeat(256)])),
      ),
    ).toBeNull();
    expect(
      serializePaymentWebhookAcknowledgement({ a: "\u0000".repeat(256), b: "\u0000".repeat(256) }),
    ).toBeNull();
  });
});
