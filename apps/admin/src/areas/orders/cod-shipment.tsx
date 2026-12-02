import type { AdminShipment } from "@fluxkit/api-client";
import { Alert, type DescriptionListItem, type Translator } from "@fluxkit/ui";
import { moneyText, type MoneyContext } from "./order-view";

/**
 * The cash-on-delivery facts of one shipment card (ADR 0063 §6, §8): what the carrier is asked to collect, what it
 * confirmed, and an open carrier operation. Nothing for a shipment without COD. Presentational.
 */
export function codShipmentItems(
  t: Translator,
  shipment: Pick<AdminShipment, "cod" | "codConfirmed" | "operation" | "origin">,
  money: MoneyContext,
  date: (value: string) => string,
): DescriptionListItem[] {
  if (shipment.cod === null) return [];
  const items: DescriptionListItem[] = [
    { id: "cod", term: t("shipment.field.cod"), description: moneyText(shipment.cod, money) },
    {
      id: "codConfirmed",
      term: t(
        shipment.origin === "manual"
          ? "shipment.manual.amountConfirmed"
          : "shipment.field.codConfirmed",
      ),
      description:
        shipment.codConfirmed === null ? (
          <span className="text-muted-foreground">{t("shipment.field.codNotConfirmed")}</span>
        ) : (
          moneyText(shipment.codConfirmed, money)
        ),
    },
  ];
  if (shipment.operation === null) return items;
  return [
    ...items,
    {
      id: "operation",
      term: t("shipment.field.operation"),
      description: t(`shipment.field.operation.${shipment.operation.kind}`, {
        at: date(shipment.operation.claimedAt),
      }),
    },
  ];
}

/** An open carrier operation blocks the order's next steps; a COD parcel that came back is not on the shelf yet. */
export function CodShipmentAlerts({
  t,
  shipment,
  confirmAbsentFrom = null,
}: {
  t: Translator;
  shipment: Pick<AdminShipment, "cod" | "operation" | "status">;
  /** The formatted time from which the open claim may be confirmed absent, while it is still ahead; else `null`. */
  confirmAbsentFrom?: string | null;
}) {
  return (
    <>
      {shipment.operation === null ? null : (
        <Alert variant="warning" title={t("shipment.card.operationTitle")}>
          <p>{t("shipment.card.operationBody")}</p>
          {confirmAbsentFrom === null ? null : (
            <p>{t("shipment.card.operationWait", { at: confirmAbsentFrom })}</p>
          )}
        </Alert>
      )}
      {shipment.cod !== null && shipment.status === "returned" ? (
        <Alert variant="info">{t("shipment.card.codReturned")}</Alert>
      ) : null}
    </>
  );
}
