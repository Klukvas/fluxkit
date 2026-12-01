import type { Logger } from "@nestjs/common";
import {
  CARRIER_REFERENCE_PATTERN,
  confirmCodEcho,
  MAX_AMOUNT,
  type CodEchoReading,
  type Money,
  type WaybillCreated,
} from "@fluxkit/core";
import type { ShipmentRow } from "../../orders/orders.repository.js";

/** The answer of a create or reconcile split into what may be stored; `undefined` refs mean the answer broke the port. */
export interface CheckedWaybill {
  readonly providerRef: string;
  readonly trackingNumber: string;
  /** `null` also when the carrier's cost was malformed or in another currency (logged; the waybill is still stored). */
  readonly carrierCostAmount: number | null;
  /** The carrier's COD echo read against the shipment's COD amount (ADR 0063 §8); `null` for a shipment without COD. */
  readonly cod: CodEchoReading | null;
}

/** The COD amount a shipment asks the carrier to collect, `null` for a shipment without cash on delivery. */
export function codAmountOf(row: ShipmentRow): Money | null {
  if (row.codAmount === null || row.codCurrency === null) {
    return null;
  }
  return { amount: row.codAmount, currency: row.codCurrency } as Money;
}

/** The storable part of a waybill answer; `undefined` when its refs break the port (nothing of it is stored). */
export function checkWaybill(
  row: ShipmentRow,
  value: WaybillCreated,
  operation: "createWaybill" | "findWaybill",
  logger: Logger,
): CheckedWaybill | undefined {
  const candidate = value as Partial<WaybillCreated> | null;
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    typeof candidate.providerRef !== "string" ||
    !CARRIER_REFERENCE_PATTERN.test(candidate.providerRef) ||
    typeof candidate.trackingNumber !== "string" ||
    !CARRIER_REFERENCE_PATTERN.test(candidate.trackingNumber)
  ) {
    return undefined;
  }
  const cost = candidate.carrierCost;
  let carrierCostAmount: number | null = null;
  if (cost !== null && cost !== undefined) {
    if (
      Number.isSafeInteger(cost.amount) &&
      cost.amount >= 0 &&
      cost.amount <= MAX_AMOUNT &&
      cost.currency === row.currency
    ) {
      carrierCostAmount = cost.amount;
    } else {
      logger.warn(`Shipment ${row.id} ${operation}: the carrier cost breaks the port; not stored`);
    }
  }
  const requested = codAmountOf(row);
  return {
    providerRef: candidate.providerRef,
    trackingNumber: candidate.trackingNumber,
    carrierCostAmount,
    cod: requested === null ? null : confirmCodEcho(requested, candidate.cod),
  };
}
