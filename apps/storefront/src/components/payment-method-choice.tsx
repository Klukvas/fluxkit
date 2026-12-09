import { Alert, Button, Skeleton, textStyles, type Translator } from "@fluxkit/ui";
import type { PaymentMethodsState } from "../lib/payment-methods-store";
import { codIneligibleHintKey } from "../lib/cash-on-delivery";
import { paymentMethodKey } from "../lib/payment-method-name";
import { optionCard, optionCardFrame, optionRadio } from "./styles";

export const PAYMENT_METHOD_ERROR_ID = "checkout-payment-error";

/**
 * Native radios keep Tab/arrow-key behavior. State and API admission live outside this control. A method with a note (the
 * COD fee) gets it under its name, tied to the radio with `aria-describedby` so a screen reader reads it with the choice.
 */
export function PaymentMethodRadios({
  t,
  codes,
  selected,
  onSelect,
  disabled = false,
  name = "payment-method",
  notes = {},
}: {
  t: Translator;
  codes: readonly string[];
  selected: string | null;
  onSelect: (code: string) => void;
  disabled?: boolean;
  name?: string;
  /** Translated notes by method code. */
  notes?: Readonly<Record<string, string>>;
}) {
  return (
    <fieldset disabled={disabled} className="flex flex-col gap-2">
      <legend className={textStyles.itemTitle}>{t("payment.method.required")}</legend>
      {codes.map((code) => {
        const note = notes[code];
        const noteId = `${name}-${code}-note`;
        // The card holds the note too, so the chosen method's card frames its note (UX plan 2026-12-09, lane D, Q16).
        const radio = (
          <label
            key={code}
            className={
              note === undefined
                ? `${optionCard} min-h-11 items-center text-foreground`
                : "flex cursor-pointer items-center gap-3 text-foreground"
            }
          >
            <input
              type="radio"
              name={name}
              value={code}
              checked={selected === code}
              required
              onChange={() => onSelect(code)}
              {...(note === undefined ? {} : { "aria-describedby": noteId })}
              className={optionRadio}
            />
            <span>{t(paymentMethodKey(code))}</span>
          </label>
        );
        // The note stays outside the label: inside it, it would also become part of the radio's name and be read twice.
        return note === undefined ? (
          radio
        ) : (
          // Only the label row selects (the note stays out of the radio's name), so the frame has no pointer of its own.
          <div key={code} className={`${optionCardFrame} min-h-11 flex-col`}>
            {radio}
            <span id={noteId} className="ps-8 text-sm text-muted-foreground">
              {note}
            </span>
          </div>
        );
      })}
    </fieldset>
  );
}

/**
 * The note under the choice: card wording only while every offered method, or the chosen one, is online; the COD wording
 * once COD is chosen; nothing while a mixed list waits for a choice (neither promise would be true yet).
 */
export function paymentNoteKey(
  methods: readonly { code: string; kind: string }[],
  selected: string | null,
): string | null {
  const chosen = methods.find((method) => method.code === selected);
  if (chosen !== undefined) {
    return chosen.kind === "cod" ? "checkout.payment.noteCod" : "checkout.payment.noteOnline";
  }
  return methods.every((method) => method.kind === "online") ? "checkout.payment.noteOnline" : null;
}

export function CheckoutPaymentView({
  t,
  state,
  contextReady,
  onSelect,
  onRetry,
  inSection = false,
}: {
  t: Translator;
  state: PaymentMethodsState;
  contextReady: boolean;
  inSection?: boolean;
  onSelect: (code: string) => void;
  onRetry: () => void;
}) {
  const Element = inSection ? "div" : "section";
  const answer = state.answer;
  const methods = answer?.methods ?? [];
  const codes = methods.map((method) => method.code);
  const notes: Record<string, string> = Object.fromEntries(
    methods
      .filter((method) => method.kind === "cod")
      .map((method) => [method.code, t("payment.cod.feeNote")]),
  );
  // The reason COD is not offered for this order; it steps aside when the alert above already says the same.
  const codHintKey = codIneligibleHintKey(answer);
  const codHint = codHintKey === null || codHintKey === state.messageKey ? null : t(codHintKey);
  const noteKey = paymentNoteKey(methods, state.selected);
  return (
    <Element
      aria-labelledby={inSection ? undefined : "checkout-payment-heading"}
      className="flex flex-col gap-2"
      aria-busy={state.pending}
    >
      {inSection ? null : (
        <h2 id="checkout-payment-heading" className={textStyles.sectionTitle}>
          {t("checkout.payment.title")}
        </h2>
      )}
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
          {/* Shaped like the answer: two 44 px option rows and a note line. */}
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-4 w-2/3" />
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
        state.messageKey !== null && codHintKey === state.messageKey ? null : (
          <Alert variant="warning">{codHint ?? t("payment.method.unavailable")}</Alert>
        )
      ) : (
        <>
          {codes.length === 1 ? (
            <>
              <p>{t(paymentMethodKey(codes[0] as string))}</p>
              {notes[codes[0] as string] === undefined ? null : (
                <p className="text-sm text-muted-foreground">{notes[codes[0] as string]}</p>
              )}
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
              notes={notes}
            />
          )}
          {codHint === null ? null : <p className="text-sm text-muted-foreground">{codHint}</p>}
          {noteKey === null ? null : <p className="text-foreground">{t(noteKey)}</p>}
        </>
      )}
    </Element>
  );
}
