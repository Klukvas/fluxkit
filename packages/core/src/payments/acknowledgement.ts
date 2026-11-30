import type { PaymentWebhookAcknowledgement } from "./provider-port.js";

const KEY = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** UTF-8 size without a Node/DOM dependency. JSON serialization escapes lone surrogates. */
function utf8Size(text: string): number {
  let size = 0;
  for (const character of text) {
    const point = character.codePointAt(0) as number;
    size += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
  }
  return size;
}

/**
 * ADR 0062: validate and snapshot before response bytes. Never execute getters or custom serialization.
 * Returning the checked serialized snapshot also prevents subsequent provider mutation changing the response.
 */
export function serializePaymentWebhookAcknowledgement(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const keys = Reflect.ownKeys(value);
  if (keys.length < 1 || keys.length > 8) return null;
  const snapshot: Record<string, string | number | boolean | null> = Object.create(null) as Record<
    string,
    string | number | boolean | null
  >;
  for (const key of keys) {
    if (typeof key !== "string" || !KEY.test(key)) return null;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) return null;
    const scalar: unknown = descriptor.value;
    if (!(
      scalar === null ||
      typeof scalar === "boolean" ||
      (typeof scalar === "string" && [...scalar].length <= 256) ||
      (typeof scalar === "number" && Number.isSafeInteger(scalar))
    ))
      return null;
    snapshot[key] = scalar;
  }
  const body = JSON.stringify(snapshot);
  return utf8Size(body) <= 2048 ? body : null;
}

export function isPaymentWebhookAcknowledgement(
  value: unknown,
): value is PaymentWebhookAcknowledgement {
  return serializePaymentWebhookAcknowledgement(value) !== null;
}
