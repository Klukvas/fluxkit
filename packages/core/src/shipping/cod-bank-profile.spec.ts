import { describe, expect, it } from "vitest";
import { isCodContractNumber, isCodMerchantTaxId, isUkrainianIban } from "./cod-bank-profile.js";

// Synthetic Ukrainian accounts, calculated with integer arithmetic independently of the validator.
const iban = "UA890000000000000000000000000";
const alphabeticIban = "UA13000000000000000000000000A";

describe("Ukrainian IBAN", () => {
  it.each([
    iban,
    alphabeticIban,
    "UA060000080000000000000000000",
    "UA970000600000000000000000000",
    "UA980000190000000000000000000",
  ])("accepts the canonical synthetic vector %s", (value) =>
    expect(isUkrainianIban(value)).toBe(true),
  );

  it.each([
    "UA890000000000000000000000001",
    "UA880000000000000000000000000",
    "UA000000000000000000000000000",
    "UA010000000000000000000000000",
    "UA990000000000000000000000000",
    // The following out-of-range check digits can still give remainder 1.
    "UA000000600000000000000000000",
    "UA010000190000000000000000000",
    "UA99000016000000000000000000A",
    "GB82WEST12345698765432",
    iban.slice(0, -1),
    iban + "0",
    iban.replace("890", "89A"),
    alphabeticIban.toLowerCase(),
    alphabeticIban.replace(/A$/, "a"),
    iban.replace("89", "８９"),
    iban.replace("89", "8 9"),
    iban + "\n",
    " " + iban,
  ])("rejects the invalid vector %j", (value) => expect(isUkrainianIban(value)).toBe(false));
});

describe("COD merchant tax ID", () => {
  it.each(["00000001", "0000000001"])("preserves a valid %s", (value) =>
    expect(isCodMerchantTaxId(value)).toBe(true),
  );
  it.each(["1234567", "123456789", "12345678901", "1234567１", "12345678\n", " 12345678"])(
    "rejects %j",
    (value) => expect(isCodMerchantTaxId(value)).toBe(false),
  );
});

describe("COD contract number", () => {
  it.each(["!", "~", "Agreement 01/2", "X".repeat(64)])("accepts %s", (value) =>
    expect(isCodContractNumber(value)).toBe(true),
  );
  it.each(["", "X".repeat(65), " X", "X ", "X\n", "X\tY", "X\u0000Y", "X\u007f", "X\u00a0Y", "📄"])(
    "rejects %j",
    (value) => expect(isCodContractNumber(value)).toBe(false),
  );
});
