import type { AdminSalesReport, AdminSalesReportOptions } from "@fluxkit/api-client";
import { createTranslator, type Translator } from "@fluxkit/ui";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { formatDateTime } from "../../lib/format";
import { messagesForArea } from "../../test-helpers";
import { MESSAGE_FILES } from "./index";
import { ReportFilterBar } from "./report-filter-bar";
import type { ReportFilters } from "./report-filters";
import { ReportResultsView, type ReportState } from "./report-results-view";

const noop = () => undefined;
const applied: ReportFilters = {
  from: "2026-03-31",
  to: "2026-04-01",
  timeZone: "Europe/Kyiv",
  currency: "USD",
  interval: "month",
};
const report: AdminSalesReport = {
  ...applied,
  to: "2026-04-02",
  asOf: "2026-04-01T22:15:00Z",
  totals: {
    placedOrders: "4",
    paidOrders: "2",
    grossPaidAmount: "15001",
    averageOrderAmount: "7501",
    cancelledAfterPayment: "1",
    cancelledAfterPaymentAmount: "4001",
  },
  buckets: [
    {
      from: "2026-03-31",
      to: "2026-04-01",
      placedOrders: "4",
      paidOrders: "2",
      grossPaidAmount: "15001",
    },
    {
      from: "2026-04-01",
      to: "2026-04-02",
      placedOrders: "0",
      paidOrders: "0",
      grossPaidAmount: "0",
    },
  ],
  topVariants: [
    { sku: "A-1", productTitle: "<Sample>", variantTitle: "Edition", units: "3" },
    { sku: "B-2", productTitle: "Sample", variantTitle: null, units: "1" },
  ],
};
const unpaid = {
  ...report,
  interval: "day" as const,
  totals: {
    placedOrders: "4",
    paidOrders: "0",
    grossPaidAmount: "0",
    averageOrderAmount: null,
    cancelledAfterPayment: "0",
    cancelledAfterPaymentAmount: "0",
  },
  buckets: report.buckets.map((bucket) => ({ ...bucket, paidOrders: "0", grossPaidAmount: "0" })),
  topVariants: [],
};

it("keeps a single filter bar mounted and keys only results by history entry", () => {
  const page = readFileSync(new URL("./reports-page.tsx", import.meta.url), "utf8");
  expect(page.match(/<ReportFilterBar\b/g)).toHaveLength(1);
  // Static rendering alone cannot catch React leaving a stale form behind on a sibling key collision.
  expect(page.match(/key=\{location\.key\}/g)).toHaveLength(1);
  expect(page).toMatch(/<ReportResults\s+key=\{location\.key\}/);
});

