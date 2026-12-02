import {
  Button,
  DataTable,
  Field,
  Input,
  type DataTableColumn,
  type Translator,
} from "@fluxkit/ui";
import { useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { useI18n } from "../../i18n/i18n-context";
import { exponentOf } from "../../lib/currency-exponent";
import { browserTimeZone } from "../../lib/date-range";
import { formatDateTime } from "../../lib/format";
import { useResource } from "../../lib/use-resource";
import { writeQuery } from "../../router/query";
import { standaloneLinkClass } from "../../views/links";
import { ResourceFallback, type ResourceFallbackState } from "../../views/status-views";
import { ConfigGate, useAdminConfig } from "../../areas/catalog-dictionaries/config-gate";
import { BackLink } from "../../areas/catalog-dictionaries/dictionary-frame";
import {
  couponApi,
  type CouponReport,
  type CouponReportRefunds,
  type CouponReportRow,
} from "./coupon-api";
import { CouponFrame } from "./coupon-display";
import { COUPON_PATHS, couponHref } from "./coupon-paths";
import { formatIntegerString, formatMoneyString } from "./coupon-report-format";
import { reportPeriod, type ReportPeriodFailure } from "./coupon-time";

/*
 * The coupon report (`GET /admin/coupons/report`): placements, uses and savings by coupon and currency for the orders
 * discounted in a period, as of one read snapshot. Every count and amount is the API's exact integer string, formatted from
 * its digits (`coupon-report-format.ts`). Refunds on the same orders are listed apart and labelled as not attributed to the
 * discount: the API never subtracts them from the savings, and neither does this screen.
 */

const COUNTS = ["placements", "uses", "held", "released", "paid"] as const;
const SAVINGS = ["grantedSavings", "paidSavings"] as const;

function CouponName({ t, row }: { t: Translator; row: { couponId: string; code: string | null } }) {
  if (row.code === null) {
    return (
      <span className="flex flex-col">
        <span>{t("features.coupons.report.gone")}</span>
        <span className="break-all text-sm text-muted-foreground">{row.couponId}</span>
      </span>
    );
  }
  return (
    <Link to={couponHref(row.couponId)} className={`${standaloneLinkClass} break-all font-mono`}>
      {row.code}
    </Link>
  );
}

export type CouponReportState =
  | { status: "loading" }
  | { status: "ready"; data: CouponReport }
  | Exclude<ResourceFallbackState, { status: "ready" | "loading" }>;

/** The report's tables (pure: tested with integer strings above the safe range). */
export function CouponReportView({
  t,
  uiLocale,
  exponentOf: exponent,
  state,
  onRetry,
}: {
  t: Translator;
  uiLocale: string;
  exponentOf: (currency: string) => number;
  state: CouponReportState;
  onRetry: () => void;
}) {
  if (state.status !== "ready") return <ResourceFallback t={t} state={state} onRetry={onRetry} />;
  const report = state.data;
  const money = (value: string, currency: string) =>
    formatMoneyString(value, currency, exponent(currency), uiLocale);
  const rowKey = (row: { couponId: string; currency: string }) => `${row.couponId}:${row.currency}`;
  const columns: DataTableColumn<CouponReportRow>[] = [
    {
      id: "coupon",
      header: t("features.coupons.report.coupon"),
      cell: (row) => (
        <span className="flex flex-col gap-1">
          <CouponName t={t} row={row} />
          {row.deleted && row.code !== null ? (
            <span className="text-sm text-muted-foreground">
              {t("features.coupons.state.deleted")}
            </span>
          ) : null}
        </span>
      ),
    },
    { id: "currency", header: t("features.coupons.report.currency"), cell: (row) => row.currency },
    ...COUNTS.map((field) => ({
      id: field,
      header: t(`features.coupons.report.${field}`),
      cell: (row: CouponReportRow) => (
        <span className="tabular-nums">{formatIntegerString(row[field], uiLocale)}</span>
      ),
    })),
    ...SAVINGS.map((field) => ({
      id: field,
      header: t(`features.coupons.report.${field}`),
      cell: (row: CouponReportRow) => (
        <span className="tabular-nums">{money(row[field], row.currency)}</span>
      ),
    })),
  ];
  const refundColumns: DataTableColumn<CouponReportRefunds>[] = [
    {
      id: "coupon",
      header: t("features.coupons.report.coupon"),
      cell: (row) => <CouponName t={t} row={row} />,
    },
    { id: "currency", header: t("features.coupons.report.currency"), cell: (row) => row.currency },
    {
      id: "refunded",
      header: t("features.coupons.report.refunded"),
      cell: (row) => <span className="tabular-nums">{money(row.refunded, row.currency)}</span>,
    },
    {
      id: "external",
      header: t("features.coupons.report.external"),
      cell: (row) => <span className="tabular-nums">{money(row.external, row.currency)}</span>,
    },
  ];
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-muted-foreground">
        {t("features.coupons.report.asOf", { date: formatDateTime(report.asOf, uiLocale) })}
      </p>
      {report.rows.length === 0 ? (
        <p className="text-muted-foreground">{t("features.coupons.report.empty")}</p>
      ) : (
        <DataTable
          caption={t("features.coupons.report.caption")}
          columns={columns}
          rows={report.rows}
          rowKey={rowKey}
          emptyMessage={null}
        />
      )}
      <section aria-labelledby="coupon-refunds-heading" className="flex flex-col gap-3">
        <h2 id="coupon-refunds-heading" className="text-lg font-semibold text-foreground">
          {t("features.coupons.report.refundsHeading")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("features.coupons.report.refundsNote")}</p>
        {report.refunds.length === 0 ? (
          <p className="text-muted-foreground">{t("features.coupons.report.noRefunds")}</p>
        ) : (
          <DataTable
            caption={t("features.coupons.report.refundsCaption")}
            captionHidden
            columns={refundColumns}
            rows={report.refunds}
            rowKey={rowKey}
            emptyMessage={null}
          />
        )}
      </section>
    </div>
  );
}

