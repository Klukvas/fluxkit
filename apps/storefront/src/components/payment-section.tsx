import {
  Alert,
  Badge,
  Button,
  textStyles,
  type BadgeVariant,
  type Locale,
  type Translator,
} from "@fluxkit/ui";
import { formatDateTime } from "../lib/date";
import { failureText } from "../lib/failure";
import {
  needsPaymentProviderChoice,
  paymentFailureKey,
  paymentStatusKey,
  secondsLeft,
  type PaymentSectionModel,
  type PayOutcome,
} from "../lib/payment-model";
import { paymentMethodKey } from "../lib/payment-method-name";
import type { PayState } from "../lib/payment-store";
import { optionCard, optionRadio } from "./styles";

/**
 * The payment section of an order page (ADR 0032, plan step 9): the status of the latest attempt in words (never colour
 * alone), the button that starts or continues a payment, and the messages of a refused start. Pure: state and handlers in,
 * markup out, so the states are tested without a browser. Ids are fixed because the focus follows the steps
 * (`PAYMENT_FOCUS_IDS`): a refused start moves the focus to the message, which is also announced.
 *
 * Words only through message keys; only tokens for colour (the `Badge` and `Alert` of the UI library).
 */

export const PAYMENT_FOCUS_IDS = {
  message: "order-payment-message",
  action: "order-payment-action",
} as const;

const PAYMENT_LINK_EXPIRY_ID = "order-payment-link-expiry";

const STATUS_BADGE: Record<string, BadgeVariant> = {
  waiting: "warning",
  processing: "warning",
  paid: "success",
  failed: "danger",
  expired: "neutral",
};

export interface PaymentSectionViewProps {
  disabled?: boolean;
  t: Translator;
  locale: Locale;
  model: PaymentSectionModel;
  /** The order's own deadline (`order.expiresAt`). */
  orderExpiresAt: string;
  pay: PayState;
  /** The clock for the countdown, epoch milliseconds. */
  now: number;
  /** Shopper choice when `model.providers.length > 1`; ignored otherwise. */
  selectedProvider: string | null;
  onSelectProvider: (code: string) => void;
  onPay: () => void;
  onContinue: (url: string, paymentId: string) => void;
  onCheckStatus: (paymentId: string) => void;
}

/** The text of a refused or lost start, from its outcome. */
export function payOutcomeText(t: Translator, outcome: PayOutcome): string {
  switch (outcome.kind) {
    case "noPage":
      return t("payment.error.noPage");
    case "processing":
      return t("payment.error.processing");
    case "paymentInProgress":
      return t("payment.error.paymentInProgress");
    case "notPayable":
      return t("payment.error.notPayable");
    case "unavailable":
      return t("payment.error.unavailable");
    case "providerUnavailable":
      return outcome.canRetry ? t("payment.error.providerRetry") : t("payment.error.providerWait");
    case "keyReused":
      return t("payment.error.keyReused");
    case "signedOut":
      return t("errors.unauthorized");
    case "notFound":
      return t("order.notFound.description");
    case "rateLimited":
    case "retry":
    case "failed":
      return failureText(t, outcome.failure);
    case "redirect":
      return t("payment.redirecting");
  }
}

/** What the primary control does now: a lost provider answer or a processing attempt can only be checked, never paid again. */
function effectiveAction(
  model: PaymentSectionModel,
  pay: PayState,
): { action: PaymentSectionModel["action"]; paymentId: string | null } {
  const outcome = pay.outcome;
  if (outcome?.kind === "providerUnavailable" && !outcome.canRetry) {
    return { action: "checkStatus", paymentId: outcome.paymentId };
  }
  if (outcome?.kind === "processing") {
    return { action: "checkStatus", paymentId: outcome.paymentId };
  }
  return { action: model.action, paymentId: model.paymentId };
}

