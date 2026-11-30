import { Alert, Button, Skeleton, textStyles, type Translator } from "@fluxkit/ui";
import type { PaymentMethodsState } from "../lib/payment-methods-store";
import { paymentMethodKey } from "../lib/payment-method-name";

export const PAYMENT_METHOD_ERROR_ID = "checkout-payment-error";

/** Native radios keep Tab/arrow-key behavior. State and API admission live outside this control. */
export function PaymentMethodRadios({
  t,
  codes,
  selected,
  onSelect,
  disabled = false,
  name = "payment-method",
}: {
  t: Translator;
  codes: readonly string[];
  selected: string | null;
  onSelect: (code: string) => void;
  disabled?: boolean;
  name?: string;
}) {
  return (
    <fieldset disabled={disabled} className="flex flex-col gap-2">
      <legend className={textStyles.itemTitle}>{t("payment.method.required")}</legend>
      {codes.map((code) => (
        <label key={code} className="flex min-h-11 items-center gap-2 text-foreground">
          <input
            type="radio"
            name={name}
            value={code}
            checked={selected === code}
            required
            onChange={() => onSelect(code)}
          />
          <span>{t(paymentMethodKey(code))}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function CheckoutPaymentView({
  t,
  state,
  contextReady,
  onSelect,
  onRetry,
}: {
  t: Translator;
  state: PaymentMethodsState;
  contextReady: boolean;
  onSelect: (code: string) => void;
  onRetry: () => void;
}) {
  const answer = state.answer;
  const codes = answer?.methods.map((method) => method.code) ?? [];
  return (
    <section
      aria-labelledby="checkout-payment-heading"
      className="flex flex-col gap-2"
      aria-busy={state.pending}
    >
      <h2 id="checkout-payment-heading" className={textStyles.sectionTitle}>
        {t("checkout.payment.title")}
      </h2>
      <div
        id={PAYMENT_METHOD_ERROR_ID}
        tabIndex={-1}
        className="rounded-control outline-offset-2 focus:outline-2 focus:outline-ring"
      >
        {state.messageKey === null ? null : <Alert variant="warning">{t(state.messageKey)}</Alert>}
      </div>
      {!contextReady ? (
        <p>{t("checkout.payment.completeDelivery")}</p>
      ) : state.pending || (answer === null && state.failure === null) ? (
        <div role="status" className="flex flex-col gap-2">
          <p>{t("payment.method.loading")}</p>
          <Skeleton className="h-12 w-full" />
        </div>
      ) : state.failure !== null ? (
        <Alert variant="danger">
          <p>{t("payment.method.loadError")}</p>
          <Button type="button" onClick={onRetry}>
            {t("payment.method.retry")}
          </Button>
        </Alert>
      ) : answer?.manualFallback ? (
        <p className="text-foreground">{t("checkout.payment.note")}</p>
      ) : codes.length === 0 ? (
        <Alert variant="warning">{t("payment.method.unavailable")}</Alert>
      ) : (
        <>
          {codes.length === 1 ? (
            <>
              <p>{t(paymentMethodKey(codes[0] as string))}</p>
              <p className="text-muted-foreground">
                {t(state.selected === null ? "payment.method.required" : "checkout.payment.single")}
              </p>
              {state.selected === null ? (
                <Button type="button" onClick={() => onSelect(codes[0] as string)}>
                  {t("payment.method.select")}
                </Button>
              ) : null}
            </>
          ) : (
            <PaymentMethodRadios
              t={t}
              codes={codes}
              selected={state.selected}
              onSelect={onSelect}
            />
          )}
          <p className="text-foreground">{t("checkout.payment.noteOnline")}</p>
        </>
      )}
    </section>
  );
}