describe.each(["en", "uk"] as const)("sales report in %s", (locale) => {
  let t: Translator;
  beforeAll(async () => {
    t = createTranslator(await messagesForArea(locale, MESSAGE_FILES), locale);
  });
  function render(
    state: ReportState,
    options: AdminSalesReportOptions = state.status === "ready" ? state.data : report,
  ) {
    return renderToStaticMarkup(
      <ReportResultsView
        t={t}
        locale={locale}
        state={state}
        options={options}
        exponent={2}
        onRetry={noop}
        onReset={noop}
      />,
    );
  }
  function filters(values = applied) {
    return renderToStaticMarkup(
      <ReportFilterBar
        t={t}
        locale={locale}
        entryKey="initial"
        applied={values}
        currencies={[
          { code: "UAH", exponent: 2 },
          { code: "USD", exponent: 2 },
        ]}
        onApply={noop}
        onReset={noop}
      />,
    );
  }

  it("offers presets, inclusive dates and configured currencies with a read-only zone", () => {
    const html = filters();
    expect(html.match(/<form\b/g)).toHaveLength(1);
    for (const key of [
      "report.preset.today",
      "report.preset.week",
      "report.preset.month",
      "report.preset.custom",
      "report.filter.apply",
      "report.filter.to",
      "report.filter.reset",
    ])
      expect(html).toContain(t(key));
    expect(html).toContain('value="2026-04-01"');
    expect(html).toContain('value="USD" selected=""');
    expect(html).toContain('value="UAH"');
    expect(html).toContain('value="month" selected=""');
    expect(html).toContain(applied.timeZone);
    expect(html).not.toContain('name="timeZone"');
    expect(html).not.toContain('aria-invalid="true"');
  });

  it.each([
    ["", "2026-01-01", "from", "report.error.date"],
    ["2026-02-01", "2026-01-01", "to", "report.error.order"],
    ["2024-01-01", "2025-01-01", "to", "report.error.length"],
  ])("connects the localized error for %s through %s to its field", (from, to, field, key) => {
    const html = filters({ ...applied, from, to });
    expect(html).toContain(t(key));
    expect(html).toContain('aria-invalid="true"');
    expect(html).toMatch(new RegExp(`aria-describedby="[^"]*report-${field}-error"`));
  });

  it("announces loading and shows skeletons for cards and both tables", () => {
    const html = render({ status: "loading" });
    expect(html).toContain('role="status"');
    expect(html).toContain(t("status.loading"));
    expect(html).toContain("animate-pulse");
    expect(html.match(/<table aria-busy="true"/g)).toHaveLength(2);
    const cards = html.split("<table")[0] ?? "";
    expect(cards.match(/<dd\b/g)).toHaveLength(6);
    const surfaces = cards.match(/class="[^"]*rounded-card[^"]*"/g) ?? [];
    expect(surfaces).toHaveLength(5);
    for (const surface of surfaces) expect(surface).toContain("bg-muted");
    const placeholders = cards.match(/class="[^"]*animate-pulse[^"]*"/g) ?? [];
    expect(placeholders).toHaveLength(6);
    for (const placeholder of placeholders) {
      expect(placeholder).toContain("bg-border");
      expect(placeholder).not.toContain("bg-muted");
      expect(placeholder).toContain("motion-reduce:animate-none");
    }
  });

  it.each([
    ["day", "2026-03-29", "2026-03-30", 1],
    ["day", "2026-03-26", "2026-04-02", 7],
    ["day", "2026-03-03", "2026-04-02", 30],
    ["day", "2024-01-01", "2025-01-01", 366],
    ["month", "2024-01-31", "2024-03-01", 2],
    ["month", "2025-12-31", "2026-01-02", 2],
    ["month", "2026-04-01", "2026-04-02", 1],
    ["month", "2026-01-01", "2027-01-01", 12],
    ["month", "2025-12-31", "2027-01-01", 13],
  ] as const)("reserves %s trend rows for [%s, %s)", (interval, from, to, rows) => {
    const html = render({ status: "loading" }, { ...report, interval, from, to });
    const trend = html.split("</table>")[0] ?? "";
    expect(trend.match(/scope="row"/g)).toHaveLength(rows);
  });

  it("keeps the same bounded trend before the SKU region and enables both only when ready", () => {
    const loading = render({ status: "loading" });
    const ready = render({ status: "ready", data: report });
    for (const html of [loading, ready]) {
      const [trend, ranking] = html.split("</table>");
      expect(trend).toContain("[&amp;_[role=region]]:max-h-96");
      expect(trend).toContain("[&amp;_[role=region]]:overflow-y-auto");
      expect(trend).toContain("[&amp;_table]:whitespace-nowrap");
      expect(trend).toContain("[&amp;_tbody_tr]:h-11");
      expect(trend).toContain(t("report.trend"));
      expect(trend?.match(/scope="row"/g)).toHaveLength(report.buckets.length);
      expect(ranking).toContain(t("report.top"));
      for (const table of [trend, ranking]) {
        expect(table).toContain('role="region" tabindex="0"');
        expect(table?.includes('inert=""')).toBe(html === loading);
      }
    }
  });

  it("keeps a programmatic focus target for retry and announces the resulting snapshot", () => {
    const failed = render({ status: "error", failure: { kind: "network" } });
    const loading = render({ status: "loading" });
    const ready = render({ status: "ready", data: report });
    for (const html of [failed, loading, ready]) {
      const target = html.split(">")[0];
      expect(target).toContain('tabindex="-1"');
      expect(target).toContain("focus-visible:outline-ring");
    }
    expect(ready).toMatch(/role="status"[^>]*><time/);
  });

  it("keeps the explicit snapshot instant when the browser lacks a server zone", () => {
    const html = render({ status: "ready", data: { ...report, timeZone: "Unknown/Zone" } });
    expect(html).toContain(t("report.asOf", { time: report.asOf }));
  });

  it("shows a snapshot, explanation and reset when no orders were placed", () => {
    const html = render({
      status: "ready",
      data: { ...unpaid, totals: { ...unpaid.totals, placedOrders: "0" } },
    });
    expect(html).toContain(report.asOf);
    expect(html).toContain(t("report.empty.description"));
    expect(html).toContain(t("report.empty.reset"));
    expect(html).not.toContain("<table");
  });

  it("keeps the daily trend with zero paid value and no average or SKUs", () => {
    const html = render({ status: "ready", data: unpaid });
    expect(html).toContain(t("report.interval.day"));
    expect(html).toContain(t("report.unavailable"));
    expect(html).toContain(t("report.noPaid"));
    expect(html).toContain(locale === "en" ? "$0.00" : "0,00");
    expect(html).not.toContain(t("report.empty.title"));
  });

  it("shows the snapshot in the report zone, monthly buckets, exact totals and historical titles", () => {
    const html = render({ status: "ready", data: report });
    expect(html).toContain(formatDateTime(report.asOf, locale, { timeZone: report.timeZone }));
    expect(html).toContain(locale === "en" ? "before refunds" : "до вирахування повернень");
    for (const key of [
      "report.metric.placed",
      "report.metric.paid",
      "report.metric.average",
      "report.metric.cancelled",
      "report.trend",
      "report.interval.month",
      "report.top",
      "report.noVariant",
    ])
      expect(html).toContain(t(key));
    for (const amount of ["150.01", "75.01", "40.01"])
      expect(html).toContain(locale === "en" ? amount : amount.replace(".", ","));
    expect(html.match(/<table/g)).toHaveLength(2);
    expect(html.match(/scope="row"/g)).toHaveLength(4);
    expect(html.indexOf("A-1")).toBeLessThan(html.indexOf("B-2"));
    expect(html).toContain("&lt;Sample&gt;");
    expect(html).toContain("Edition");
  });

  it("keeps the rejected zone and offers reset and retry for a timeZone field error", () => {
    const timeZone = "Bad/Zone";
    const html =
      filters({ ...applied, timeZone }) +
      render(
        {
          status: "error",
          failure: {
            kind: "problem",
            status: 400,
            retryAfter: null,
            problem: {
              code: "validation_failed",
              title: "Bad Request",
              type: "about:blank",
              detail: "Hidden detail",
              status: 400,
              errors: [{ path: "timeZone", code: "invalid" }],
            },
          },
        },
        { ...report, timeZone },
      );
    expect(html.match(/<form\b/g)).toHaveLength(1);
    expect(html).toContain(t("report.filter.timeZone", { zone: timeZone }));
    expect(html).toContain(t("report.error.timeZone"));
    expect(html).toContain(t("report.filter.reset"));
    expect(html).toContain(t("action.retry"));
    expect(html).not.toContain("Hidden detail");
  });

  it("offers retry for a failed read and delegates permission and session errors to existing messages", () => {
    const html = render({ status: "error", failure: { kind: "network" } });
    expect(html).toContain(renderToStaticMarkup(<p>{t("errors.network")}</p>));
    expect(html).toContain(t("action.retry"));
    expect(render({ status: "forbidden" })).toContain(t("error.forbiddenData"));
    const expired = render({
      status: "error",
      failure: {
        kind: "problem",
        status: 401,
        retryAfter: null,
        problem: {
          code: "unauthorized",
          title: "Expired",
          type: "about:blank",
          detail: "Hidden detail",
          status: 401,
        },
      },
    });
    expect(expired).toContain(t("errors.code.unauthorized"));
    expect(expired).not.toContain("Hidden detail");
  });
});
