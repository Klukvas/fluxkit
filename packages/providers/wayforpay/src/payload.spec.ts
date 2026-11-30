import { describe, expect, it } from "vitest";
import { bindFact, providerPaymentFactProblems } from "@fluxkit/core";
import { basketOf, factOf, invoiceUrlValid, FACT_FIELDS, REFUND_FIELDS } from "./payload.js";
import { parseRawObject, scalarFields, signFields, signatureValid } from "./signature.js";
import { createInput, PAYMENT_ID } from "./test-support/fixtures.js";
import {
  STUB_MERCHANT,
  STUB_SECRET,
  syntheticFact,
  syntheticSignature,
} from "./test-support/stub-wayforpay.js";

const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
describe("strict signed scalar representations (synthetic, not S1)", () => {
  it.each(["1250", "1250.0", "1250.00", '"1250"', '"1250.0"', '"1250.00"'])(
    "preserves amount token %s",
    (amount) => {
      const body = JSON.stringify(syntheticFact(PAYMENT_ID)).replace(
        '"amount":"1250.00"',
        `"amount":${amount}`,
      );
      const raw = parseRawObject(Buffer.from(body));
      const scalar = amount.startsWith('"') ? (JSON.parse(amount) as string) : amount;
      expect(raw.scalars.amount).toBe(scalar);
      const fields = scalarFields(raw, FACT_FIELDS);
      expect(fields).toBeDefined();
      const signature = syntheticSignature([
        STUB_MERCHANT,
        PAYMENT_ID,
        scalar,
        "UAH",
        "",
        "",
        "Approved",
        "1100",
      ]);
      const signed = { ...raw, values: { ...raw.values, merchantSignature: signature } };
      expect(factOf(signed, STUB_MERCHANT, STUB_SECRET)?.amount.amount).toBe(125000);
      if (scalar !== "1250.00") expect(factOf(raw, STUB_MERCHANT, STUB_SECRET)).toBeUndefined();
    },
  );
  it.each([
    '{"amount":1,"amount":2}',
    '{"amount":1,"\\u0061mount":2}',
    '{"x":{"a":1,"a":2}}',
    '{"x":[{"a":1,"a":2}]}',
    '{"a":1} trailing',
    '{"x":NaN}',
    '{"x":01}',
    '{"x":"\\uZZZZ"}',
  ])("rejects malformed/duplicate raw JSON %s", (value) =>
    expect(() => parseRawObject(Buffer.from(value))).toThrow(),
  );
  it("refuses invalid UTF-8, oversized and deeply nested bodies", () => {
    expect(() => parseRawObject(Uint8Array.of(0xff))).toThrow();
    expect(() => parseRawObject(Buffer.alloc(65537))).toThrow();
    expect(() => parseRawObject(Buffer.from('{"a":'.repeat(18) + "0" + "}".repeat(18)))).toThrow();
  });
  it.each([null, [], {}, true])("rejects non-scalar signed fields %s", (value) => {
    const raw = parseRawObject(bytes(syntheticFact(PAYMENT_ID, { amount: value })));
    expect(scalarFields(raw, FACT_FIELDS)).toBeUndefined();
  });
  it.each(["", "a".repeat(31), "a".repeat(33), "z".repeat(32), "a".repeat(32) + "\n"])(
    "validates digest encoding and length",
    (signature) => expect(signatureValid(["a"], signature, STUB_SECRET)).toBe(false),
  );
  it("uses documented independent synthetic operation vectors", () => {
    const vectors = [
      [
        STUB_MERCHANT,
        "shop.example",
        PAYMENT_ID,
        "1796032800",
        "1250.00",
        "UAH",
        "Товар A",
        "Item B",
        "2",
        "1",
        "500.00",
        "250.00",
      ],
      [STUB_MERCHANT, PAYMENT_ID],
      [STUB_MERCHANT, PAYMENT_ID, "1250.00", "UAH"],
      [STUB_MERCHANT, PAYMENT_ID, "1250.00", "UAH", "", "", "Approved", "1100"],
      [STUB_MERCHANT, PAYMENT_ID, "Refunded", "1100"],
      [PAYMENT_ID, "accept", "1796032800"],
    ];
    // Golden synthetic digests computed independently with Python hmac/hashlib, never vendor evidence.
    const goldens = [
      "aecf70e47cee3b1ecec0a9ad087f1383",
      "30e0b004acf6e2574c9c26de561bb8c5",
      "ec1c6f76092a2f1a42bf923014a97736",
      "8a013a577140f00820ea7455353aa5f3",
      "371f4fea72dda2b77ad8e2e59f090016",
      "5d267ef98c0924d258f048981acf2922",
    ];
    const operations = [
      "CREATE_INVOICE",
      "CHECK_STATUS request",
      "REFUND request",
      "Webhook / CHECK_STATUS response",
      "REFUND response",
      "Webhook acknowledgement",
    ];
    for (const [index, fields] of vectors.entries()) {
      const golden = goldens[index] ?? "";
      expect(signFields(fields, STUB_SECRET), operations[index]).toBe(golden);
      expect(signatureValid(fields, golden.toUpperCase(), STUB_SECRET)).toBe(true);
    }
    // Synthetic REMOVE_INVOICE signature only; the adapter never sends this disabled operation.
    expect(signFields([STUB_MERCHANT, PAYMENT_ID], STUB_SECRET)).toBe(
      "30e0b004acf6e2574c9c26de561bb8c5",
    );
    expect(REFUND_FIELDS).toEqual([
      "merchantAccount",
      "orderReference",
      "transactionStatus",
      "reasonCode",
    ]);
  });
});
describe("fact mapping and contract helpers", () => {
  it.each([
    ["InProcessing", "processing"],
    ["Pending", "processing"],
    ["WaitingAuthComplete", "authorized"],
    ["Approved", "succeeded"],
    ["Expired", "expired"],
    ["Declined", "failed"],
    ["RefundInProcessing", null],
    ["Refunded", null],
    ["Voided", null],
    ["approved", null],
    ["Other", null],
  ])("maps %s to %s", (status, mapped) => {
    const raw = parseRawObject(
      bytes(
        syntheticFact(PAYMENT_ID, {
          transactionStatus: status,
          processingDate: "2099-01-01",
          finalAmount: 0,
          refundAmount: 1250,
        }),
      ),
    );
    const fact = factOf(raw, STUB_MERCHANT, STUB_SECRET, PAYMENT_ID);
    expect(fact).toMatchObject({
      status: mapped,
      modifiedAt: new Date(0),
      finalAmount: null,
      refunds: [],
      card: null,
    });
    expect(providerPaymentFactProblems(fact)).toEqual([]);
    if (fact !== undefined) {
      expect(
        bindFact(fact, {
          id: PAYMENT_ID,
          providerPaymentId: PAYMENT_ID,
          amount: { amount: 125000, currency: "UAH" },
        }).ok,
      ).toBe(true);
      expect(
        bindFact(fact, {
          id: PAYMENT_ID,
          providerPaymentId: PAYMENT_ID,
          amount: { amount: 125001, currency: "UAH" },
        }).ok,
      ).toBe(false);
    }
  });
  it.each([
    { merchantAccount: "different_merchant" },
    { currency: "EUR" },
    { amount: "1e2" },
    { amount: "1.001" },
    { amount: "-1.00" },
    { orderReference: "wrong" },
    { authCode: "a;b" },
  ])("refuses invalid signed identity/money", (overrides) => {
    expect(
      factOf(
        parseRawObject(bytes(syntheticFact(PAYMENT_ID, overrides))),
        STUB_MERCHANT,
        STUB_SECRET,
        PAYMENT_ID,
      ),
    ).toBeUndefined();
  });
  it("builds exact basket arrays and falls back on server totals for discounts/taxes", () => {
    expect(basketOf(createInput())).toEqual({
      productName: ["Демо товар"],
      productCount: [2],
      productPrice: ["625.00"],
    });
    expect(basketOf(createInput({ amount: { amount: 124999, currency: "UAH" } }))).toEqual({
      productName: ["Замовлення DEMO-1"],
      productCount: [1],
      productPrice: ["1249.99"],
    });
    expect(basketOf(createInput({ lines: [] })).productPrice).toEqual(["1250.00"]);
  });
  // TODO(fluxkit): step 2 adds the WayForPay scenario variant
  // checkPaymentProviderContract is monolithic: it requires header signatures, conclusive unknown not_found,
  // and polling our refund UUID. These contradict the body signature and non-attributable full refund wire contract.
});
describe("invoice URL allowlist", () => {
  it.each(["https://secure.wayforpay.com/invoice/demo", "https://secure.wayforpay.com:443/x"])(
    "allows %s",
    (url) => expect(invoiceUrlValid(url)).toBe(true),
  );
  it.each([
    "http://secure.wayforpay.com/x",
    "https://secure.wayforpay.com.evil.example/x",
    "https://secure.wayforpay.com:444/x",
    "https://user@secure.wayforpay.com/x",
    "https://secure.wayforpay.com@evil.example/x",
    "https://secure.wayforpay.com/with space",
    "https://secure.wayforpay.com/київ",
    "https://secure.wayforpay.com/\\evil",
    `https://secure.wayforpay.com/${"a".repeat(2048)}`,
    "javascript:alert(1)",
  ])("refuses %s", (url) => expect(invoiceUrlValid(url)).toBe(false));
});

