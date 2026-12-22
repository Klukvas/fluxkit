import type { AdminSalesReport, AdminSalesReportOptions } from "@fluxkit/api-client";
import { Button, Card, DataTable, EmptyState, LiveRegion, type Translator } from "@fluxkit/ui";
import { useRef } from "react";
import { formatDateTime } from "../../lib/format";
import {
  FailureMessage,
  ResourceFallback,
  type ResourceFallbackState,
} from "../../views/status-views";
import { reportBucketCount } from "./report-filters";
import { reportNumbers } from "./report-format";

export type ReportState =
  Exclude<ResourceFallbackState, { status: "ready" }> | { status: "ready"; data: AdminSalesReport };

interface Props {
  t: Translator;
  locale: string;
  state: ReportState;
  options: AdminSalesReportOptions;
  exponent: number;
  onRetry: () => void;
  onReset: () => void;
}

function snapshotTime(report: AdminSalesReport, locale: string) {
  try {
    return formatDateTime(report.asOf, locale, { timeZone: report.timeZone });
  } catch (error) {
    // An older browser can lack a zone the server accepts. Keep the explicit ISO timestamp.
    if (!(error instanceof RangeError)) throw error;
    return report.asOf;
  }
}

function MetricPlaceholder({ height }: { height: "h-6" | "h-7" }) {
  // The shared skeleton and the card both use the muted surface.
  return (
    <div
      aria-hidden="true"
      className={`w-full animate-pulse rounded-media bg-border motion-reduce:animate-none ${height}`}
    />
  );
}

export function ReportResultsView(props: Props) {
  const { onRetry } = props;
  const status = useRef<HTMLDivElement>(null);

  function retry() {
    // The retry button disappears on reload. Keep focus on the status through the next response.
    status.current?.focus();
    onRetry();
  }

  return (
    <>
      <div
        ref={status}
        tabIndex={-1}
        className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <ReportStatus {...props} onRetry={retry} />
      </div>
      <ReportBody {...props} />
    </>
  );
}

function ReportStatus({ t, locale, state, onRetry }: Props) {
  if (
    state.status === "error" &&
    state.failure.kind === "problem" &&
    state.failure.status === 400 &&
    state.failure.problem.code === "validation_failed" &&
    state.failure.problem.errors?.some(({ path }) => path === "timeZone")
  ) {
    return <FailureMessage t={t} descriptor={{ key: "report.error.timeZone" }} onRetry={onRetry} />;
  }
  if (state.status !== "ready" && state.status !== "loading") {
    return <ResourceFallback t={t} state={state} onRetry={onRetry} />;
  }
  const report = state.status === "ready" ? state.data : undefined;
  return (
    <LiveRegion>
      {report ? (
        <time className="text-sm text-muted-foreground tabular-nums" dateTime={report.asOf}>
          {t("report.asOf", { time: snapshotTime(report, locale) })}
        </time>
      ) : (
        t("status.loading")
      )}
    </LiveRegion>
  );
}

function ReportBody({ t, locale, state, options, exponent, onReset }: Props) {
  if (state.status !== "ready" && state.status !== "loading") return null;
  const report = state.status === "ready" ? state.data : undefined;
  if (report?.totals.placedOrders === "0") {
    return (
      <EmptyState
        title={t("report.empty.title")}
        description={t("report.empty.description")}
        action={
          <Button variant="secondary" onClick={onReset}>
            {t("report.empty.reset")}
          </Button>
        }
      />
    );
  }

  const { interval = "day", currency } = options;
  const { count, money } = reportNumbers(locale, currency, exponent);
  const totals = report?.totals;
  const metrics = [
    { label: t("report.metric.placed"), value: totals && count(totals.placedOrders) },
    { label: t("report.metric.paid"), value: totals && count(totals.paidOrders) },
    { label: t("report.metric.gross"), value: totals && money(totals.grossPaidAmount) },
    {
      label: t("report.metric.average"),
      value:
        totals &&
        (totals.averageOrderAmount === null
          ? t("report.unavailable")
          : money(totals.averageOrderAmount)),
    },
    {
      label: t("report.metric.cancelled"),
      value: totals && count(totals.cancelledAfterPayment),
      amount: totals ? (
        money(totals.cancelledAfterPaymentAmount)
      ) : (
        <MetricPlaceholder height="h-6" />
      ),
    },
  ];
  // Bucket boundaries are already local calendar dates. Reading them in UTC keeps the label on that day.
  const period = new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    ...(interval === "day" ? { day: "numeric" } : {}),
  });
  const loading = report === undefined;
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5" aria-busy={loading}>
        {metrics.map(({ label, value, amount }) => (
          <Card key={label} className="min-w-0 wrap-anywhere">
            <dl className="space-y-2">
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className="text-xl font-semibold tabular-nums">
                {value ?? <MetricPlaceholder height="h-7" />}
              </dd>
              {amount === undefined ? null : <dd className="tabular-nums">{amount}</dd>}
            </dl>
          </Card>
        ))}
      </div>
      {/* Cap the existing keyboard scroll region, so the hint stays outside it. Both states
          use single-line trend cells and the same row height even on narrow screens. */}
      <div
        inert={loading}
        className="[&_[role=region]]:max-h-96 [&_[role=region]]:overflow-y-auto [&_table]:whitespace-nowrap [&_tbody_tr]:h-11"
      >
        <DataTable<AdminSalesReport["buckets"][number]>
          caption={t("report.trend")}
          columns={[
            {
              id: "period",
              header: t(interval === "day" ? "report.interval.day" : "report.interval.month"),
              cell: (row) => period.format(new Date(row.from)),
            },
            {
              id: "placed",
              header: t("report.metric.placed"),
              align: "end",
              cell: (row) => count(row.placedOrders),
            },
            {
              id: "paid",
              header: t("report.metric.paid"),
              align: "end",
              cell: (row) => count(row.paidOrders),
            },
            {
              id: "gross",
              header: t("report.metric.gross"),
              align: "end",
              cell: (row) => money(row.grossPaidAmount),
            },
          ]}
          rows={report?.buckets ?? []}
          rowKey={(row) => row.from}
          loading={loading}
          loadingRowCount={reportBucketCount(options)}
          emptyMessage={null}
        />
      </div>
      <div inert={loading}>
        <DataTable<AdminSalesReport["topVariants"][number]>
          caption={t("report.top")}
          columns={[
            {
              id: "sku",
              header: t("report.sku"),
              cell: (row) => <span className="wrap-anywhere">{row.sku}</span>,
            },
            { id: "product", header: t("report.product"), cell: (row) => row.productTitle },
            {
              id: "variant",
              header: t("report.variant"),
              cell: (row) => row.variantTitle ?? t("report.noVariant"),
            },
            {
              id: "units",
              header: t("report.units"),
              align: "end",
              cell: (row) => count(row.units),
            },
          ]}
          rows={report?.topVariants ?? []}
          rowKey={(row) => row.sku}
          loading={loading}
          emptyMessage={t("report.noPaid")}
        />
      </div>
    </>
  );
}
