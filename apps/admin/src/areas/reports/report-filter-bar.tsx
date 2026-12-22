import { Alert, Button, Field, FilterBar, Input, Select, type Translator } from "@fluxkit/ui";
import { useState } from "react";
import { dateInputEcho } from "../../lib/date-input-echo";
import { useFocusAfterCommit } from "../../lib/use-focus-after-commit";
import {
  presetDates,
  reportRequest,
  selectedPreset,
  writeReportFilters,
  type ReportConfig,
  type ReportFilters,
} from "./report-filters";

interface Props {
  t: Translator;
  locale: string;
  entryKey: string;
  applied: ReportFilters;
  currencies: ReportConfig["supportedCurrencies"];
  onApply: (filters: ReportFilters) => void;
  onReset: () => void;
}

export function ReportFilterBar({
  t,
  locale,
  entryKey,
  applied,
  currencies,
  onApply,
  onReset,
}: Props) {
  const [draftEntry, setDraftEntry] = useState(entryKey);
  const [draft, setDraft] = useState(applied);
  const [preset, setPreset] = useState(() => selectedPreset(applied, new Date()));
  // Restore before committing the controls. Reset can replace an entry with the very same query.
  if (draftEntry !== entryKey) {
    setDraftEntry(entryKey);
    setDraft(applied);
    setPreset(selectedPreset(applied, new Date()));
  }
  const request = reportRequest(draft);
  const focus = useFocusAfterCommit();

  return (
    <div className="space-y-3">
      <FilterBar
        label={t("report.filter.label")}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!request.ok) {
            focus(`report-${request.field}`);
            return;
          }
          onApply(draft);
        }}
      >
        <Field id="report-preset" label={t("report.filter.preset")}>
          {(control) => (
            <Select
              {...control}
              name="preset"
              value={preset}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "today" || value === "7" || value === "30") {
                  setPreset(value);
                  setDraft({ ...draft, ...presetDates(value, draft.timeZone, new Date()) });
                } else {
                  setPreset("custom");
                }
              }}
            >
              <option value="today">{t("report.preset.today")}</option>
              <option value="7">{t("report.preset.week")}</option>
              <option value="30">{t("report.preset.month")}</option>
              <option value="custom">{t("report.preset.custom")}</option>
            </Select>
          )}
        </Field>
        {(["from", "to"] as const).map((field) => (
          <Field
            key={field}
            id={`report-${field}`}
            required
            label={t(field === "from" ? "report.filter.from" : "report.filter.to")}
            hint={dateInputEcho(draft[field], locale)}
            error={!request.ok && request.field === field ? t(request.message) : undefined}
          >
            {(control) => (
              <Input
                {...control}
                type="date"
                name={field}
                min="2000-01-01"
                max="2199-12-31"
                value={draft[field]}
                onChange={(event) => {
                  setPreset("custom");
                  setDraft({ ...draft, [field]: event.target.value });
                }}
              />
            )}
          </Field>
        ))}
        <Field id="report-interval" label={t("report.filter.interval")}>
          {(control) => (
            <Select
              {...control}
              name="interval"
              value={draft.interval}
              onChange={(event) =>
                setDraft({ ...draft, interval: event.target.value === "month" ? "month" : "day" })
              }
            >
              <option value="day">{t("report.interval.day")}</option>
              <option value="month">{t("report.interval.month")}</option>
            </Select>
          )}
        </Field>
        <Field id="report-currency" label={t("report.filter.currency")}>
          {(control) => (
            <Select
              {...control}
              name="currency"
              value={draft.currency}
              onChange={(event) => setDraft({ ...draft, currency: event.target.value })}
            >
              {currencies.map(({ code }) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="flex flex-wrap gap-3">
          <Button type="submit">{t("report.filter.apply")}</Button>
          <Button id="report-reset" variant="secondary" onClick={onReset}>
            {t("report.filter.reset")}
          </Button>
        </div>
      </FilterBar>
      <p className="text-sm text-muted-foreground whitespace-pre-wrap wrap-anywhere">
        {t("report.filter.timeZone", { zone: draft.timeZone })}
      </p>
      {writeReportFilters(draft) !== writeReportFilters(applied) ? (
        <Alert>{t("report.filter.pending")}</Alert>
      ) : null}
    </div>
  );
}
