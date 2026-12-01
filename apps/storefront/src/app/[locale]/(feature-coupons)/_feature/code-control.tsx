"use client";

import type { Cart } from "@fluxkit/api-client";
import { Button, Input, LiveRegion, type Translator } from "@fluxkit/ui";
import { useEffect, useId, useReducer, useRef, type KeyboardEvent, type Ref } from "react";
import { useCart } from "../../../../components/session-provider";
import type { FeatureControlProps } from "../../../../features/control-types";
import { APPLY_CODE, REMOVE_CODE } from "./coupon-api";
import {
  canApply,
  canRemove,
  codeControlReducer,
  initialCodeControlState,
  type CodeAction,
  type CodeControlState,
  type CodeError,
} from "./code-control-model";
import { runCodeAction } from "./code-control-run";

/** The text of a control error: its message and, for a 429, the wait (core `errors.retryAfter`). */
export function codeErrorText(t: Translator, error: CodeError): string {
  const message = t(error.messageKey);
  return error.retryAfterSeconds === null
    ? message
    : `${message} ${t.plural("errors.retryAfter", error.retryAfterSeconds)}`;
}

export interface CodeControlViewProps {
  t: Translator;
  /** Ids of the label, field, hint and error (unique per mount). */
  idBase: string;
  state: CodeControlState;
  cart: Cart | null;
  /** The page is busy (the checkout is being sent): nothing may start. */
  locked: boolean;
  inputRef?: Ref<HTMLInputElement>;
  onDraftChange(draft: string): void;
  onApply(): void;
  onRemove(): void;
  onRetry(): void;
}

/**
 * The promo code control, pure (static markup is tested): a labelled field with its own Apply button, the applied code with
 * Remove, an inline error and a polite live region. A group, not a form: at checkout it sits next to the checkout form and
 * Enter in the field applies the code (handled here), never submits anything else.
 */
export function CodeControlView({
  t,
  idBase,
  state,
  cart,
  locked,
  inputRef,
  onDraftChange,
  onApply,
  onRemove,
  onRetry,
}: CodeControlViewProps) {
  const labelId = `${idBase}-label`;
  const inputId = `${idBase}-input`;
  const hintId = `${idBase}-hint`;
  const errorId = `${idBase}-error`;
  const applied = cart?.discount?.code ?? null;
  const applyAllowed = canApply(state, cart, locked);
  const removeAllowed = canRemove(state, cart, locked);
  const errorText = state.error === null ? null : codeErrorText(t, state.error);
  const announcement =
    errorText ??
    (state.announcement === null
      ? ""
      : state.announcement.kind === "applied"
        ? t("features.coupons.announce.applied", { code: state.announcement.code })
        : t("features.coupons.announce.removed"));
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      aria-busy={state.busy !== null}
      data-feature-control="coupons"
      className="flex max-w-sm flex-col gap-2"
    >
      <label id={labelId} htmlFor={inputId} className="font-medium text-foreground">
        {t("features.coupons.label")}
      </label>
      {applied === null ? null : (
        <div className="flex items-center justify-between gap-3">
          <p className="text-foreground" data-applied-code={applied}>
            {t("features.coupons.applied", { code: applied })}
          </p>
          <Button
            variant="secondary"
            className="min-h-11"
            onClick={onRemove}
            disabled={!removeAllowed}
            aria-label={t("features.coupons.removeLabel", { code: applied })}
            aria-busy={state.busy === "remove"}
          >
            {state.busy === "remove"
              ? t("features.coupons.removing")
              : t("features.coupons.remove")}
          </Button>
        </div>
      )}
      <p id={hintId} className="text-sm text-muted-foreground">
        {t("features.coupons.hint")}
      </p>
      <div className="flex gap-2">
        <Input
          ref={inputRef}
          id={inputId}
          type="text"
          className="min-w-0 flex-1"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          enterKeyHint="done"
          value={state.draft}
          aria-describedby={errorText === null ? hintId : `${hintId} ${errorId}`}
          {...(errorText === null ? {} : { "aria-invalid": true })}
          onChange={(event) => onDraftChange(event.currentTarget.value)}
          onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key !== "Enter") return;
            // Never the page's form submit: Enter in this field applies the code.
            event.preventDefault();
            if (applyAllowed) onApply();
          }}
        />
        <Button
          variant="secondary"
          className="min-h-11 shrink-0"
          onClick={onApply}
          disabled={!applyAllowed}
          aria-busy={state.busy === "apply"}
        >
          {state.busy === "apply" ? t("features.coupons.applying") : t("features.coupons.apply")}
        </Button>
      </div>
      {errorText === null ? null : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p id={errorId} className="text-sm text-danger">
            {errorText}
          </p>
          {state.retry === null ? null : (
            <Button
              variant="ghost"
              className="min-h-11"
              onClick={onRetry}
              disabled={locked || state.busy !== null}
            >
              {t("features.coupons.retry")}
            </Button>
          )}
        </div>
      )}
      {/* In the page from the start (most screen readers announce only changes of a region that was already there). */}
      <LiveRegion visuallyHidden>{announcement}</LiveRegion>
    </div>
  );
}

/**
 * The promo code control of the cart and checkout mounts. The applied code and every amount come from the SHARED cart store;
 * a write goes through it (`writeExtension`), so its answer is numbered with the page's other cart requests and a slow one is
 * dropped. This component keeps only the typed text, the action in flight and its message.
 */
export function CodeControl({ mount, t, send, disabled, confirmEnabled }: FeatureControlProps) {
  const { state: cartState, store } = useCart();
  const [state, dispatch] = useReducer(codeControlReducer, initialCodeControlState);
  const inputRef = useRef<HTMLInputElement>(null);
  // A press arriving before React re-rendered the busy state must not send a second request.
  const inFlight = useRef(false);
  const idBase = `${mount.replace(".", "-")}-${useId().replace(/:/g, "")}`;

  // A 429's wait keeps its action disabled; the timer ends exactly that wait (a newer 429 starts its own).
  const wait = state.wait;
  useEffect(() => {
    if (wait === null) return undefined;
    const timer = setTimeout(() => dispatch({ type: "waitEnded", wait }), wait.seconds * 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  async function run(action: CodeAction): Promise<void> {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      await runCodeAction(action, {
        write: (sent) =>
          store.writeExtension((call) =>
            sent.kind === "apply"
              ? send<Cart>(APPLY_CODE, { body: { code: sent.code.trim() }, options: call })
              : send<Cart>(REMOVE_CODE, { options: call }),
          ),
        confirmEnabled,
        dispatch,
        focusField: () => inputRef.current?.focus(),
      });
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <CodeControlView
      t={t}
      idBase={idBase}
      state={state}
      cart={cartState.cart}
      locked={disabled}
      inputRef={inputRef}
      onDraftChange={(draft) => dispatch({ type: "edited", draft })}
      onApply={() => void run({ kind: "apply", code: state.draft })}
      onRemove={() => void run({ kind: "remove" })}
      onRetry={() => {
        if (state.retry !== null) void run(state.retry);
      }}
    />
  );
}
