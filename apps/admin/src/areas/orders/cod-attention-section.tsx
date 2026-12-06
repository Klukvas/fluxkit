import type { AdminCodAttentionList } from "@fluxkit/api-client";
import { DataTable, type DataTableColumn, type Translator } from "@fluxkit/ui";
import { Link } from "react-router";
import { useI18n } from "../../i18n/i18n-context";
import { adminClient } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { useResource } from "../../lib/use-resource";
import { PATHS, buildPath } from "../../router/paths";
import { standaloneLinkClass } from "../../views/links";
import { ResourceFallback } from "../../views/status-views";
import { COD_ATTENTION_PAGE_SIZE, codAttentionKey, hasCodAttention } from "./cod-view";
import { moneyText, type MoneyContext } from "./order-view";
import { useOrderConfig } from "./order-parts";

/**
 * The cash-on-delivery work of the whole shop on the order list (`GET /admin/cod-attention`, ADR 0063 §10): the open
 * attention items, the orders past their dispatch deadline whose waybill is live, and the carrier operations open for 15
 * minutes or more. A section of the order list rather than a screen of its own: it is empty (and hidden) in a shop without
 * COD work, and it adds no route or title to the entry chunk. Read only: each row links to the order, where the actions
 * are (resolve, confirm absent, refresh, cancel the waybill).
 */

type OpenItem = AdminCodAttentionList["items"][number];
type PastDeadline = AdminCodAttentionList["pastDispatchDeadline"][number];
type OverdueClaim = AdminCodAttentionList["overdueClaims"][number];

function OrderLink({ t, id, number }: { t: Translator; id: string; number: string }) {
  return (
    <Link to={buildPath(PATHS.orderDetail, { id })} className={`${standaloneLinkClass} break-all`}>
      {t("order.codList.openOrder", { number })}
    </Link>
  );
}

