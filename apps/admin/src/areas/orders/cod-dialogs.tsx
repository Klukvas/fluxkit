import {
  Alert,
  Button,
  ConfirmDialog,
  Dialog,
  Field,
  Input,
  Select,
  Textarea,
  type Translator,
} from "@fluxkit/ui";
import type { FormEvent, Ref } from "react";
import type { MessageDescriptor } from "../../lib/problem-messages";
import {
  COD_CLOSURE_DISPOSITIONS,
  COD_PAYOUT_REFERENCE_MAX_LENGTH,
  COD_TEXT_MAX_LENGTH,
  type CloseIssues,
  type CloseValues,
  type SettleIssues,
  type SettleValues,
} from "./cod-forms";
import { DescriptorText, DialogError } from "./order-parts";

/**
 * The dialogs of the cash-on-delivery actions (ADR 0063 §3, §6, §10): props in, markup out. Like the other order dialogs,
 * each form posts nothing by itself (the page sends), every control is off while the write runs and Escape does nothing
 * then. No dialog writes stock: a returned parcel is put back by hand (the checklist of the closure dialog).
 */

function errorOf(t: Translator, descriptor: MessageDescriptor | undefined | null) {
  return descriptor === undefined || descriptor === null ? undefined : (
    <DescriptorText t={t} descriptor={descriptor} />
  );
}

function submitWith(onSubmit: () => void) {
  return (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit();
  };
}

interface DialogBase {
  t: Translator;
  open: boolean;
  orderNumber: string;
  /** A refusal or another failure of the last send. */
  error: MessageDescriptor | null;
  errorRef?: Ref<HTMLDivElement>;
  busy: boolean;
  onClose: () => void;
}

function Footer({
  t,
  form,
  busy,
  submitLabel,
  danger = false,
  onClose,
}: {
  t: Translator;
  form: string;
  busy: boolean;
  submitLabel: string;
  danger?: boolean;
  onClose: () => void;
}) {
  return (
    <>
      <Button variant={danger ? "secondary" : "ghost"} disabled={busy} onClick={onClose}>
        {t("order.dialog.cancel")}
      </Button>
      <Button
        type="submit"
        form={form}
        variant={danger ? "danger" : "primary"}
        disabled={busy}
        aria-busy={busy || undefined}
      >
        {busy ? t("order.dialog.sending") : submitLabel}
      </Button>
    </>
  );
}

// ------------------------------------------------------------------ dispatch

export function DispatchCodDialog({
  t,
  open,
  orderNumber,
  tracking,
  amountText,
  manual = false,
  error,
  errorRef,
  busy,
  onConfirm,
  onClose,
}: DialogBase & { tracking: string; amountText: string; manual?: boolean; onConfirm: () => void }) {
  return (
    <ConfirmDialog
      open={open}
      busy={busy}
      title={t("order.cod.dispatch.title", { number: orderNumber })}
      description={t(
        manual ? "order.cod.dispatch.manualDescription" : "order.cod.dispatch.description",
        {
          tracking,
          amount: amountText,
        },
      )}
      confirmLabel={busy ? t("order.dialog.sending") : t("order.cod.dispatch.submit")}
      cancelLabel={t("order.dialog.cancel")}
      onClose={onClose}
      onConfirm={onConfirm}
    >
      <DialogError t={t} descriptor={error} innerRef={errorRef} />
    </ConfirmDialog>
  );
}

// ------------------------------------------------------------------ payout

