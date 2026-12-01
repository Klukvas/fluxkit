import { Button, Field, Input, Select, type Translator } from "@fluxkit/ui";
import { useState } from "react";
import type { MessageDescriptor } from "../../lib/problem-messages";
import { describe } from "../../areas/catalog-dictionaries/form-parts";
import type { FormIssues } from "../../areas/catalog-dictionaries/form-rules";
import type { CouponType } from "./coupon-api";
import type { CurrencyRowValues } from "./coupon-form";

/*
 * The per-currency terms of a coupon (discounts plan 3: no currency conversion): a fixed code's amount in every listed
 * currency, and an optional minimum of eligible merchandise. A listed currency also restricts where the code is offered.
 * Amounts are typed as decimals in the currency's units and sent as minor units (`parseMoneyInput`, never a float).
 */

export const CURRENCIES_ID = "coupon-currencies";

export function currencyFieldId(index: number, field: keyof CurrencyRowValues): string {
  return `coupon-currency-${String(index)}-${field}`;
}

function error(t: Translator, descriptor: MessageDescriptor | undefined): string | undefined {
  return descriptor === undefined ? undefined : describe(t, descriptor);
}

export function CouponCurrencies({
  t,
  type,
  rows,
  currencies,
  canWrite,
  issues,
  onChange,
}: {
  t: Translator;
  type: CouponType;
  rows: readonly CurrencyRowValues[];
  /** The shop's currencies (`GET /admin/config` `supportedCurrencies`). */
  currencies: readonly string[];
  canWrite: boolean;
  issues: FormIssues;
  onChange: (rows: readonly CurrencyRowValues[]) => void;
}) {
  const free = currencies.filter((code) => !rows.some((row) => row.currency === code));
  const [adding, setAdding] = useState("");
  const chosen = free.includes(adding) ? adding : (free[0] ?? "");
  const update = (index: number, change: Partial<CurrencyRowValues>) =>
    onChange(rows.map((row, at) => (at === index ? { ...row, ...change } : row)));
  const listError = issues["currencies"];
  return (
    <section
      id={CURRENCIES_ID}
      tabIndex={-1}
      aria-labelledby={`${CURRENCIES_ID}-heading`}
      className="flex flex-col gap-3"
    >
      <h3 id={`${CURRENCIES_ID}-heading`} className="text-base font-semibold">
        {t("features.coupons.currencies.heading")}
      </h3>
      <p className="text-sm text-muted-foreground">
        {t(
          type === "fixed"
            ? "features.coupons.currencies.hintFixed"
            : "features.coupons.currencies.hintOther",
        )}
      </p>
      {listError === undefined ? null : <p className="text-danger">{describe(t, listError)}</p>}
      {rows.length === 0 ? (
        <p className="text-muted-foreground">{t("features.coupons.currencies.none")}</p>
      ) : (
        <ul className="flex flex-col gap-4">
          {rows.map((row, index) => {
            const path = (field: string) => `currencies.${String(index)}.${field}`;
            const currencyError = issues[path("currency")];
            return (
              <li
                key={row.currency}
                className="flex flex-col gap-3 rounded-panel border border-border p-4"
                aria-label={t("features.coupons.currencies.rowLabel", { currency: row.currency })}
              >
                <p className="font-semibold" id={currencyFieldId(index, "currency")}>
                  {row.currency}
                </p>
                {currencyError === undefined ? null : (
                  <p className="text-danger">{describe(t, currencyError)}</p>
                )}
                <div className="flex flex-wrap gap-4">
                  {type === "fixed" ? (
                    <Field
                      id={currencyFieldId(index, "fixedAmount")}
                      label={t("features.coupons.currencies.fixedAmount", {
                        currency: row.currency,
                      })}
                      error={error(t, issues[path("fixedAmount")])}
                      required
                      requiredIndicator={t("dict.form.requiredMark")}
                    >
                      {(control) => (
                        <Input
                          {...control}
                          inputMode="decimal"
                          autoComplete="off"
                          readOnly={!canWrite}
                          value={row.fixedAmount}
                          onChange={(event) => update(index, { fixedAmount: event.target.value })}
                        />
                      )}
                    </Field>
                  ) : null}
                  <Field
                    id={currencyFieldId(index, "minimumSubtotal")}
                    label={t("features.coupons.currencies.minimum", { currency: row.currency })}
                    hint={t(
                      type === "fixed"
                        ? "features.coupons.currencies.minimumHintFixed"
                        : "features.coupons.currencies.minimumHint",
                    )}
                    error={error(t, issues[path("minimumSubtotal")])}
                  >
                    {(control) => (
                      <Input
                        {...control}
                        inputMode="decimal"
                        autoComplete="off"
                        readOnly={!canWrite}
                        value={row.minimumSubtotal}
                        onChange={(event) => update(index, { minimumSubtotal: event.target.value })}
                      />
                    )}
                  </Field>
                </div>
                {canWrite ? (
                  <div>
                    <Button
                      variant="secondary"
                      aria-label={t("features.coupons.currencies.removeLabel", {
                        currency: row.currency,
                      })}
                      onClick={() => onChange(rows.filter((_, at) => at !== index))}
                    >
                      {t("features.coupons.currencies.remove")}
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {canWrite && free.length > 0 ? (
        <div className="flex flex-wrap items-end gap-3">
          <Field id="coupon-currency-add" label={t("features.coupons.currencies.choose")}>
            {(control) => (
              <Select
                {...control}
                value={chosen}
                onChange={(event) => setAdding(event.target.value)}
              >
                {free.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Button
            variant="secondary"
            onClick={() =>
              onChange([...rows, { currency: chosen, fixedAmount: "", minimumSubtotal: "" }])
            }
          >
            {t("features.coupons.currencies.add")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
