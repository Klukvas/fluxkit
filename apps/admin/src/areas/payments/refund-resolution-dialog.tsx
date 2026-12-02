import type { AdminPaymentRefund } from "@fluxkit/api-client";
import { ConfirmDialog, Field, Input, Select, type Translator } from "@fluxkit/ui";
import type { Ref } from "react";
import type { MessageDescriptor } from "../../lib/problem-messages";
import { DialogError } from "../orders/order-parts";
import { moneyText, type MoneyContext } from "../orders/order-view";
import {
  REFUND_EVIDENCE_REFERENCE_MAX_LENGTH,
  REFUND_RESOLUTION_OUTCOMES,
  type ResolutionIssues,
  type ResolutionValues,
} from "./refund-resolution";
import { refundStatusLabelKey } from "./payment-view";

/**
 * The operator's evidence resolution of one uncertain refund: the outcome the evidence shows and its case id. Props in,
 * markup out; nothing is sent until Confirm, and both buttons are off while the write runs.
 */
export function RefundResolutionDialog({
  t,
  refund,
  money,
  values,
  issues,
  error,
  errorRef,
  busy,
  onChange,
  onConfirm,
  onClose,
}: {
  t: Translator;
  refund: AdminPaymentRefund | null;
  money: MoneyContext;
  values: ResolutionValues;
  issues: ResolutionIssues;
  error: MessageDescriptor | null;
  errorRef?: Ref<HTMLDivElement>;
  busy: boolean;
  onChange: (values: ResolutionValues) => void;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <ConfirmDialog
      open={refund !== null}
      busy={busy}
      tone="danger"
      title={t("payment.resolve.title")}
      description={
        refund === null
          ? undefined
          : t("payment.resolve.body", {
              amount: moneyText(refund.amount, money),
              status: t(refundStatusLabelKey(refund.status)),
            })
      }
      confirmLabel={busy ? t("order.dialog.sending") : t("payment.resolve.confirm")}
      cancelLabel={t("payment.resolve.keep")}
      onClose={onClose}
      onConfirm={onConfirm}
    >
      <div className="flex flex-col gap-4">
        <p className="text-muted-foreground">{t("payment.resolve.evidenceNote")}</p>
        <Field
          id="payment-resolve-outcome"
          label={t("payment.resolve.outcome")}
          error={issues.outcome === undefined ? undefined : t("payment.resolve.issue.outcome")}
          required
          requiredIndicator={t("order.dialog.requiredMark")}
        >
          {(control) => (
            <Select
              {...control}
              name="outcome"
              disabled={busy}
              value={values.outcome}
              onChange={(event) =>
                onChange({
                  ...values,
                  outcome:
                    REFUND_RESOLUTION_OUTCOMES.find((outcome) => outcome === event.target.value) ??
                    "",
                })
              }
            >
              <option value="">{t("payment.resolve.choose")}</option>
              {REFUND_RESOLUTION_OUTCOMES.map((outcome) => (
                <option key={outcome} value={outcome}>
                  {t(`payment.resolve.outcome.${outcome}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          id="payment-resolve-evidence"
          label={t("payment.resolve.evidence")}
          hint={t("payment.resolve.evidenceHint", { max: REFUND_EVIDENCE_REFERENCE_MAX_LENGTH })}
          error={
            issues.evidenceReference === undefined
              ? undefined
              : t(`payment.resolve.issue.evidence.${issues.evidenceReference}`)
          }
          required
          requiredIndicator={t("order.dialog.requiredMark")}
        >
          {(control) => (
            <Input
              {...control}
              name="evidenceReference"
              autoComplete="off"
              maxLength={REFUND_EVIDENCE_REFERENCE_MAX_LENGTH}
              disabled={busy}
              value={values.evidenceReference}
              onChange={(event) => onChange({ ...values, evidenceReference: event.target.value })}
            />
          )}
        </Field>
        <DialogError t={t} descriptor={error} innerRef={errorRef} />
      </div>
    </ConfirmDialog>
  );
}
