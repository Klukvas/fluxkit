import { Button, Checkbox, Field, Input, Select, type Translator } from "@fluxkit/ui";
import type { FormEvent, ReactNode, Ref } from "react";
import { firstInvalidControl } from "../../lib/first-invalid";
import type { MessageDescriptor } from "../../lib/problem-messages";
import { zoneLabel } from "../../areas/banners/banner-time";
import {
  FormActions,
  FormErrorSummary,
  describe,
} from "../../areas/catalog-dictionaries/form-parts";
import type { FormIssues } from "../../areas/catalog-dictionaries/form-rules";
import { COUPON_SCOPES, COUPON_TYPES, type CouponScope, type CouponType } from "./coupon-api";
import { CouponCurrencies } from "./coupon-currencies";
import { withScope, withType, type CouponFormValues } from "./coupon-form";
import { parsePercentInput } from "./coupon-percent";
import { CouponTargetsSection } from "./coupon-targets";
import { readCouponDate } from "./coupon-time";

/** The id of the coupon form: a refused save focuses its first invalid field. */
export const COUPON_FORM_ID = "coupon-form";

export function firstInvalidCouponField(): HTMLElement | null {
  const form = document.getElementById(COUPON_FORM_ID);
  const found = form === null ? null : firstInvalidControl(form);
  return found instanceof HTMLElement ? found : null;
}

function message(t: Translator, descriptor: MessageDescriptor | undefined): string | undefined {
  return descriptor === undefined ? undefined : describe(t, descriptor);
}

/** What will be sent for a typed date: the UTC instant, no bound, or that it cannot be read; plus DST notes. */
function DatePreview({ t, text, timeZone }: { t: Translator; text: string; timeZone: string }) {
  const read = readCouponDate(text, timeZone);
  if (read.kind === "invalid") return null;
  return (
    <span className="block">
      {read.kind === "none"
        ? t("features.coupons.dates.noBound")
        : t("features.coupons.dates.utcPreview", { utc: read.preview })}
      {read.kind === "instant" && read.note !== null
        ? ` ${t(`features.coupons.dates.note.${read.note}`)}`
        : null}
    </span>
  );
}

export interface CouponFormViewProps {
  t: Translator;
  mode: "create" | "edit";
  values: CouponFormValues;
  onChange: (values: CouponFormValues) => void;
  issues: FormIssues;
  summary: readonly MessageDescriptor[];
  summaryRef?: Ref<HTMLDivElement>;
  busy: boolean;
  /** `discounts.manage` and a coupon that can still change; otherwise every field is read-only and no action shows. */
  canWrite: boolean;
  /** The browser's zone (the fields' wall clock) and now (its offset in the hint). */
  timeZone: string;
  now: number;
  shopCurrency: string;
  currencies: readonly string[];
  /** Stored targets the catalog no longer has ("target removed"). */
  removedTargets: ReadonlySet<string>;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  cancelTo: string;
  /** "Suggest a code" (create only): asks the API for one random free code. */
  suggest?: { busy: boolean; error: MessageDescriptor | null; onSuggest: () => void };
  /** Shown above the actions (the revision conflict). */
  notice?: ReactNode;
  /**
   * Something runs that ends with the coupon read again (an action, a save, the read itself; `couponFormFrozen`): fields
   * read-only and the save locked until the new revision is shown.
   */
  frozen?: boolean;
}