export function PaymentSectionView(props: PaymentSectionViewProps) {
  const { t, locale, model, pay, now, selectedProvider } = props;
  const busy = props.disabled === true || pay.phase === "pending" || pay.phase === "redirecting";
  const wait = pay.waitUntil === null ? 0 : secondsLeft(pay.waitUntil, now);
  const waiting = wait > 0;
  const { action, paymentId } = effectiveAction(model, pay);
  const outcome = pay.outcome;
  const chooseProvider =
    model.paymentMethod == null && action === "pay" && model.providers.length > 1;
  const providerMissing =
    model.paymentMethod == null && needsPaymentProviderChoice(model.providers, selectedProvider);
  const failedText =
    model.status === "failed" || model.status === "expired"
      ? t(
          paymentFailureKey(
            model.failureCategory ?? (model.status === "expired" ? "expired" : null),
          ),
        )
      : null;
  // A refused start has its own message; the old failure explanation of the previous attempt would repeat it.
  const showOutcome = outcome !== null && outcome.kind !== "redirect" && pay.phase !== "pending";
  const offersPayment = action === "pay" || action === "continue";
  const canContinue =
    action === "continue" && model.continueUrl !== null && model.paymentId !== null;
  // The order's deadline is the one deadline in the text; the open link's own expiry belongs to the button that opens it.
  const linkExpiry =
    canContinue && model.expiresAt !== null && model.status === "waiting"
      ? t("payment.lastAttempt", { time: formatDateTime(model.expiresAt, locale) })
      : null;
  const payLabel =
    model.status === "failed" || model.status === "expired" || outcome !== null
      ? t("payment.payAgain")
      : t("payment.pay");

  return (
    <section
      aria-labelledby="order-payment-heading"
      aria-busy={busy}
      className="flex flex-col gap-3"
    >
      <h2 id="order-payment-heading" className={textStyles.sectionTitle}>
        {t("payment.title")}
      </h2>

      {/* An open order's status already says it awaits payment: a waiting attempt adds no second status. */}
      {model.status === null || (model.status === "waiting" && offersPayment) ? null : (
        <dl className="flex max-w-md flex-col gap-2 text-foreground">
          <div className="flex flex-wrap items-center gap-x-6">
            <dt className="w-40 text-muted-foreground">{t("payment.status.label")}</dt>
            <dd>
              <Badge variant={STATUS_BADGE[model.status] ?? "neutral"}>
                {t(paymentStatusKey(model.status))}
              </Badge>
            </dd>
          </div>
        </dl>
      )}
      {failedText === null || showOutcome ? null : <p className="text-foreground">{failedText}</p>}
      {offersPayment ? (
        <>
          <p className="text-foreground">{t("payment.intro")}</p>
          <p className="text-muted-foreground">
            {t("payment.awaiting", { time: formatDateTime(props.orderExpiresAt, locale) })}
          </p>
        </>
      ) : null}
      {chooseProvider ? (
        <fieldset className="flex flex-col gap-2" disabled={busy}>
          <legend className={textStyles.itemTitle}>{t("payment.provider.choose")}</legend>
          {/* The fieldset and its legend group the radios; no second `radiogroup` inside it (UX plan 2026-12-09, lane D). */}
          <div className="flex flex-col gap-2">
            {model.providers.map((code) => {
              const id = `order-payment-provider-${code}`;
              return (
                <label
                  key={code}
                  htmlFor={id}
                  className={`${optionCard} min-h-11 items-center text-foreground`}
                >
                  <input
                    id={id}
                    type="radio"
                    name="order-payment-provider"
                    value={code}
                    checked={selectedProvider === code}
                    onChange={() => props.onSelectProvider(code)}
                    // A choice is required (the group's `aria-required` before lane D).
                    required
                    className={optionRadio}
                  />
                  <span>{t(paymentMethodKey(code))}</span>
                </label>
              );
            })}
          </div>
          {providerMissing ? (
            <p className="text-sm text-muted-foreground">{t("payment.provider.required")}</p>
          ) : null}
        </fieldset>
      ) : null}
      {pay.insecure ? <Alert variant="danger">{t("payment.error.insecureContext")}</Alert> : null}
      {pay.returnSaved ? null : <Alert variant="warning">{t("payment.error.storage")}</Alert>}

      <div
        id={PAYMENT_FOCUS_IDS.message}
        tabIndex={-1}
        className="flex flex-col gap-2 rounded-control outline-offset-2 focus:outline-2 focus:outline-ring"
      >
        {showOutcome && outcome !== null ? (
          <Alert
            variant={
              outcome.kind === "processing" || outcome.kind === "paymentInProgress"
                ? "info"
                : "danger"
            }
            title={t("payment.error.title")}
          >
            <p>{payOutcomeText(t, outcome)}</p>
            {waiting ? (
              <p className="mt-1 tabular-nums" id="order-payment-wait">
                {t.plural("payment.wait", wait)}
              </p>
            ) : null}
          </Alert>
        ) : null}
      </div>

      {/* Announced from the start of the page, changed later (a region that appears with its text is often not read). The
          per-second countdown above is NOT in a live region; only the end of the wait is announced. */}
      <p
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="min-h-6 text-muted-foreground"
      >
        {pay.phase === "pending" ? t("payment.opening") : ""}
        {pay.phase === "redirecting" ? t("payment.redirecting") : ""}
        {pay.waitUntil !== null && !waiting && pay.phase === "failed" ? t("payment.wait.done") : ""}
      </p>

      <div className="flex flex-wrap gap-3">
        {action === "pay" ? (
          <Button
            id={PAYMENT_FOCUS_IDS.action}
            onClick={props.onPay}
            disabled={busy || waiting || pay.insecure || providerMissing}
            aria-busy={pay.phase === "pending"}
            {...(waiting ? { "aria-describedby": "order-payment-wait" } : {})}
          >
            {pay.phase === "pending" ? t("payment.opening") : payLabel}
          </Button>
        ) : null}
        {canContinue ? (
          <Button
            id={PAYMENT_FOCUS_IDS.action}
            onClick={() => props.onContinue(model.continueUrl as string, model.paymentId as string)}
            disabled={busy}
            {...(linkExpiry === null ? {} : { "aria-describedby": PAYMENT_LINK_EXPIRY_ID })}
          >
            {t("payment.continue")}
          </Button>
        ) : null}
        {action === "checkStatus" && paymentId !== null ? (
          <Button
            id={PAYMENT_FOCUS_IDS.action}
            variant="secondary"
            onClick={() => props.onCheckStatus(paymentId)}
            disabled={busy || waiting}
            {...(waiting ? { "aria-describedby": "order-payment-wait" } : {})}
          >
            {t("payment.checkStatus")}
          </Button>
        ) : null}
      </div>
      {linkExpiry === null ? null : (
        <p id={PAYMENT_LINK_EXPIRY_ID} className="text-sm text-muted-foreground">
          {linkExpiry}
        </p>
      )}
    </section>
  );
}
