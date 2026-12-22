import type { AdminConfig, AdminSalesReportOptions } from "@fluxkit/api-client";
import { useEffect, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { useI18n } from "../../i18n/i18n-context";
import { adminClient } from "../../lib/api";
import { exponentOf } from "../../lib/currency-exponent";
import { browserTimeZone } from "../../lib/date-range";
import { useFocusAfterCommit } from "../../lib/use-focus-after-commit";
import { useResource } from "../../lib/use-resource";
import { PageHeader, ResourceFallback } from "../../views/status-views";
import { ReportFilterBar } from "./report-filter-bar";
import {
  defaultReportFilters,
  readReportFilters,
  reportRequest,
  writeReportFilters,
  type ReportFilters,
} from "./report-filters";
import { ReportResultsView } from "./report-results-view";

export function ReportsPage() {
  const { t } = useI18n();
  const config = useResource((signal) => adminClient.getConfig({ signal }), []);
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <PageHeader title={t("page.reports.title")} description={t("report.description")} />
      {config.status === "ready" ? (
        <SalesReport config={config.data} />
      ) : (
        <ResourceFallback t={t} state={config} onRetry={config.reload} />
      )}
    </div>
  );
}

function SalesReport({ config }: { config: AdminConfig }) {
  const { t, locale } = useI18n();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const focus = useFocusAfterCommit();
  const [zone] = useState(browserTimeZone);
  const applied = readReportFilters(params, config, zone, new Date());
  const query = writeReportFilters(applied);
  const request = reportRequest(applied);

  // Pin the initial dates and zone in this history entry, so Back never recomputes a rolling period.
  useEffect(() => {
    if (request.ok && location.search !== query) setParams(query, { replace: true });
  }, [request.ok, location.search, query, setParams]);

  function apply(filters: ReportFilters) {
    const next = writeReportFilters(filters);
    // Reapplying the same filters takes another snapshot without adding a duplicate Back step.
    setParams(next, { replace: next === location.search });
  }

  function reset() {
    const defaults = defaultReportFilters(config, zone, new Date());
    apply(defaults);
    // The empty-state reset action disappears when the next snapshot loads.
    focus("report-reset");
  }

  return (
    <>
      <ReportFilterBar
        t={t}
        locale={locale}
        entryKey={location.key}
        applied={applied}
        currencies={config.supportedCurrencies}
        onApply={apply}
        onReset={reset}
      />
      {request.ok && location.search === query ? (
        <ReportResults
          key={location.key}
          options={request.options}
          exponent={exponentOf(config, applied.currency)}
          onReset={reset}
        />
      ) : null}
    </>
  );
}

// Only a validated, applied range mounts a read. A changed query unmounts and aborts the old read.
function ReportResults({
  options,
  exponent,
  onReset,
}: {
  options: AdminSalesReportOptions;
  exponent: number;
  onReset: () => void;
}) {
  const { t, locale } = useI18n();
  const resource = useResource((signal) => adminClient.getSalesReport({ ...options, signal }), []);
  return (
    <ReportResultsView
      t={t}
      locale={locale}
      state={resource}
      options={options}
      exponent={exponent}
      onRetry={resource.reload}
      onReset={onReset}
    />
  );
}