export function CouponFormView(props: CouponFormViewProps) {
  const { t, mode, values, onChange, issues, canWrite, timeZone, now } = props;
  // The form is about to be rebuilt from a new revision: typing then would be lost.
  const editable = canWrite && props.frozen !== true;
  const set = (change: Partial<CouponFormValues>) => onChange({ ...values, ...change });
  const percent = parsePercentInput(values.percent);
  const zone = zoneLabel(timeZone, now);
  return (
    <form
      id={COUPON_FORM_ID}
      method="post"
      noValidate
      onSubmit={props.onSubmit}
      className="flex flex-col gap-6"
    >
      <FormErrorSummary t={t} summary={props.summary} summaryRef={props.summaryRef} />
      <p className="text-sm text-muted-foreground">{t("features.coupons.form.privacyNote")}</p>
      <div className="flex flex-wrap items-end gap-3">
        <Field
          id="coupon-code"
          label={t("features.coupons.form.code")}
          hint={t(
            mode === "create"
              ? "features.coupons.form.codeHint"
              : "features.coupons.form.codeFixed",
          )}
          error={message(t, issues["code"])}
          required
          requiredIndicator={t("dict.form.requiredMark")}
        >
          {(control) => (
            <Input
              {...control}
              className="font-mono"
              autoComplete="off"
              spellCheck={false}
              readOnly={mode === "edit" || !editable}
              value={values.code}
              onChange={(event) => set({ code: event.target.value })}
            />
          )}
        </Field>
        {mode === "create" && editable && props.suggest !== undefined ? (
          <Button
            variant="secondary"
            disabled={props.suggest.busy}
            aria-busy={props.suggest.busy || undefined}
            onClick={props.suggest.onSuggest}
          >
            {t("features.coupons.form.suggest")}
          </Button>
        ) : null}
      </div>
      {props.suggest?.error === null || props.suggest === undefined ? null : (
        <p role="alert" className="text-danger">
          {describe(t, props.suggest.error)}
        </p>
      )}
      <div className="flex flex-wrap gap-4">
        <Field
          id="coupon-type"
          label={t("features.coupons.form.type")}
          hint={mode === "edit" ? t("features.coupons.form.typeFixed") : undefined}
        >
          {(control) => (
            <Select
              {...control}
              value={values.type}
              disabled={mode === "edit" || !editable}
              onChange={(event) =>
                onChange(withType(values, event.target.value as CouponType, props.shopCurrency))
              }
            >
              {COUPON_TYPES.map((type) => (
                <option key={type} value={type}>
                  {t(`features.coupons.type.${type}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {values.type === "percentage" ? (
          <Field
            id="coupon-basisPoints"
            label={t("features.coupons.form.percent")}
            hint={
              percent.ok
                ? t("features.coupons.form.percentExact", { basisPoints: percent.basisPoints })
                : t("features.coupons.form.percentHint")
            }
            error={message(t, issues["basisPoints"])}
            required
            requiredIndicator={t("dict.form.requiredMark")}
          >
            {(control) => (
              <Input
                {...control}
                inputMode="decimal"
                autoComplete="off"
                readOnly={!editable}
                value={values.percent}
                onChange={(event) => set({ percent: event.target.value })}
              />
            )}
          </Field>
        ) : null}
        <Field
          id="coupon-scope"
          label={t("features.coupons.form.scope")}
          hint={
            values.type === "free_shipping"
              ? t("features.coupons.form.scopeFreeShipping")
              : undefined
          }
          error={message(t, issues["scope"])}
        >
          {(control) => (
            <Select
              {...control}
              value={values.scope}
              disabled={!editable || values.type === "free_shipping"}
              onChange={(event) => onChange(withScope(values, event.target.value as CouponScope))}
            >
              {COUPON_SCOPES.map((scope) => (
                <option key={scope} value={scope}>
                  {t(`features.coupons.scope.${scope}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {values.scope === "order" ? null : (
        <CouponTargetsSection
          t={t}
          scope={values.scope}
          targets={values.targets}
          removed={props.removedTargets}
          canWrite={editable}
          error={issues["targets"]}
          onChange={(targets) => set({ targets })}
        />
      )}
      {values.type === "free_shipping" ? null : (
        <div className="flex flex-col gap-1">
          <Checkbox
            id="coupon-allowSaleItems"
            label={t("features.coupons.form.allowSaleItems")}
            checked={values.allowSaleItems}
            disabled={!editable}
            onChange={(event) => set({ allowSaleItems: event.target.checked })}
          />
          <p className="text-sm text-muted-foreground">
            {t("features.coupons.form.allowSaleItemsHint")}
          </p>
        </div>
      )}
      <CouponCurrencies
        t={t}
        type={values.type}
        rows={values.currencies}
        currencies={props.currencies}
        canWrite={editable}
        issues={issues}
        onChange={(currencies) => set({ currencies })}
      />
      <fieldset className="flex flex-col gap-3">
        <legend className="text-base font-semibold">{t("features.coupons.dates.heading")}</legend>
        <p className="text-sm text-muted-foreground">
          {t("features.coupons.dates.zone", { zone })}
        </p>
        <div className="flex flex-wrap gap-4">
          {(["startsAt", "endsAt"] as const).map((field) => (
            <Field
              key={field}
              id={`coupon-${field}`}
              label={t(`features.coupons.dates.${field}`)}
              hint={<DatePreview t={t} text={values[field]} timeZone={timeZone} />}
              error={message(t, issues[field])}
            >
              {(control) => (
                <Input
                  {...control}
                  type="datetime-local"
                  readOnly={!editable}
                  value={values[field]}
                  onChange={(event) => set({ [field]: event.target.value })}
                />
              )}
            </Field>
          ))}
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-3">
        <legend className="text-base font-semibold">{t("features.coupons.limits.heading")}</legend>
        <div className="flex flex-wrap gap-4">
          {(["totalLimit", "perCustomerLimit"] as const).map((field) => (
            <Field
              key={field}
              id={`coupon-${field}`}
              label={t(`features.coupons.limits.${field}`)}
              hint={t(`features.coupons.limits.${field}Hint`)}
              error={message(t, issues[field])}
            >
              {(control) => (
                <Input
                  {...control}
                  inputMode="numeric"
                  autoComplete="off"
                  readOnly={!editable}
                  value={values[field]}
                  onChange={(event) => set({ [field]: event.target.value })}
                />
              )}
            </Field>
          ))}
        </div>
      </fieldset>
      {props.notice}
      {canWrite ? (
        <FormActions
          t={t}
          busy={props.busy}
          locked={props.frozen === true}
          submitLabel={t(
            mode === "create" ? "features.coupons.form.create" : "features.coupons.form.save",
          )}
          busyLabel={t("features.coupons.form.saving")}
          cancelTo={props.cancelTo}
        />
      ) : null}
    </form>
  );
}