export function CodAttentionView({
  t,
  uiLocale,
  money,
  list,
}: {
  t: Translator;
  uiLocale: string;
  money: MoneyContext;
  list: AdminCodAttentionList;
}) {
  if (!hasCodAttention(list)) return null;
  const date = (value: string) => formatDateTime(value, uiLocale);
  const itemColumns: DataTableColumn<OpenItem>[] = [
    {
      id: "order",
      header: t("order.codList.order"),
      cell: (row) => <OrderLink t={t} id={row.orderId} number={row.orderNumber} />,
    },
    {
      id: "attention",
      header: t("order.codList.attention"),
      cell: (row) => {
        const code = codAttentionKey(row.code);
        return (
          <span className="flex flex-col gap-1">
            <span className="font-medium">{t(`order.cod.attention.code.${code}`)}</span>
            <span className="text-sm text-muted-foreground">
              {t(`order.cod.attention.help.${code}`)}
            </span>
          </span>
        );
      },
    },
    {
      id: "detail",
      header: t("order.codList.detail"),
      cell: (row) => (
        <span className="flex flex-col gap-1 break-all">
          {row.payoutReference === null ? null : <span>{row.payoutReference}</span>}
          {row.amount === null ? null : <span>{moneyText(row.amount, money)}</span>}
        </span>
      ),
    },
    { id: "created", header: t("order.codList.raised"), cell: (row) => date(row.createdAt) },
  ];
  const deadlineColumns: DataTableColumn<PastDeadline>[] = [
    {
      id: "order",
      header: t("order.codList.order"),
      cell: (row) => <OrderLink t={t} id={row.orderId} number={row.orderNumber} />,
    },
    { id: "deadline", header: t("order.codList.deadline"), cell: (row) => date(row.expiresAt) },
  ];
  const claimColumns: DataTableColumn<OverdueClaim>[] = [
    {
      id: "order",
      header: t("order.codList.order"),
      cell: (row) => <OrderLink t={t} id={row.orderId} number={row.orderNumber} />,
    },
    {
      id: "operation",
      header: t("order.codList.operation"),
      cell: (row) => t(`order.codList.operationValue.${row.operation}`),
    },
    { id: "claimed", header: t("order.codList.claimed"), cell: (row) => date(row.claimedAt) },
  ];
  return (
    <section
      aria-labelledby="cod-attention"
      className="flex flex-col gap-4 rounded-panel border border-border p-4"
    >
      <h2 id="cod-attention" className="text-lg font-semibold text-foreground">
        {t("order.codList.title")}
      </h2>
      <p className="max-w-prose text-muted-foreground">{t("order.codList.intro")}</p>
      {list.manualWaybillsNeeded.length === 0 ? null : (
        <>
          <h3 className="text-base font-semibold text-foreground">
            {t("order.codList.manualWaybillsTitle")}
          </h3>
          <DataTable
            caption={t("order.codList.manualWaybillsTitle")}
            captionHidden
            columns={deadlineColumns}
            rows={list.manualWaybillsNeeded}
            rowKey={(row) => row.orderId}
            rowHeaderColumnId="order"
            emptyMessage={t("order.cod.attention.none")}
          />
        </>
      )}
      {list.blockedProfiles && list.blockedProfiles.length > 0 ? (
        <>
          <h3 className="text-base font-semibold text-foreground">
            {t("order.codList.blockedProfilesTitle")}
          </h3>
          <ul className="flex flex-col gap-2">
            {list.blockedProfiles.map((row) => (
              <li key={row.orderId}>
                <OrderLink t={t} id={row.orderId} number={row.orderNumber} />
                <p className="text-sm text-muted-foreground">
                  {t("order.codList.profileUnavailable")}
                </p>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {list.items.length === 0 ? null : (
        <>
          <h3 className="text-base font-semibold text-foreground">
            {t("order.codList.itemsTitle", { count: list.total })}
          </h3>
          <DataTable
            caption={t("order.codList.itemsCaption")}
            captionHidden
            columns={itemColumns}
            rows={list.items}
            rowKey={(row) => row.id}
            rowHeaderColumnId="order"
            emptyMessage={t("order.cod.attention.none")}
          />
          {list.total > list.items.length ? (
            <p className="text-muted-foreground">
              {t("order.codList.more", { shown: list.items.length, total: list.total })}
            </p>
          ) : null}
        </>
      )}
      {list.pastDispatchDeadline.length === 0 ? null : (
        <>
          <h3 className="text-base font-semibold text-foreground">
            {t("order.codList.deadlineTitle")}
          </h3>
          <p className="max-w-prose text-sm text-muted-foreground">
            {t("order.codList.deadlineHelp")}
          </p>
          <DataTable
            caption={t("order.codList.deadlineTitle")}
            captionHidden
            columns={deadlineColumns}
            rows={list.pastDispatchDeadline}
            rowKey={(row) => row.orderId}
            rowHeaderColumnId="order"
            emptyMessage={t("order.cod.attention.none")}
          />
        </>
      )}
      {list.overdueClaims.length === 0 ? null : (
        <>
          <h3 className="text-base font-semibold text-foreground">
            {t("order.codList.claimsTitle")}
          </h3>
          <p className="max-w-prose text-sm text-muted-foreground">
            {t("order.codList.claimsHelp")}
          </p>
          <DataTable
            caption={t("order.codList.claimsTitle")}
            captionHidden
            columns={claimColumns}
            rows={list.overdueClaims}
            rowKey={(row) => row.shipmentId}
            rowHeaderColumnId="order"
            emptyMessage={t("order.cod.attention.none")}
          />
        </>
      )}
    </section>
  );
}

/** The data part: one read per visit of the order list; nothing while it loads, the failure with a retry. */
export function CodAttentionSection() {
  const { t, locale } = useI18n();
  const config = useOrderConfig();
  const resource = useResource(
    (signal) => adminClient.listCodAttention({ limit: COD_ATTENTION_PAGE_SIZE, signal }),
    [],
  );
  if (resource.status === "loading" || config.status === "loading") return null;
  if (resource.status !== "ready") {
    return <ResourceFallback t={t} state={resource} onRetry={resource.reload} />;
  }
  if (config.status !== "ready") {
    return <ResourceFallback t={t} state={config} onRetry={config.reload} />;
  }
  return (
    <CodAttentionView
      t={t}
      uiLocale={locale}
      money={{ locale, config: config.data }}
      list={resource.data}
    />
  );
}