describe("signed scalar Unicode ambiguity", () => {
  it("refuses an unpaired surrogate whose UTF-8 HMAC would collapse to replacement character", () => {
    const raw = parseRawObject(bytes(syntheticFact(PAYMENT_ID, { authCode: "\ud800" })));
    expect(factOf(raw, STUB_MERCHANT, STUB_SECRET)).toBeUndefined();
  });
});

describe("basket signature ambiguity", () => {
  it("uses the localized exact-total fallback when a line name contains an unpaired surrogate", () => {
    const input = createInput();
    const basket = basketOf({
      ...input,
      lines: input.lines.map((line) => ({ ...line, name: "\ud800" })),
    });
    expect(basket).toEqual({
      productName: ["Замовлення DEMO-1"],
      productCount: [1],
      productPrice: ["1250.00"],
    });
  });
});

describe("unknown statuses never inherit object prototype members", () => {
  it.each(["constructor", "toString", "__proto__", "valueOf", "hasOwnProperty"])(
    "maps signed %s to null",
    (transactionStatus) => {
      const raw = parseRawObject(bytes(syntheticFact(PAYMENT_ID, { transactionStatus })));
      const fact = factOf(raw, STUB_MERCHANT, STUB_SECRET);
      expect(fact?.status).toBeNull();
      expect(providerPaymentFactProblems(fact)).toEqual([]);
    },
  );
});
