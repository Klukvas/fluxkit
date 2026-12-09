import { describe, expect, it } from "vitest";
import type { ShippingOption } from "@fluxkit/api-client";
import { selectManualCodShipping, manualCodObservations } from "./support/admin-preconditions.ts";

const option: ShippingOption = {
  methodCode: "nova_post_branch",
  providerCode: "nova_post",
  kind: "pickup_point",
  available: true,
  title: "Private localized title",
  description: null,
  countryCodes: ["UA"],
  price: { amount: 0, currency: "UAH" },
  total: { amount: 100, currency: "UAH" },
  payer: "recipient_on_delivery",
  estimate: null,
  discountAmount: null,
  payablePrice: null,
  discountTotal: null,
  discountStatus: null,
};
const method = {
  code: option.methodCode,
  providerCode: option.providerCode,
  kind: option.kind,
  isActive: true,
  codEnabled: true,
  codMode: "manual",
};

describe("production admin manual COD preconditions", () => {
  it("selects an offered provider-backed manual pickup method, as ADR 0066 requires", () => {
    expect(selectManualCodShipping([option], { items: [method] })).toBe(option);
  });
  it("never infers manual COD from a providerless address or a carrier-mode method", () => {
    const providerless = { ...option, kind: "address" as const, providerCode: null };
    expect(
      selectManualCodShipping([providerless], {
        items: [{ ...method, kind: "address", providerCode: null }],
      }),
    ).toBeUndefined();
    expect(
      selectManualCodShipping([option], { items: [{ ...method, codMode: "carrier" }] }),
    ).toBeUndefined();
  });
  it("refuses unavailable, inactive, disabled, missing, mismatched and unsupported methods", () => {
    for (const changed of [
      { ...method, isActive: false },
      { ...method, codEnabled: false },
      { ...method, providerCode: "another" },
      { ...method, kind: "address" },
    ])
      expect(selectManualCodShipping([option], { items: [changed] })).toBeUndefined();
    expect(
      selectManualCodShipping([{ ...option, available: false }], { items: [method] }),
    ).toBeUndefined();
    expect(selectManualCodShipping([option], { items: [] })).toBeUndefined();
    expect(
      selectManualCodShipping([{ ...option, providerCode: "other" }], {
        items: [{ ...method, providerCode: "other" }],
      }),
    ).toBeUndefined();
    expect(
      selectManualCodShipping([{ ...option, kind: "store_pickup" }], {
        items: [{ ...method, kind: "store_pickup" }],
      }),
    ).toBeUndefined();
    expect(
      selectManualCodShipping([{ ...option, kind: "address" }], {
        items: [{ ...method, kind: "address" }],
      })?.kind,
    ).toBe("address");
  });
  it("fails malformed or ambiguous configuration rather than reporting an unavailable fixture", () => {
    for (const value of [{}, { items: [{}] }, { items: [method, method] }])
      expect(() => selectManualCodShipping([option], value)).toThrow();
  });
  it("reports only technical offer fields and fixed eligibility reasons", () => {
    expect(manualCodObservations([option], { items: [{ ...method, codEnabled: false }] })).toEqual([
      {
        methodCode: "nova_post_branch",
        providerCode: "nova_post",
        kind: "pickup_point",
        available: true,
        reason: undefined,
        exclusion: "cod_disabled",
      },
    ]);
    expect(JSON.stringify(manualCodObservations([option], { items: [method] }))).not.toContain(
      option.title,
    );
  });
});