function ReportResults({ from, to }: { from: string; to: string }) {
  const { t, locale } = useI18n();
  const config = useAdminConfig();
  const report = useResource(
    (signal) => couponApi.getCouponReport({ from, to, signal }),
    [from, to],
  );
  return (
    <CouponReportView
      t={t}
      uiLocale={locale}
      exponentOf={(currency) => exponentOf(config, currency)}
      state={report}
      onRetry={report.reload}
    />
  );
}

function today(timeZone: string): string {
  // `en-CA` writes a date as YYYY-MM-DD, the value of a date input.
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
}

/** `/features/coupons/report`: the days in the URL (`?from=&to=`, both included), the current month by default. */
export function CouponReportPage() {
  const { t } = useI18n();
  const [timeZone] = useState(browserTimeZone);
  const [params, setParams] = useSearchParams();
  const defaultTo = today(timeZone);
  const fromDay = params.get("from") ?? `${defaultTo.slice(0, 8)}01`;
  const toDay = params.get("to") ?? defaultTo;
  const [draft, setDraft] = useState({ from: fromDay, to: toDay });
  const [error, setError] = useState<{ field: "from" | "to"; reason: ReportPeriodFailure } | null>(
    null,
  );
  const period = reportPeriod(fromDay, toDay, timeZone);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const checked = reportPeriod(draft.from, draft.to, timeZone);
    if (!checked.ok) {
      setError({ field: checked.field, reason: checked.reason });
      return;
    }
    setError(null);
    setParams(writeQuery({ from: draft.from, to: draft.to }));
  }

  const fieldError = (field: "from" | "to") =>
    error?.field === field ? t(`features.coupons.report.period.${error.reason}`) : undefined;
  return (
    <CouponFrame
      title={t("features.coupons.page.report.title")}
      description={t("features.coupons.report.intro")}
    >
      <BackLink to={COUPON_PATHS.list} label={t("features.coupons.backToList")} />
      <form method="post" noValidate onSubmit={submit} className="flex flex-wrap items-end gap-4">
        {(["from", "to"] as const).map((field) => (
          <Field
            key={field}
            id={`coupon-report-${field}`}
            label={t(`features.coupons.report.${field}Day`)}
            error={fieldError(field)}
          >
            {(control) => (
              <Input
                {...control}
                type="date"
                value={draft[field]}
                onChange={(event) => setDraft({ ...draft, [field]: event.target.value })}
              />
            )}
          </Field>
        ))}
        <Button type="submit">{t("features.coupons.report.show")}</Button>
      </form>
      <p className="text-sm text-muted-foreground">
        {t("features.coupons.report.zone", { zone: timeZone })}
      </p>
      <ConfigGate>
        {period.ok ? (
          <ReportResults from={period.from} to={period.to} />
        ) : (
          <p className="text-danger">{t(`features.coupons.report.period.${period.reason}`)}</p>
        )}
      </ConfigGate>
    </CouponFrame>
  );
}
