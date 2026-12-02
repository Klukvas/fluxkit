import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCodEcho } from "./cod-request.js";
import { NovaPostHttp } from "./http.js";
import { NovaPostShippingProvider } from "./nova-post-provider.js";
import { live, VALID_SETTINGS, waybillRequest } from "./test-support/fixtures.js";
import {
  captureLogger,
  startStubCarrier,
  STUB_API_KEY,
  type StubCarrier,
} from "./test-support/stub-carrier.js";

const protocol = Object.freeze({
  serviceId: 771001,
  branchRef: "700005",
  service: null,
  maxAmountMinor: 50_000,
  agreementMaxAmountMinor: 50_000,
  encodeAmount: (minor: number) => minor,
});

const bank = Object.freeze({
  contractNumber: "synthetic_cod_wire_agreement",
  merchantTaxId: "0000000137",
  iban: "UA890000000000000000000000000",
  currency: "UAH" as const,
});

function waybill() {
  return waybillRequest({
    payer: "sender",
    declaredValue: { amount: 21_001, currency: "UAH" },
    settings: { ...VALID_SETTINGS, payerContractNumber: "freight-fixture" },
    description: "Not the bank purpose",
    cod: { amount: 33_645, currency: "UAH", readBankProfile: () => bank },
  });
}

function providerOn(baseUrl: string) {
  const logger = captureLogger();
  const http = new NovaPostHttp({ baseUrl, apiKey: STUB_API_KEY, logger });
  return { provider: new NovaPostShippingProvider(http, logger, protocol), logger };
}

describe("the injected COD protocol cannot send outside the loopback stub", () => {
  it.each([
    "https://api.novapost.com/v.1.0",
    "http://127.0.0.1/v.1.0",
    "http://127.0.0.1:9000@carrier.invalid/v.1.0",
    "http://127.0.0.1:9000/v.1.0?next=carrier.invalid",
  ])("rejects %s before the bank read and before fetch", async (baseUrl) => {
    const { provider } = providerOn(baseUrl);
    const readBankProfile = vi.fn(() => bank);
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      expect(
        await provider.createWaybill(
          waybillRequest({
            cod: { amount: 1, currency: "UAH", readBankProfile },
          }),
          live(),
        ),
      ).toEqual({
        ok: false,
        reason: "not_supported",
        providerCodes: ["cod_stub_only", "not_sent"],
      });
      expect(readBankProfile).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
});

const payment = (amount: number, inner = amount, currencyCode = "UAH") => ({
  serviceCode: "COD",
  serviceName: "PaymentControl",
  amount,
  additionalParameters: {
    cod: { bankAccount: { amount: inner, currencyCode, bankAccountName: bank.iban } },
  },
});

it("parses fixture echoes independently, returning only consistent money", () => {
  expect(parseCodEcho([payment(33_644)])).toEqual({ amount: 33_644, currency: "UAH" });
  expect(parseCodEcho([payment(33_645), { serviceCode: "COD" }])).toBeNull();
  expect(parseCodEcho([payment(33_645, 33_644)])).toBeNull();
  expect(parseCodEcho([payment(33_645, 33_645, "EUR")])).toBeNull();
  expect(parseCodEcho([payment(1.7)])).toBeNull();
  expect(parseCodEcho([])).toBeNull();
});

describe("Nova Post COD wire against the local carrier fixture", () => {
  let stub: StubCarrier;
  beforeEach(async () => {
    stub = await startStubCarrier();
  });
  afterEach(async () => {
    await stub.close();
  });

  function responses(services: unknown) {
    const createdAt = "2026-10-25T10:00:00.000Z";
    const waybill = {
      id: "00000000-0000-4000-8000-000000000001",
      number: "10000000001",
      clientOrder: "7K3M-9QX2",
      createdAt,
      services,
    };
    stub.override("createShipment", () => ({ status: 201, json: waybill }));
    stub.override("listShipments", () => ({
      status: 200,
      json: { current_page: 1, last_page: 1, total: 1, items: [waybill] },
    }));
  }

  const lookup = {
    clientReference: "7K3M-9QX2",
    createdAfter: "2026-10-25T09:00:00.000Z",
    createdBefore: "2026-10-25T11:00:00.000Z",
  };

  it("adds only the COD service to the freight body and exposes the independently echoed amount", async () => {
    responses([payment(33_644)]);
    const { provider } = providerOn(stub.baseUrl);
    const answer = await provider.createWaybill(waybill(), live());
    expect(answer).toMatchObject({ ok: true, value: { cod: { amount: 33_644, currency: "UAH" } } });
    expect(await provider.findWaybill(lookup, live())).toMatchObject({
      ok: true,
      value: { cod: { amount: 33_644, currency: "UAH" } },
    });
    const [request] = stub.of("createShipment");
    expect(request?.body).toMatchObject({
      payerType: "Sender",
      payerContractNumber: "freight-fixture",
      parcels: [{ insuranceCost: 211 }],
      services: [
        {
          serviceCode: "COD",
          serviceName: "PaymentControl",
          serviceId: 771001,
          shipmentParcelRowNumber: null,
          amount: 33_645,
          payerType: "Recipient",
          contractNumber: bank.contractNumber,
          additionalParameters: {
            cod: {
              bankAccount: {
                amount: 33_645,
                currencyCode: "UAH",
                bankAccountId: bank.merchantTaxId,
                bankAccountName: bank.iban,
                description: "Order 7K3M-9QX2",
                commissionPayer: "Recipient",
              },
            },
          },
        },
      ],
    });
    expect(JSON.stringify(answer)).not.toContain(bank.iban);
  });

  it.each([
    ["no service", undefined],
    ["inconsistent amounts", [payment(33_645, 33_644)]],
    ["wrong currency", [payment(33_645, 33_645, "EUR")]],
    [
      "missing account amount",
      [
        {
          ...payment(33_645),
          additionalParameters: { cod: { bankAccount: { currencyCode: "UAH" } } },
        },
      ],
    ],
    ["duplicate services", [payment(33_645), payment(33_645)]],
    ["conflicting service name", [{ ...payment(33_645), serviceName: "MoneyTransfer" }]],
    ["fractional amount", [payment(33_645.5)]],
  ])(
    "preserves waybill identity without confirming COD when there is %s",
    async (_case, services) => {
      responses(services);
      const { provider } = providerOn(stub.baseUrl);
      const shape = { ok: true, value: { trackingNumber: "10000000001", cod: null } };
      expect(await provider.createWaybill(waybill(), live())).toMatchObject(shape);
      expect(await provider.findWaybill(lookup, live())).toMatchObject(shape);
    },
  );

  it("keeps a COD 422 ambiguous and removes bank data from create/find codes and logs", async () => {
    const error = {
      errors: {
        [bank.contractNumber]: "malicious_echo",
        errorMessage: bank.contractNumber,
        iban: bank.iban,
        taxId: bank.merchantTaxId,
      },
    };
    for (const route of ["createShipment", "listShipments"] as const) {
      stub.override(route, () => ({ status: 422, json: error }));
    }
    const { provider, logger } = providerOn(stub.baseUrl);
    const answer = await provider.createWaybill(waybill(), live());
    expect(answer).toEqual({ ok: false, reason: "unavailable", providerCodes: ["422"] });
    const found = await provider.findWaybill(lookup, live());
    expect(found).toEqual({ ok: false, reason: "rejected", providerCodes: ["422"] });
    for (const value of [bank.contractNumber, bank.iban, bank.merchantTaxId]) {
      expect(JSON.stringify([answer, found, logger])).not.toContain(value);
    }
    expect(stub.of("createShipment")).toHaveLength(1);
  });
});
