import type { Cart } from "@fluxkit/api-client";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { hasPriceChange } from "../lib/cart-model";
import type { Failure } from "../lib/failure";
import { CONFIRM_ALERT_ID } from "./checkout-summary";

/**
 * While a cart change waits for the shopper's confirmation, the confirm alert is the one place that names it:
 * returns whether to hide the form error summary, focuses the alert once per failure as soon as it is mounted,
 * and clears that stale `cart_changed` failure once the confirmation is no longer awaited.
 */
export function useConfirmAlertFocus(
  failure: Failure | null,
  needsConfirmation: boolean,
  cart: Cart | null,
  setFailure: Dispatch<SetStateAction<Failure | null>>,
): boolean {
  const hideFormSummary =
    failure?.messageKey === "errors.cart_changed" &&
    cart !== null &&
    (needsConfirmation || hasPriceChange(cart));
  const [awaiting, setAwaiting] = useState<Failure | null>(null);
  const focused = useRef<Failure | null>(null);

  // Runs after every render on purpose: the alert can mount (after the delivery re-read; `block` is computed in
  // the view) without any input of this hook changing. Every state update below is guarded, so it settles.
  useEffect(() => {
    if (hideFormSummary) {
      if (awaiting !== failure) setAwaiting(failure);
      if (focused.current === failure) return;
      const alert = document.getElementById(CONFIRM_ALERT_ID);
      if (alert) {
        alert.scrollIntoView({ block: "center" });
        alert.focus({ preventScroll: true });
        focused.current = failure;
      }
    } else if (awaiting !== null) {
      setAwaiting(null);
      focused.current = null;
      setFailure((current) => (current === awaiting ? null : current));
    }
  });
  // Keep the summary out of the committed markup while the resolved failure is being cleared.
  return hideFormSummary || (failure !== null && failure === awaiting);
}
