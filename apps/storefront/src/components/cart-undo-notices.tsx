import { Button, Toast, VisuallyHidden, type Translator } from "@fluxkit/ui";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { CartUndoNotice } from "../lib/cart-handlers";
import type { CartStore } from "../lib/cart-store";
import { TOAST_LIFETIME_MS } from "./toast-provider";

type NoticeEntry = CartUndoNotice & { id: number };

export function useCartUndoNotices() {
  const [notices, setNotices] = useState<readonly NoticeEntry[]>([]);
  const sequence = useRef(0);
  const push = useCallback((notice: CartUndoNotice) => {
    const id = ++sequence.current;
    // Each removal owns a timer. The shared toast cap would cut earlier actions short.
    setNotices((items) => [...items, { ...notice, id }]);
  }, []);
  const dismiss = useCallback((id: number) => {
    setNotices((items) => items.filter((item) => item.id !== id));
  }, []);
  return { notices, push, dismiss };
}

interface RestoreFocus {
  scope: HTMLElement;
  fallback: HTMLElement;
  variantId: string;
}

function positionPageNotices(stack: HTMLDivElement) {
  const page = stack.closest("[data-cart-page]");
  const header = document.querySelector(".fk-site-header");
  const list = stack.querySelector("ul");
  if (!page || !header || !list) return;
  let bar: Element | null = null;
  let frame: number | null = null;
  const observer = new ResizeObserver(schedule);
  function schedule() {
    if (frame === null) frame = requestAnimationFrame(measure);
  }
  const measure = () => {
    frame = null;
    const checkout = page.querySelector("[data-cart-checkout-bar]");
    if (bar !== checkout) {
      if (bar) observer.unobserve(bar);
      if (checkout) observer.observe(checkout, { box: "border-box" });
      bar = checkout;
    }
    const headerHeight = header.getBoundingClientRect().height;
    const viewport = window.innerHeight;
    const rect = bar?.getBoundingClientRect();
    let top = headerHeight;
    let bottom = 0;
    if (rect && rect.bottom > headerHeight && rect.top < viewport) {
      const above = Math.max(0, rect.top - headerHeight);
      const below = viewport - rect.bottom;
      // When the whole stack won't fit above the bar, use the larger space if it has moved up.
      if (above < list.scrollHeight && below > above) top = rect.bottom;
      else bottom = viewport - Math.max(headerHeight, rect.top);
    }
    stack.style.setProperty("--cart-undo-header-height", `${headerHeight}px`);
    stack.style.setProperty("--cart-undo-phone-top", `${top}px`);
    stack.style.setProperty("--cart-undo-phone-bottom", `${bottom}px`);
  };
  measure();
  for (const element of [header, page, ...list.children]) {
    observer.observe(element, { box: "border-box" });
  }
  window.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", schedule);
  return () => {
    window.removeEventListener("scroll", schedule);
    window.removeEventListener("resize", schedule);
    observer.disconnect();
    if (frame !== null) cancelAnimationFrame(frame);
  };
}