export function SettleCodDialog({
  t,
  open,
  orderNumber,
  totalText,
  currency,
  values,
  onChange,
  issues,
  grossDiffers,
  retrying,
  retryEdited = false,
  error,
  errorRef,
  busy,
  onSubmit,
  onClose,
}: DialogBase & {
  totalText: string;
  currency: string;
  values: SettleValues;
  onChange: (values: SettleValues) => void;
  issues: SettleIssues;
  /** The typed gross is not the order total: the API refuses it and records a partial payout for attention. */
  grossDiffers: boolean;
  /** After a lost answer: the values are the ones sent (the identical payout again is safe). */
  retrying: boolean;
  /** While retrying: the values are no longer the ones sent, so sending them is a new payout, not that retry. */
  retryEdited?: boolean;
  onSubmit: () => void;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissible={!busy}
      title={t("order.cod.settle.title", { number: orderNumber })}
      description={t("order.cod.settle.description", { amount: totalText })}
      footer={
        <Footer
          t={t}
          form="order-cod-settle"
          busy={busy}
          submitLabel={t("order.cod.settle.submit")}
          onClose={onClose}
        />
      }
    >
      <form
        id="order-cod-settle"
        method="post"
        onSubmit={submitWith(onSubmit)}
        className="flex flex-col gap-4"
        noValidate
      >
        <DialogError t={t} descriptor={error} innerRef={errorRef} />
        <Alert variant="warning">{t("order.cod.settle.irreversible")}</Alert>
        {retrying && retryEdited ? (
          <Alert variant="warning">{t("order.cod.settle.retryEdited")}</Alert>
        ) : retrying ? (
          <Alert variant="info">{t("order.cod.settle.retryHint")}</Alert>
        ) : null}
        <Field
          id="order-cod-reference"
          label={t("order.cod.settle.reference")}
          hint={t("order.cod.settle.referenceHint", { max: COD_PAYOUT_REFERENCE_MAX_LENGTH })}
          error={errorOf(t, issues.payoutReference)}
          required
          requiredIndicator={t("order.dialog.requiredMark")}
        >
          {(control) => (
            <Input
              {...control}
              name="payoutReference"
              value={values.reference}
              autoComplete="off"
              disabled={busy}
              onChange={(event) => onChange({ ...values, reference: event.target.value })}
            />
          )}
        </Field>
        <Field
          id="order-cod-gross"
          label={t("order.cod.settle.gross", { currency })}
          hint={t("order.cod.settle.grossHint", { amount: totalText })}
          error={errorOf(t, issues.gross)}
          required
          requiredIndicator={t("order.dialog.requiredMark")}
        >
          {(control) => (
            <Input
              {...control}
              name="gross"
              inputMode="decimal"
              autoComplete="off"
              value={values.gross}
              disabled={busy}
              onChange={(event) => onChange({ ...values, gross: event.target.value })}
            />
          )}
        </Field>
        {grossDiffers ? (
          <Alert variant="warning">{t("order.cod.settle.grossDiffers")}</Alert>
        ) : null}
        <Field
          id="order-cod-net"
          label={t("order.cod.settle.net", { currency })}
          hint={t("order.cod.settle.netHint")}
          error={errorOf(t, issues.net)}
        >
          {(control) => (
            <Input
              {...control}
              name="net"
              inputMode="decimal"
              autoComplete="off"
              value={values.net}
              disabled={busy}
              onChange={(event) => onChange({ ...values, net: event.target.value })}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------ closure

/** The manual stock return after a COD closure (plan Part C): never a button, never automatic. */
export const CLOSURE_CHECKLIST = ["receipt", "inspect", "search", "adjust", "verify"] as const;

export function CloseCodDialog({
  t,
  open,
  orderNumber,
  values,
  onChange,
  issues,
  evidenceRequired,
  error,
  errorRef,
  busy,
  onSubmit,
  onClose,
}: DialogBase & {
  values: CloseValues;
  onChange: (values: CloseValues) => void;
  issues: CloseIssues;
  /** `lost`, or `returned` while the dispatch waybill does not show the return (`evidenceRequired`). */
  evidenceRequired: boolean;
  onSubmit: () => void;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissible={!busy}
      role="alertdialog"
      title={t("order.cod.close.title", { number: orderNumber })}
      description={t("order.cod.close.description")}
      footer={
        <Footer
          t={t}
          form="order-cod-close"
          busy={busy}
          danger
          submitLabel={t("order.cod.close.submit")}
          onClose={onClose}
        />
      }
    >
      <form
        id="order-cod-close"
        method="post"
        onSubmit={submitWith(onSubmit)}
        className="flex flex-col gap-4"
        noValidate
      >
        <DialogError t={t} descriptor={error} innerRef={errorRef} />
        <Field
          id="order-cod-disposition"
          label={t("order.cod.close.disposition")}
          hint={t("order.cod.close.dispositionHint")}
          error={errorOf(t, issues.disposition)}
          required
          requiredIndicator={t("order.dialog.requiredMark")}
        >
          {(control) => (
            <Select
              {...control}
              name="disposition"
              value={values.disposition}
              disabled={busy}
              onChange={(event) =>
                onChange({
                  ...values,
                  disposition: event.target.value as CloseValues["disposition"],
                })
              }
            >
              <option value="">{t("order.cod.close.choose")}</option>
              {COD_CLOSURE_DISPOSITIONS.map((disposition) => (
                <option key={disposition} value={disposition}>
                  {t(`order.cod.dispositionValue.${disposition}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          id="order-cod-close-reason"
          label={t("order.cod.close.reason")}
          hint={t("order.cod.close.reasonHint", { max: COD_TEXT_MAX_LENGTH })}
          error={errorOf(t, issues.reason)}
          required
          requiredIndicator={t("order.dialog.requiredMark")}
        >
          {(control) => (
            <Textarea
              {...control}
              name="reason"
              rows={3}
              maxLength={COD_TEXT_MAX_LENGTH}
              value={values.reason}
              disabled={busy}
              onChange={(event) => onChange({ ...values, reason: event.target.value })}
            />
          )}
        </Field>
        <Field
          id="order-cod-evidence"
          label={t("order.cod.close.evidence")}
          hint={t(
            evidenceRequired
              ? "order.cod.close.evidenceRequired"
              : "order.cod.close.evidenceOptional",
            { max: COD_TEXT_MAX_LENGTH },
          )}
          error={errorOf(t, issues.evidenceReference)}
          required={evidenceRequired}
          requiredIndicator={t("order.dialog.requiredMark")}
        >
          {(control) => (
            <Input
              {...control}
              name="evidenceReference"
              maxLength={COD_TEXT_MAX_LENGTH}
              autoComplete="off"
              value={values.evidence}
              disabled={busy}
              onChange={(event) => onChange({ ...values, evidence: event.target.value })}
            />
          )}
        </Field>
        <section aria-labelledby="order-cod-checklist" className="flex flex-col gap-2">
          <h3 id="order-cod-checklist" className="font-medium text-foreground">
            {t("order.cod.checklist.title")}
          </h3>
          <p className="text-sm text-muted-foreground">{t("order.cod.checklist.intro")}</p>
          <ol className="flex list-decimal flex-col gap-1 ps-6 text-sm">
            {CLOSURE_CHECKLIST.map((step) => (
              <li key={step}>{t(`order.cod.checklist.${step}`)}</li>
            ))}
          </ol>
          <Alert variant="warning">{t("order.cod.checklist.doubleAdjust")}</Alert>
        </section>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------ one text: resolve, confirm absent

export function NoteDialog({
  t,
  open,
  id,
  title,
  description,
  label,
  submitLabel,
  value,
  onChange,
  issue,
  error,
  errorRef,
  busy,
  danger = false,
  onSubmit,
  onClose,
}: Omit<DialogBase, "orderNumber"> & {
  /** The form id; the field is `${id}-text`. */
  id: string;
  title: string;
  description: string;
  label: string;
  submitLabel: string;
  value: string;
  onChange: (value: string) => void;
  issue: MessageDescriptor | null;
  danger?: boolean;
  onSubmit: () => void;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissible={!busy}
      title={title}
      description={description}
      footer={
        <Footer
          t={t}
          form={id}
          busy={busy}
          danger={danger}
          submitLabel={submitLabel}
          onClose={onClose}
        />
      }
    >
      <form
        id={id}
        method="post"
        onSubmit={submitWith(onSubmit)}
        className="flex flex-col gap-4"
        noValidate
      >
        <DialogError t={t} descriptor={error} innerRef={errorRef} />
        <Field
          id={`${id}-text`}
          label={label}
          hint={t("order.cod.noteHint", { max: COD_TEXT_MAX_LENGTH })}
          error={errorOf(t, issue)}
          required
          requiredIndicator={t("order.dialog.requiredMark")}
        >
          {(control) => (
            <Textarea
              {...control}
              name="text"
              rows={3}
              maxLength={COD_TEXT_MAX_LENGTH}
              value={value}
              disabled={busy}
              onChange={(event) => onChange(event.target.value)}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}
