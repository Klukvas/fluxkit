"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { useRouter } from "next/navigation";
import { cartPageHandlers } from "../lib/cart-handlers";
import { checkoutBlock, lineToFocusAfterRemoval } from "../lib/cart-model";
import { isFocusLost } from "../lib/focus-lost";
import { createAutosaveRegistry } from "../lib/quantity-autosave";
import { localizedHref } from "../lib/locale-path";
import { useCartDrawer } from "./cart-drawer-provider";
import { CartDrawerView } from "./cart-drawer-view";
import { CartUndoNotices, useCartUndoNotices } from "./cart-undo-notices";
import { useI18n } from "./i18n-provider";
import { useCart } from "./session-provider";

/** The shared cart and the cart page's save registry preserve pending edits across dismissal and navigation. */
export function CartDrawer({
  exponent,
  imageHosts,
}: {
  exponent: number;
  imageHosts: readonly string[];
}) {
  const { state, store } = useCart();
  const { locale, t } = useI18n();
  const drawer = useCartDrawer();
  const router = useRouter();
  const { notices, push, dismiss } = useCartUndoNotices();
  const registry = useMemo(() => createAutosaveRegistry(), []);
  const handlers = useMemo(
    () => cartPageHandlers(store, t, push, registry),
    [store, t, push, registry],
  );
  const [leaving, setLeaving] = useState(false);
  const navigationAttempt = useRef(0);
  const cancelNavigation = useCallback(() => {
    navigationAttempt.current += 1;
    setLeaving(false);
    void registry.settled();
  }, [registry]);
  useEffect(() => {
    if (!drawer.isOpen) cancelNavigation();
    return cancelNavigation;
  }, [drawer.isOpen, cancelNavigation]);
  // A removal pressed here drops the focus with its line: it goes on from the line that took its place, else to the
  // drawer's own first focus (its close button) once the cart is empty (review Q8b).
  const localRemovals = useRef(new Set<string>());
  const previousCart = useRef(state.cart);
  useLayoutEffect(() => {
    const before = previousCart.current;
    const after = state.cart;
    previousCart.current = after;
    if (after === null) {
      localRemovals.current.clear();
      return;
    }
    const beforeIds = before?.lines.map((line) => line.variantId) ?? [];
    const afterIds = after.lines.map((line) => line.variantId);
    const remaining = new Set(afterIds);
    let removedHere: string | null = null;
    for (const variantId of beforeIds) {
      if (!remaining.has(variantId) && localRemovals.current.delete(variantId)) {
        removedHere = variantId;
      }
    }
    // The status region is there in every state of the drawer, the emptied one included.
    const dialog = document.querySelector("[data-cart-drawer-status]")?.closest("dialog") ?? null;
    if (removedHere === null || dialog === null || !isFocusLost(dialog)) return;
    const next = lineToFocusAfterRemoval(beforeIds, afterIds, removedHere);
    const target =
      next === null
        ? dialog.querySelector<HTMLElement>("[data-autofocus]")
        : dialog.querySelector<HTMLElement>(`[data-cart-undo-line="${CSS.escape(next)}"]`);
    target?.focus();
  }, [state.cart]);
  function close() {
    cancelNavigation();
    drawer.close();
  }
  async function navigateWhenSaved(target: "/cart" | "/checkout") {
    const attempt = ++navigationAttempt.current;
    setLeaving(true);
    try {
      const saved = await registry.settled();
      if (attempt !== navigationAttempt.current) return;
      const cart = store.getState().cart;
      if (saved && (target === "/cart" || (cart !== null && checkoutBlock(cart) === null))) {
        drawer.close();
        router.push(localizedHref(locale, target));
      }
    } finally {
      if (attempt === navigationAttempt.current) setLeaving(false);
    }
  }
  function navigate(event: MouseEvent<HTMLAnchorElement>, target: "/cart" | "/checkout") {
    if (registry.pending() || leaving) {
      event.preventDefault();
      if (!leaving) void navigateWhenSaved(target);
    } else close();
  }
  return (
    <CartDrawerView
      state={state}
      open={drawer.isOpen}
      opener={drawer.opener}
      onClose={close}
      t={t}
      locale={locale}
      exponent={exponent}
      imageHosts={imageHosts}
      {...handlers}
      onRemove={(variantId) => {
        if (store.getState().removing.includes(variantId)) return;
        localRemovals.current.add(variantId);
        void handlers.onRemove(variantId).then((removed) => {
          if (!removed) localRemovals.current.delete(variantId);
        });
      }}
      undoNotices={
        <CartUndoNotices
          notices={notices}
          dismiss={dismiss}
          store={store}
          t={t}
          placement="drawer"
        />
      }
      registerLine={registry.register}
      leaving={leaving}
      onViewCart={(event) => navigate(event, "/cart")}
      onCheckout={(event) => navigate(event, "/checkout")}
    />
  );
}
