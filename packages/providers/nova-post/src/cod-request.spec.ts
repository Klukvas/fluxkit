import { describe, expect, it, vi } from "vitest";
import { type Money, type WaybillRequest } from "@fluxkit/core";
import { buildCodService, type StubCodProtocol } from "./cod-request.js";
import { waybillRequest } from "./test-support/fixtures.js";

const protocol = Object.freeze({
  serviceId: 771001,
  branchRef: "700005",
  service: null,
  maxAmountMinor: 50_000,
  agreementMaxAmountMinor: 50_000,
  encodeAmount: (minor: number) => minor,
});

const bank = Object.freeze({
  contractNumber: "synthetic_cod_contract",
  merchantTaxId: "0012345678",
  iban: "UA213223130000026007233566001",
  currency: "UAH" as const,
});

function input(
  amount: number,
  currency: Money["currency"] = "UAH",
  read = (): typeof bank => bank,
): WaybillRequest {
  return waybillRequest({
    declaredValue: { amount: 21_001, currency: "UAH" },
    description: "Not the bank purpose",
    payer: "sender",
    cod: { amount, currency, readBankProfile: read },
  });
}

describe("Nova Post COD fixture wire", () => {
  it("encodes the server total once and independently of subtotal and declared value", () => {
    const encodeAmount = vi.fn(protocol.encodeAmount);
    // 30,000 subtotal + 5,125 shop shipping - 1,480 discount; the carrier never computes these.
    const result = buildCodService(input(33_645), { ...protocol, encodeAmount });
    expect(encodeAmount).toHaveBeenCalledExactlyOnceWith(33_645);
    expect(result).toEqual({
      ok: true,
      value: {
        serviceCode: "COD",
        serviceName: "PaymentControl",
        serviceId: 771001,
        shipmentParcelRowNumber: null,
        amount: 33_645,
        payerType: "Recipient",
        contractNumber: "synthetic_cod_contract",
        additionalParameters: {
          cod: {
            bankAccount: {
              amount: 33_645,
              currencyCode: "UAH",
              bankAccountId: "0012345678",
              bankAccountName: "UA213223130000026007233566001",
              description: "Order 7K3M-9QX2",
              commissionPayer: "Recipient",
            },
          },
        },
      },
    });
  });

  it.each([1, 50_000])("accepts %s minor units exactly", (amount) => {
    expect(buildCodService(input(amount), protocol)).toMatchObject({
      ok: true,
      value: { amount, additionalParameters: { cod: { bankAccount: { amount } } } },
    });
  });

  it.each([50_001, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    "refuses %s before the bank read",
    (amount) => {
      const read = vi.fn(() => bank);
      expect(buildCodService(input(amount, "UAH", read), protocol)).toMatchObject({ ok: false });
      expect(read).not.toHaveBeenCalled();
    },
  );

  it.each<[string, StubCodProtocol | undefined]>([
    ["no protocol", undefined],
    ["no service ID", { ...protocol, serviceId: undefined }],
    ["no cap", { ...protocol, maxAmountMinor: undefined }],
    ["no codec", { ...protocol, encodeAmount: undefined }],
    ["cap above agreement", { ...protocol, maxAmountMinor: 50_001 }],
  ])("refuses %s without reading the profile", (_case, fixture) => {
    const read = vi.fn(() => bank);
    expect(buildCodService(input(1, "UAH", read), fixture)).toMatchObject({ ok: false });
    expect(read).not.toHaveBeenCalled();
  });

  it("refuses non-UAH and an unsupported destination or service", () => {
    const read = vi.fn(() => bank);
    expect(buildCodService(input(1, "EUR", read), protocol)).toMatchObject({ ok: false });
    const locker = { kind: "pickup_point", cityRef: "123", pickupPointRef: "700006" } as const;
    expect(
      buildCodService({ ...input(1, "UAH", read), destination: locker }, protocol),
    ).toMatchObject({
      ok: false,
    });
    expect(buildCodService({ ...input(1, "UAH", read), service: "other" }, protocol)).toMatchObject(
      {
        ok: false,
      },
    );
    expect(read).not.toHaveBeenCalled();
  });
});