export function CartUndoNotices({
  notices,
  dismiss,
  store,
  t,
  placement,
}: {
  notices: readonly NoticeEntry[];
  dismiss(id: number): void;
  store: CartStore;
  t: Translator;
  placement: "page" | "drawer";
}) {
  const [focus, setFocus] = useState<RestoreFocus | null>(null);
  const lastUndo = useRef<number | null>(null);
  const stack = useRef<HTMLDivElement>(null);
  const focusTarget = useCallback(() => {
    const scope = stack.current?.closest<HTMLElement>("dialog, main");
    const fallback = scope?.querySelector<HTMLElement>(
      placement === "drawer" ? "[data-autofocus]" : "h1[tabindex='-1']",
    );
    return { scope, fallback };
  }, [placement]);
  const dismissNotice = useCallback(
    (id: number) => {
      const focused = document.activeElement;
      if (
        stack.current?.contains(focused) &&
        focused?.closest("li")?.querySelector(`[data-cart-notice="${id}"]`)
      ) {
        focusTarget().fallback?.focus({ preventScroll: true });
      }
      dismiss(id);
    },
    [dismiss, focusTarget],
  );

  useLayoutEffect(() => {
    function dismissInvalid() {
      for (const notice of notices) {
        if (notice.tone === "neutral" && !notice.isValid()) dismissNotice(notice.id);
      }
    }
    if (notices.length === 0) return;
    dismissInvalid();
    return store.subscribe(dismissInvalid);
  }, [store, notices, dismissNotice]);

  useLayoutEffect(() => {
    const node = stack.current;
    if (placement === "page" && node && notices.length > 0) return positionPageNotices(node);
  }, [placement, notices]);
  useLayoutEffect(() => {
    if (focus === null || document.activeElement !== focus.fallback) return;
    // The title link exists even when changed stock makes the quantity control unavailable.
    focus.scope
      .querySelector<HTMLAnchorElement>(`[data-cart-undo-line="${CSS.escape(focus.variantId)}"]`)
      ?.focus();
  }, [focus]);

  async function undo(notice: NoticeEntry & { tone: "neutral" }) {
    if (lastUndo.current === notice.id) return;
    lastUndo.current = notice.id;
    const { scope, fallback } = focusTarget();
    // Keep focus on the same surface while the button disappears and the server restores the line.
    fallback?.focus({ preventScroll: true });
    dismiss(notice.id);
    if ((await notice.restore()) && lastUndo.current === notice.id && scope && fallback) {
      setFocus({ scope, fallback, variantId: notice.variantId });
    }
  }

  const undoLabel = t("cart.toast.undo");
  const actionName = (name: string) => t("cart.toast.undoNamed", { name });
  return (
    <div
      ref={stack}
      className={
        placement === "drawer"
          ? "pointer-events-none sticky top-0 z-10"
          : "pointer-events-none fixed inset-x-0 bottom-0 top-[var(--cart-undo-header-height,env(safe-area-inset-top))] z-20 flex flex-col justify-end sm:start-auto sm:w-full sm:max-w-md max-md:top-[var(--cart-undo-phone-top,env(safe-area-inset-top))] max-md:bottom-[var(--cart-undo-phone-bottom,0px)]"
      }
    >
      {/* The cart's existing live region gives the removal and new totals. Only announce the
          available action here, so assistive tech does not hear the same removal twice. */}
      <VisuallyHidden role="status" aria-atomic="false" aria-relevant="additions">
        {notices.map((notice) => (
          <span key={notice.id}>
            {notice.tone === "neutral" ? actionName(notice.name) : notice.message}
          </span>
        ))}
      </VisuallyHidden>
      <ul
        className={`pointer-events-auto flex flex-col gap-3 overflow-y-auto empty:hidden [&>li]:shrink-0 ${
          placement === "page"
            ? "fk-toast-list max-h-full py-4 pr-[max(calc(var(--fk-space-unit)*4),env(safe-area-inset-right))] pl-[max(calc(var(--fk-space-unit)*4),env(safe-area-inset-left))]"
            : "max-h-[50dvh]"
        }`}
      >
        {notices.toReversed().map((notice) => (
          <Toast
            key={notice.id}
            tone={notice.tone}
            message={
              <span data-cart-notice={notice.id}>
                {notice.tone === "neutral" ? (
                  <>
                    <span>{t("cart.toast.removed")}</span>
                    <span className="block wrap-anywhere text-sm text-muted-foreground">
                      {notice.name}
                    </span>
                  </>
                ) : (
                  notice.message
                )}
              </span>
            }
            action={
              notice.tone === "neutral" ? (
                <Button
                  variant="ghost"
                  aria-label={actionName(notice.name)}
                  onClick={() => {
                    void undo(notice);
                  }}
                >
                  {undoLabel}
                </Button>
              ) : null
            }
            lifetime={TOAST_LIFETIME_MS}
            dismissLabel={t("cart.toast.dismiss")}
            onDismiss={() => dismissNotice(notice.id)}
          />
        ))}
      </ul>
    </div>
  );
}
