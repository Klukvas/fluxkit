import {
  DataTable,
  EmptyState,
  Field,
  FilterBar,
  Select,
  type DataTableColumn,
  type Translator,
} from "@fluxkit/ui";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { formatDateTime } from "../../lib/format";
import { ResourceFallback, type ResourceFallbackState } from "../../views/status-views";
import { standaloneLinkClass } from "../../views/links";
import { ListPager } from "../../areas/catalog-dictionaries/list-screen";
import { COUPON_TYPES, type AdminCoupon, type CouponPage, type CouponType } from "./coupon-api";
import {
  CouponStateBadge,
  couponPeriodText,
  couponStateOf,
  couponValueText,
} from "./coupon-display";
import {
  COUPON_ACTIVE_FILTERS,
  couponHref,
  offsetOfPage,
  type CouponActiveFilter,
  type CouponListQuery,
} from "./coupon-paths";
import { COUPON_LIST_LIMIT } from "./coupon-rules";

/** The filters: applied at once on change (selects only, nothing half-typed to protect). */
export function CouponFilters({
  t,
  query,
  onChange,
}: {
  t: Translator;
  query: CouponListQuery;
  onChange: (query: CouponListQuery) => void;
}) {
  const choose = <T extends string>(allowed: readonly T[], value: string): T | undefined =>
    (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
  /** The query without one filter (the other filters and the deleted choice stay). */
  const without = (key: "active" | "type"): CouponListQuery => ({
    ...(key === "active" || query.active === undefined ? {} : { active: query.active }),
    ...(key === "type" || query.type === undefined ? {} : { type: query.type }),
    deleted: query.deleted,
    page: query.page,
  });
  return (
    <FilterBar
      label={t("features.coupons.list.filtersLabel")}
      onSubmit={(event) => event.preventDefault()}
    >
      <Field id="coupon-filter-state" label={t("features.coupons.list.state")}>
        {(control) => (
          <Select
            {...control}
            name="active"
            value={query.deleted ? "deleted" : (query.active ?? "")}
            onChange={(event) => {
              const value = event.target.value;
              const active = choose<CouponActiveFilter>(COUPON_ACTIVE_FILTERS, value);
              onChange({
                ...without("active"),
                ...(active === undefined ? {} : { active }),
                deleted: value === "deleted",
                page: 1,
              });
            }}
          >
            <option value="">{t("features.coupons.list.anyState")}</option>
            <option value="active">{t("features.coupons.state.active")}</option>
            <option value="inactive">{t("features.coupons.state.inactive")}</option>
            <option value="deleted">{t("features.coupons.state.deleted")}</option>
          </Select>
        )}
      </Field>
      <Field id="coupon-filter-type" label={t("features.coupons.list.type")}>
        {(control) => (
          <Select
            {...control}
            name="type"
            value={query.type ?? ""}
            onChange={(event) => {
              const type = choose<CouponType>(COUPON_TYPES, event.target.value);
              onChange({ ...without("type"), ...(type === undefined ? {} : { type }), page: 1 });
            }}
          >
            <option value="">{t("features.coupons.list.anyType")}</option>
            {COUPON_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`features.coupons.type.${type}`)}
              </option>
            ))}
          </Select>
        )}
      </Field>
    </FilterBar>
  );
}

export type CouponListState =
  | { status: "loading" }
  | { status: "ready"; data: CouponPage }
  | Exclude<ResourceFallbackState, { status: "ready" | "loading" }>;

function filtered(query: CouponListQuery): boolean {
  return query.active !== undefined || query.type !== undefined || query.deleted;
}

/** The list: loading rows, the failure with a retry, "not allowed", an empty state, or the table and its pager. */
export function CouponListView({
  t,
  uiLocale,
  exponentOf,
  query,
  state,
  onRetry,
  createLink,
  hrefForOffset,
}: {
  t: Translator;
  uiLocale: string;
  exponentOf: (currency: string) => number;
  query: CouponListQuery;
  state: CouponListState;
  onRetry: () => void;
  /** The "New coupon" link for a manager, else `null`. */
  createLink: ReactNode;
  hrefForOffset: (offset: number) => string;
}) {
  const columns: DataTableColumn<AdminCoupon>[] = [
    {
      id: "code",
      header: t("features.coupons.list.columnCode"),
      cell: (row) => (
        <Link to={couponHref(row.id)} className={`${standaloneLinkClass} break-all font-mono`}>
          {row.code}
        </Link>
      ),
    },
    {
      id: "value",
      header: t("features.coupons.list.columnValue"),
      cell: (row) => (
        <span className="flex flex-col">
          <span>{t(`features.coupons.type.${row.type}`)}</span>
          <span className="text-sm text-muted-foreground">
            {couponValueText(row, t, uiLocale, exponentOf)}
          </span>
        </span>
      ),
    },
    {
      id: "scope",
      header: t("features.coupons.list.columnScope"),
      cell: (row) => t(`features.coupons.scope.${row.scope}`),
    },
    {
      id: "state",
      header: t("features.coupons.list.columnState"),
      cell: (row) => <CouponStateBadge t={t} state={couponStateOf(row)} />,
    },
    {
      id: "period",
      header: t("features.coupons.list.columnPeriod"),
      cell: (row) => couponPeriodText(row, t, uiLocale),
    },
    {
      id: "updated",
      header: t("features.coupons.list.columnUpdated"),
      cell: (row) => formatDateTime(row.updatedAt, uiLocale),
    },
  ];
  const caption = t("features.coupons.list.caption");
  if (state.status === "loading") {
    return (
      <DataTable
        caption={caption}
        captionHidden
        columns={columns}
        rows={[]}
        rowKey={(row) => row.id}
        emptyMessage={null}
        loading
        loadingLabel={t("status.loading")}
      />
    );
  }
  if (state.status !== "ready") return <ResourceFallback t={t} state={state} onRetry={onRetry} />;
  if (state.data.items.length === 0) {
    if (query.page > 1) {
      return (
        <div className="flex flex-col gap-3">
          <p className="text-muted-foreground">{t("dict.list.pastEnd")}</p>
          <Link to={hrefForOffset(0)} className={standaloneLinkClass}>
            {t("dict.list.firstPage")}
          </Link>
        </div>
      );
    }
    const isFiltered = filtered(query);
    return (
      <EmptyState
        title={t(
          isFiltered
            ? "features.coupons.list.emptyFilteredTitle"
            : "features.coupons.list.emptyTitle",
        )}
        description={t(
          isFiltered
            ? "features.coupons.list.emptyFilteredBody"
            : "features.coupons.list.emptyBody",
        )}
        action={!isFiltered && createLink !== null ? createLink : undefined}
      />
    );
  }
  return (
    <>
      <DataTable
        caption={caption}
        captionHidden
        columns={columns}
        rows={state.data.items}
        rowKey={(row) => row.id}
        emptyMessage={null}
      />
      <ListPager
        t={t}
        total={state.data.total}
        limit={COUPON_LIST_LIMIT}
        offset={offsetOfPage(query.page)}
        count={state.data.items.length}
        hrefForOffset={hrefForOffset}
      />
    </>
  );
}
