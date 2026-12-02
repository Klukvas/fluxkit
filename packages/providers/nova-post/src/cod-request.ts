import {
  MAX_AMOUNT,
  ORDER_NUMBER_PATTERN,
  PROVIDER_CODE_NOT_SENT,
  providerFailure,
  providerOk,
  type Money,
  type WaybillRequest,
} from "@fluxkit/core";
import { z } from "zod";

/** S1-UNKNOWN. This injected fixture protocol is not a production agreement or wire format. */
export interface StubCodProtocol {
  readonly serviceId?: number;
  readonly branchRef: string;
  readonly service: string | null;
  readonly maxAmountMinor?: number;
  readonly agreementMaxAmountMinor: number;
  readonly encodeAmount?: (minor: number) => number;
}

function isPositiveAmount(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= MAX_AMOUNT
  );
}

type ConfiguredProtocol = StubCodProtocol &
  Required<Pick<StubCodProtocol, "serviceId" | "maxAmountMinor" | "encodeAmount">>;

export function isConfiguredStubCodProtocol(
  protocol: StubCodProtocol,
): protocol is ConfiguredProtocol {
  const { serviceId, maxAmountMinor, agreementMaxAmountMinor, encodeAmount, branchRef } = protocol;
  return (
    isPositiveAmount(serviceId) &&
    isPositiveAmount(maxAmountMinor) &&
    isPositiveAmount(agreementMaxAmountMinor) &&
    maxAmountMinor <= agreementMaxAmountMinor &&
    typeof encodeAmount === "function" &&
    /^[0-9]{1,10}(?![\s\S])/.test(branchRef)
  );
}

export function buildCodService(input: WaybillRequest, protocol: StubCodProtocol | undefined) {
  const { cod, destination, clientReference } = input;
  if (protocol === undefined) {
    return providerFailure("not_supported", ["cod_stub_only", PROVIDER_CODE_NOT_SENT]);
  }
  if (
    !isConfiguredStubCodProtocol(protocol) ||
    destination.kind !== "pickup_point" ||
    destination.pickupPointRef !== protocol.branchRef ||
    input.service !== protocol.service ||
    !ORDER_NUMBER_PATTERN.test(clientReference) ||
    cod?.currency !== "UAH" ||
    !isPositiveAmount(cod.amount) ||
    cod.amount > protocol.maxAmountMinor
  ) {
    return providerFailure("not_supported", ["cod_request_invalid", PROVIDER_CODE_NOT_SENT]);
  }
  // S1-UNKNOWN: the fixture codec uses integer UAH minor units on both wires.
  const amount = protocol.encodeAmount(cod.amount);
  const bank = isPositiveAmount(amount) ? cod.readBankProfile?.() : undefined;
  if (bank?.currency !== "UAH") {
    return providerFailure("not_supported", ["cod_profile_unavailable", PROVIDER_CODE_NOT_SENT]);
  }
  return providerOk({
    serviceCode: "COD",
    serviceName: "PaymentControl",
    serviceId: protocol.serviceId,
    shipmentParcelRowNumber: null,
    amount,
    payerType: "Recipient",
    contractNumber: bank.contractNumber,
    additionalParameters: {
      cod: {
        bankAccount: {
          amount,
          currencyCode: bank.currency,
          bankAccountId: bank.merchantTaxId,
          bankAccountName: bank.iban,
          description: `Order ${clientReference}`,
          commissionPayer: "Recipient",
        },
      },
    },
  });
}

const serviceMarker = z.object({
  serviceCode: z.unknown().optional(),
  serviceName: z.unknown().optional(),
});
const echoSchema = z.object({
  serviceCode: z.literal("COD"),
  serviceName: z.literal("PaymentControl"),
  amount: z.number(),
  additionalParameters: z.object({
    cod: z.object({
      bankAccount: z.object({ amount: z.number(), currencyCode: z.literal("UAH") }),
    }),
  }),
});

/** An existing waybill with a bad or missing echo still exists. Expose only independently confirmed money. */
export function parseCodEcho(services: unknown): Money | null {
  if (!Array.isArray(services)) return null;
  const candidates = services.filter((entry: unknown) => {
    const marker = serviceMarker.safeParse(entry);
    return (
      marker.success &&
      (marker.data.serviceCode === "COD" || marker.data.serviceName === "PaymentControl")
    );
  });
  if (candidates.length !== 1) return null;
  const echo = echoSchema.safeParse(candidates[0]);
  if (!echo.success) return null;
  const { amount } = echo.data;
  const account = echo.data.additionalParameters.cod.bankAccount;
  return isPositiveAmount(amount) && amount === account.amount ? { amount, currency: "UAH" } : null;
}
