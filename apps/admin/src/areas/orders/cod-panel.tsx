import type { AdminCodAttention, AdminOrder } from "@fluxkit/api-client";
import {
  Alert,
  Button,
  DescriptionList,
  type DescriptionListItem,
  type Translator,
} from "@fluxkit/ui";
import { formatDateTime } from "../../lib/format";
import { dispatchShipment } from "./cod-forms";
import { codAttentionKey, sortedAttention } from "./cod-view";
import { moneyText, type MoneyContext } from "./order-view";
import { activeShipment } from "./shipment-view";

/**
 * The cash-on-delivery part of the order detail (ADR 0063): what the carrier collects, the dispatch shipment, the payout
 * line, the closure, and the attention items with their "Resolve" action. Presentational: props in, markup out. The
 * payout reference, the evidence and the notes are operator text, rendered as text.
 */

export interface CodPanelProps {
  t: Translator;
  uiLocale: string;
  order: AdminOrder;
  dispatchDeadlinePassed: boolean;
  money: MoneyContext;
  /** The session may resolve attention items (`orders.write`). */
  mayResolve: boolean;
  busy: boolean;
  onResolve: (item: AdminCodAttention) => void;
}

function stageKey(order: AdminOrder, dispatchDeadlinePassed: boolean): string {
  if (order.codPayout !== null) return "settled";
  if (order.codClosureDisposition !== null) return "closed";
  switch (order.status) {
    case "awaiting_payment":
      if (order.codCollection === "manual") {
        if (activeShipment(order.shipments) !== null) return "manualRecorded";
        return dispatchDeadlinePassed ? "manualDeadlinePassed" : "awaitingManual";
      }
      return "awaiting";
    case "fulfilled_unpaid":
      return "dispatched";
    case "expired":
      return order.codCollection === "manual" ? "manualDeadlinePassed" : "ended";
    default:
      return "ended";
  }
}

function AttentionItem({
  t,
  uiLocale,
  order,
  money,
  item,
  mayResolve,
  busy,
  onResolve,
}: Omit<CodPanelProps, "order"> & { order: AdminOrder; item: AdminCodAttention }) {
  const code = codAttentionKey(item.code);
  const headingId = `cod-attention-${item.id}`;
  const shipment = order.shipments.find((entry) => entry.id === item.shipmentId) ?? null;
  const details: string[] = [];
  if (item.payoutReference !== null) {
    details.push(t("order.cod.attention.reference", { reference: item.payoutReference }));
  }
  if (item.amount !== null) {
    details.push(t("order.cod.attention.amount", { amount: moneyText(item.amount, money) }));
  }
  if (shipment !== null && shipment.trackingNumber !== null) {
    details.push(t("order.cod.attention.waybill", { tracking: shipment.trackingNumber }));
  }
  const open = item.resolvedAt === null;
  return (
    <li className="flex flex-col gap-2 rounded-panel border border-border p-3">
      <p id={headingId} className="font-medium text-foreground">
        {t(`order.cod.attention.code.${code}`)}
      </p>
      <p className="max-w-prose text-sm text-muted-foreground">
        {t(`order.cod.attention.help.${code}`)}
      </p>
      {details.map((line, index) => (
        <p key={index} className="break-all text-sm">
          {line}
        </p>
      ))}
      <p className="text-sm text-muted-foreground">
        {t("order.cod.attention.raised", { at: formatDateTime(item.createdAt, uiLocale) })}
      </p>
      {open ? (
        mayResolve ? (
          <div>
            <Button
              variant="secondary"
              disabled={busy}
              aria-busy={busy || undefined}
              aria-describedby={headingId}
              onClick={() => onResolve(item)}
            >
              {t("order.cod.attention.resolve")}
            </Button>
          </div>
        ) : null
      ) : (
        <p className="whitespace-pre-line break-words text-sm">
          {t("order.cod.attention.resolved", {
            at: formatDateTime(item.resolvedAt ?? item.createdAt, uiLocale),
            note: item.resolutionNote ?? "",
          })}
        </p>
      )}
    </li>
  );
}

export function CodPanel(props: CodPanelProps) {
  const { t, uiLocale, order, money } = props;
  const pinned = dispatchShipment(order);
  const items: DescriptionListItem[] = [
    {
      id: "collect",
      term: t("order.cod.collect"),
      description: moneyText(order.total, money),
    },
  ];
  if (pinned !== null) {
    items.push({
      id: "dispatchShipment",
      term: t("order.cod.dispatchShipment"),
      description: (
        <span className="break-all">{pinned.trackingNumber ?? t("shipment.field.noTracking")}</span>
      ),
    });
  }
  const payout = order.codPayout;
  if (payout !== null) {
    items.push(
      {
        id: "payoutReference",
        term: t("order.cod.payoutReference"),
        description: <span className="break-all">{payout.payoutReference}</span>,
      },
      {
        id: "payoutGross",
        term: t("order.cod.payoutGross"),
        description: moneyText(payout.gross, money),
      },
      {
        id: "payoutNet",
        term: t("order.cod.payoutNet"),
        description:
          payout.net === null ? (
            <span className="text-muted-foreground">{t("order.cod.payoutNetUnknown")}</span>
          ) : (
            moneyText(payout.net, money)
          ),
      },
      {
        id: "payoutAt",
        term: t("order.cod.payoutAt"),
        description: formatDateTime(payout.createdAt, uiLocale),
      },
    );
  }
  if (order.codClosureDisposition !== null) {
    items.push({
      id: "disposition",
      term: t("order.cod.disposition"),
      description: t(`order.cod.dispositionValue.${order.codClosureDisposition}`),
    });
    items.push({
      id: "evidence",
      term: t("order.cod.evidence"),
      description:
        order.codClosureEvidence === null ? (
          <span className="text-muted-foreground">{t("order.cod.noEvidence")}</span>
        ) : (
          <span className="whitespace-pre-line break-words">{order.codClosureEvidence}</span>
        ),
    });
  }
  const attention = sortedAttention(order.codAttention);
  const openCount = attention.filter((item) => item.resolvedAt === null).length;
  return (
    <section aria-labelledby="order-cod" className="flex flex-col gap-3">
      <h2 id="order-cod" className="text-lg font-semibold text-foreground">
        {t("order.cod.title")}
      </h2>
      <p className="max-w-prose text-muted-foreground" aria-live="polite">
        {t(`order.cod.stage.${stageKey(order, props.dispatchDeadlinePassed)}`)}
      </p>
      <DescriptionList items={items} />
      <section aria-labelledby="order-cod-attention" className="flex flex-col gap-2">
        <h3 id="order-cod-attention" className="text-base font-semibold text-foreground">
          {t("order.cod.attention.title")}
        </h3>
        {openCount === 0 ? null : (
          <Alert variant="warning">
            {t("order.cod.attention.openCount", { count: openCount })}
          </Alert>
        )}
        {attention.length === 0 ? (
          <p className="text-muted-foreground">{t("order.cod.attention.none")}</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {attention.map((item) => (
              <AttentionItem key={item.id} {...props} item={item} />
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
