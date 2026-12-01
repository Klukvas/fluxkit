import type { OrderStatus } from "@fluxkit/api-client";
import {
  Button,
  DataTable,
  StatusBadge,
  type DataTableColumn,
  type StatusTone,
  type Translator,
} from "@fluxkit/ui";
import { useState } from "react";
import { Link } from "react-router";
import { formatDateTime, formatMoney } from "../../lib/format";
import { useResource } from "../../lib/use-resource";
import { PATHS, buildPath } from "../../router/paths";
import { standaloneLinkClass } from "../../views/links";
import { ResourceFallback, type ResourceFallbackState } from "../../views/status-views";
import { orderStatusLabelKey } from "../../areas/orders/order-view";
import {
  COUPON_USE_STATES,
  couponApi,
  type CouponUse,
  type CouponUsePage,
  type CouponUseState,
} from "./coupon-api";
import { COUPON_USES_LIMIT } from "./coupon-rules";

/*
 * The orders that used one coupon (`GET /admin/coupons/{id}/uses`, newest first): number (a link to the order), date, the
 * use's state (held while unpaid, released by an unpaid cancellation or expiry, paid) and the savings. No contact data.
 */

export const USE_TONES: Readonly<Record<CouponUseState, StatusTone>> = {
  held: "warning",
  released: "neutral",
  paid: "success",
};

const ORDER_STATUSES: readonly string[] = [
  "awaiting_payment",
  "paid",
  "fulfilled",
  "cancelled",
  "expired",
];

function orderStatusText(t: Translator, status: string): string {
  // A status this admin does not know yet is shown as the API's code rather than guessed.
  return ORDER_STATUSES.includes(status) ? t(orderStatusLabelKey(status as OrderStatus)) : status;
}

export type CouponUsesState =
  | { status: "loading" }
  | { status: "ready"; data: CouponUsePage }
  | Exclude<ResourceFallbackState, { status: "ready" | "loading" }>;

export function CouponUsesView({
  t,
  uiLocale,
  exponentOf,
  state,
  page,
  onPage,
  onRetry,
}: {
  t: Translator;
  uiLocale: string;
  exponentOf: (currency: string) => number;
  state: CouponUsesState;
  page: number;
  onPage: (page: number) => void;
  onRetry: () => void;
}) {
  const money = (amount: number, currency: string) =>
    formatMoney({ amount, currency }, exponentOf(currency), uiLocale);
  const columns: DataTableColumn<CouponUse>[] = [
    {
      id: "order",
      header: t("features.coupons.uses.order"),
      cell: (row) => (
        <Link
          to={buildPath(PATHS.orderDetail, { id: row.orderId })}
          className={standaloneLinkClass}
        >
          {row.orderNumber}
        </Link>
      ),
    },
    {
      id: "placed",
      header: t("features.coupons.uses.placedAt"),
      cell: (row) => formatDateTime(row.placedAt, uiLocale),
    },
    {
      id: "state",
      header: t("features.coupons.uses.state"),
      cell: (row) =>
        COUPON_USE_STATES.includes(row.state) ? (
          <StatusBadge
            tone={USE_TONES[row.state]}
            label={t(`features.coupons.useState.${row.state}`)}
          />
        ) : (
          row.state
        ),
    },
    {
      id: "orderStatus",
      header: t("features.coupons.uses.orderStatus"),
      cell: (row) => orderStatusText(t, row.orderStatus),
    },
    {
      id: "savings",
      header: t("features.coupons.uses.savings"),
      cell: (row) => (
        <span className="flex flex-col">
          <span>{money(row.savings, row.currency)}</span>
          {row.shippingSavings > 0 ? (
            <span className="text-sm text-muted-foreground">
              {t("features.coupons.uses.shippingPart", {
                amount: money(row.shippingSavings, row.currency),
              })}
            </span>
          ) : null}
        </span>
      ),
    },
  ];
  const caption = t("features.coupons.uses.caption");
  if (state.status === "loading") {
    return (
      <DataTable
        caption={caption}
        captionHidden
        columns={columns}
        rows={[]}
        rowKey={(row) => row.orderId}
        emptyMessage={null}
        loading
        loadingLabel={t("status.loading")}
      />
    );
  }
  if (state.status !== "ready") return <ResourceFallback t={t} state={state} onRetry={onRetry} />;
  if (state.data.items.length === 0 && page === 1) {
    return <p className="text-muted-foreground">{t("features.coupons.uses.none")}</p>;
  }
  const last = page * COUPON_USES_LIMIT >= state.data.total;
  return (
    <div className="flex flex-col gap-3">
      <DataTable
        caption={caption}
        captionHidden
        columns={columns}
        rows={state.data.items}
        rowKey={(row) => row.orderId}
        emptyMessage={t("dict.list.pastEnd")}
      />
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-muted-foreground">
          {t("features.coupons.uses.total", { total: state.data.total })}
        </p>
        {page > 1 ? (
          <Button variant="secondary" onClick={() => onPage(page - 1)}>
            {t("features.coupons.targets.previous")}
          </Button>
        ) : null}
        {last ? null : (
          <Button variant="secondary" onClick={() => onPage(page + 1)}>
            {t("features.coupons.targets.next")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** The uses section of the coupon screen, 20 a page (the page is local: the URL holds the coupon). */
export function CouponUses({
  t,
  uiLocale,
  couponId,
  exponentOf,
}: {
  t: Translator;
  uiLocale: string;
  couponId: string;
  exponentOf: (currency: string) => number;
}) {
  const [page, setPage] = useState(1);
  const uses = useResource(
    (signal) => couponApi.listCouponUses(couponId, { page, limit: COUPON_USES_LIMIT, signal }),
    [couponId, page],
  );
  return (
    <section aria-labelledby="coupon-uses-heading" className="flex flex-col gap-3">
      <h2 id="coupon-uses-heading" className="text-lg font-semibold text-foreground">
        {t("features.coupons.uses.heading")}
      </h2>
      <p className="text-sm text-muted-foreground">{t("features.coupons.uses.intro")}</p>
      <CouponUsesView
        t={t}
        uiLocale={uiLocale}
        exponentOf={exponentOf}
        state={uses}
        page={page}
        onPage={setPage}
        onRetry={uses.reload}
      />
    </section>
  );
}
