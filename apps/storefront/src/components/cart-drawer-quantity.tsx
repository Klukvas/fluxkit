"use client";

import type { CartLine } from "@fluxkit/api-client";
import { Button, NumberRoll, type Translator } from "@fluxkit/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { lineLimitHint, quantityStepperMax } from "../lib/cart-model";
import { failureText } from "../lib/failure";
import { CartLineLimitHint } from "./cart-line-limit-hint";
import {
  createQuantityAutosave,
  idleAutosave,
  type QuantityAutosave,
  type SaveOutcome,
} from "../lib/quantity-autosave";

export interface DrawerQuantityProps {
  line: CartLine;
  disabled: boolean;
  t: Translator;
  onSetQuantity(id: string, quantity: number, final: boolean): Promise<SaveOutcome>;
  registerLine(id: string, autosave: QuantityAutosave): () => void;
}

const STEP_BUTTON_CLASSES = "min-w-11 aria-disabled:opacity-50 aria-disabled:hover:bg-background";

/** A display draft only: the shared autosave applies server answers and flushes even when the drawer closes. */
export function CartDrawerQuantity({
  line,
  disabled,
  t,
  onSetQuantity,
  registerLine,
}: DrawerQuantityProps) {
  const serverQuantity = useRef(line.quantity);
  serverQuantity.current = line.quantity;
  const [autosave, setAutosave] = useState<QuantityAutosave | null>(null);
  const state = useSyncExternalStore(
    (listener) => autosave?.subscribe(listener) ?? (() => {}),
    () => autosave?.getState() ?? idleAutosave,
    () => idleAutosave,
  );
  const { variantId } = line;
  useEffect(() => {
    const created = createQuantityAutosave({
      save: (quantity, final) => onSetQuantity(variantId, quantity, final),
      serverQuantity: () => serverQuantity.current,
    });
    setAutosave(created);
    const unregister = registerLine(variantId, created);
    return () => {
      unregister();
      created.dispose();
    };
  }, [variantId, onSetQuantity, registerLine]);
  const quantity = state.draft ?? line.quantity;
  const unavailable = disabled || autosave === null;
  const cannotDecrease = unavailable || quantity <= 1;
  const cannotIncrease = unavailable || quantity >= quantityStepperMax(line);
  const limitHint = lineLimitHint(line, quantity);
  // Its own id: the cart page may render the same line's hint while the drawer is open.
  const limitHintId = `drawer-line-${variantId}-limit`;
  return (
    <div aria-busy={state.pending} className="flex flex-col gap-1">
      <div
        role="group"
        aria-label={t("cart.line.quantity", { title: line.title })}
        aria-describedby={limitHint === null ? undefined : limitHintId}
        className="inline-flex items-center gap-2"
      >
        {/* `aria-disabled`, not `disabled` (review Q8a): the press that reaches a bound keeps the keyboard focus. */}
        <Button
          variant="secondary"
          className={STEP_BUTTON_CLASSES}
          aria-label={t("cart.line.decrease", { title: line.title })}
          aria-disabled={cannotDecrease}
          onClick={() => {
            if (!cannotDecrease) autosave?.change(quantity - 1);
          }}
        >
          <span aria-hidden="true">−</span>
        </Button>
        <NumberRoll value={quantity} className="min-w-8 text-center" />
        <Button
          variant="secondary"
          className={STEP_BUTTON_CLASSES}
          aria-label={t("cart.line.increase", { title: line.title })}
          aria-disabled={cannotIncrease}
          onClick={() => {
            if (!cannotIncrease) autosave?.change(quantity + 1);
          }}
        >
          <span aria-hidden="true">+</span>
        </Button>
      </div>
      <CartLineLimitHint id={limitHintId} limit={limitHint} t={t} />
      <span className="min-h-5 text-sm text-muted-foreground">
        {state.pending ? t("cart.line.saving") : ""}
      </span>
      {state.failure === null ? null : (
        <p role="alert" className="text-sm text-danger">
          {t("cart.line.saveFailed", { reason: failureText(t, state.failure) })}
        </p>
      )}
    </div>
  );
}
