import { Alert, Button, type Translator } from "@fluxkit/ui";
import { useEffect, useRef, useState, useSyncExternalStore, type Ref } from "react";
import { failureText } from "../lib/failure";
import {
  createMethodChangeStore,
  initialMethodChangeState,
  type MethodChangeSource,
  type MethodChangeState,
} from "../lib/payment-method-change";
import { paymentMethodKey } from "../lib/payment-method-name";
import { PaymentMethodRadios } from "./payment-method-choice";

/** Conflict warnings are polite live messages; their wrapper receives focus even when switching becomes unavailable. */
export function OrderMethodChangeMessage({
  t,
  state,
  messageRef,
}: {
  t: Translator;
  state: MethodChangeState;
  messageRef: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={messageRef}
      tabIndex={-1}
      className="rounded-control outline-offset-2 focus:outline-2 focus:outline-ring"
    >
      {state.messageKey === null ? null : <Alert variant="warning">{t(state.messageKey)}</Alert>}
      {state.failure === null ? null : (
        <Alert variant="danger">{failureText(t, state.failure)}</Alert>
      )}
    </div>
  );
}

export function OrderMethodChange({
  t,
  current,
  codes,
  source,
  onChanged,
  onSignedOut,
  busy,
  canChange,
  onPending,
}: {
  t: Translator;
  current: string;
  codes: readonly string[];
  source: MethodChangeSource;
  onChanged: () => void | Promise<void>;
  onPending: (pending: boolean) => void;
  onSignedOut?: (() => void) | undefined;
  busy: boolean;
  canChange: boolean;
}) {
  const callbacks = useRef({ source, onChanged, onSignedOut });
  callbacks.current = { source, onChanged, onSignedOut };
  const [store] = useState(() =>
    createMethodChangeStore(
      (body) => callbacks.current.source(body),
      () => callbacks.current.onChanged(),
      () => callbacks.current.onSignedOut?.(),
    ),
  );
  const state = useSyncExternalStore(
    store.subscribe,
    store.getState,
    () => initialMethodChangeState,
  );
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const message = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (state.messageKey !== null || state.failure !== null) message.current?.focus();
  }, [state]);
  const target =
    codes.length === 1
      ? (codes[0] ?? null)
      : selected !== null && codes.includes(selected)
        ? selected
        : null;
  return (
    <div className="flex flex-col items-start gap-2">
      {canChange ? (
        <Button
          ref={trigger}
          type="button"
          variant="secondary"
          aria-expanded={open}
          disabled={busy || state.pending}
          onClick={() => {
            setSelected(null);
            setOpen(!open);
          }}
        >
          {t("payment.method.change")}
        </Button>
      ) : null}
      <OrderMethodChangeMessage t={t} state={state} messageRef={message} />
      {open && canChange ? (
        <div className="flex flex-col items-start gap-2" aria-busy={state.pending}>
          {codes.length === 0 ? (
            <p>{t("payment.method.unavailable")}</p>
          ) : codes.length === 1 ? (
            <p>{t(paymentMethodKey(codes[0] as string))}</p>
          ) : (
            <PaymentMethodRadios
              t={t}
              codes={codes}
              selected={selected}
              onSelect={setSelected}
              disabled={busy || state.pending}
              name="order-method-change"
            />
          )}
          <Button
            type="button"
            disabled={target === null || busy || state.pending}
            onClick={() => {
              if (target === null) return;
              onPending(true);
              void store
                .change(target, current)
                .then((changed) => {
                  setSelected(null);
                  if (changed) {
                    setOpen(false);
                    trigger.current?.focus();
                  }
                })
                .finally(() => onPending(false));
            }}
          >
            {t(state.pending ? "payment.method.saving" : "payment.method.select")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
