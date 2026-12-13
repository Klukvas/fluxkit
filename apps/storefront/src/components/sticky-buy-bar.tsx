"use client";

import { ActionButton } from "@fluxkit/ui";
import { useEffect, useState, type RefObject } from "react";

export interface ViewState {
  inView: boolean;
  /** The element is out of view above the viewport's top edge (the shopper scrolled past it). */
  above: boolean;
}

/**
 * Whether an element is in the viewport and, when it is not, whether it lies above it (IntersectionObserver), `null` until
 * the first observation. `selector` finds the element in the document instead of a ref (the site footer, outside the
 * island). Without `IntersectionObserver` it stays `null`, so whatever depends on it stays in its safe state (the buy bar
 * hidden).
 */
export function useViewState(
  target: RefObject<Element | null> | string,
  enabled = true,
): ViewState | null {
  const [state, setState] = useState<ViewState | null>(null);
  useEffect(() => {
    if (!enabled || typeof IntersectionObserver === "undefined") return;
    const element = typeof target === "string" ? document.querySelector(target) : target.current;
    if (element === null) {
      setState({ inView: false, above: false });
      return;
    }
    // `above` cannot come from the first observer's rectangle: a jump from below the screen to above it (one wheel, an anchor,
    // scroll restoration) keeps `isIntersecting` false, so that observer is silent. A second observer whose root reaches far
    // below the screen does flip on such a jump: outside both roots means the element is above the screen.
    let inView: boolean | null = null;
    let belowOrIn: boolean | null = null;
    const publish = () => {
      if (inView === null || belowOrIn === null) return;
      setState({ inView, above: !inView && !belowOrIn });
    };
    const lastEntry = (entries: IntersectionObserverEntry[]) => entries[entries.length - 1];
    const viewObserver = new IntersectionObserver((entries) => {
      inView = lastEntry(entries)?.isIntersecting ?? inView;
      publish();
    });
    const extendedObserver = new IntersectionObserver(
      (entries) => {
        belowOrIn = lastEntry(entries)?.isIntersecting ?? belowOrIn;
        publish();
      },
      { rootMargin: "0px 0px 1000000px 0px" },
    );
    viewObserver.observe(element);
    extendedObserver.observe(element);
    return () => {
      viewObserver.disconnect();
      extendedObserver.disconnect();
    };
  }, [target, enabled]);
  return state;
}

/** Whether an element is in the viewport, `null` until the first observation (see `useViewState`). */
export function useInView(
  target: RefObject<Element | null> | string,
  enabled = true,
): boolean | null {
  return useViewState(target, enabled)?.inView ?? null;
}

/** Whether `query` matches (`matchMedia`), `false` on the server and before the first effect (so hydration matches). */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return matches;
}

/** Below Tailwind's `md`: the widths where the product page shows the buy bar. */
export const PHONE_QUERY = "(max-width: 47.99rem)";

export interface StickyBuyBarProps {
  visible: boolean;
  price: string | null;
  /** The chosen values ("Black, S"), or the reason the button is off (the line limit, out of stock). */
  note: string;
  quantity: number;
  min: number;
  max: number;
  canAdd: boolean;
  /** The add cannot happen now (sold out, nothing more fits): the dashed "unavailable" look (colour review C1). */
  unavailable?: boolean;
  /** `danger` while the note is a failed add (review Q7): the inline alert is off screen while the bar shows. */
  noteTone?: "muted" | "danger";
  addLabel: string;
  decreaseLabel: string;
  increaseLabel: string;
  onQuantity: (quantity: number) => void;
  state?: "idle" | "loading" | "done";
  loadingLabel?: string;
  doneLabel?: string;
  onAdd: (opener: HTMLButtonElement) => void;
}

const stepButton =
  "inline-flex size-11 items-center justify-center rounded-control border-2 border-foreground bg-background text-foreground disabled:opacity-50";

/**
 * The product page's buy bar on phones (review D-02): fixed to the bottom below `md`, shown only while the inline "Add to
 * cart" is out of view (`buyBarShown`). It is a pointer shortcut, like the filters' floating Apply (PR 211): hidden from
 * assistive technology and out of the tab order, because the inline form stays the one control for keyboards and screen
 * readers (focusing it scrolls it into view, which hides the bar). Its buttons act on the same state and submit the same
 * form, so every rule of the inline block (stock, line limit, pending) holds here too. Fixed, so it never moves the page.
 */
export function StickyBuyBar(props: StickyBuyBarProps) {
  return (
    <div
      aria-hidden="true"
      data-testid="buy-bar"
      // `fk-sticky-bottom` while shown: the page's scroll padding then keeps a focused control above the bar (WCAG 2.4.11,
      // `globals.css`).
      className={`fk-bottom-bar fixed inset-x-0 bottom-0 z-20 border-t border-border bg-background px-4 pt-3 shadow-overlay motion-safe:transition-transform md:hidden ${
        props.visible ? "fk-sticky-bottom translate-y-0" : "invisible translate-y-full"
      }`}
    >
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          {props.price === null ? null : (
            <span className="font-semibold whitespace-nowrap text-foreground tabular-nums">
              {props.price}
            </span>
          )}
          {props.noteTone === "danger" ? (
            <span className="line-clamp-2 text-sm text-danger">{props.note}</span>
          ) : (
            <span className="truncate text-sm text-muted-foreground">{props.note}</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            tabIndex={-1}
            aria-label={props.decreaseLabel}
            className={stepButton}
            disabled={!props.canAdd || props.quantity <= props.min}
            onClick={() => props.onQuantity(props.quantity - 1)}
          >
            &minus;
          </button>
          <span className="min-w-8 text-center text-foreground tabular-nums">{props.quantity}</span>
          <button
            type="button"
            tabIndex={-1}
            aria-label={props.increaseLabel}
            className={stepButton}
            disabled={!props.canAdd || props.quantity >= props.max}
            onClick={() => props.onQuantity(props.quantity + 1)}
          >
            +
          </button>
        </div>
      </div>
      <ActionButton
        type="button"
        tabIndex={-1}
        state={props.state ?? "idle"}
        idleLabel={props.addLabel}
        loadingLabel={props.loadingLabel ?? props.addLabel}
        doneLabel={props.doneLabel ?? props.addLabel}
        unavailable={props.unavailable ?? false}
        aria-disabled={!props.canAdd}
        onClick={(event) => {
          if (!props.canAdd) {
            event.preventDefault();
            return;
          }
          props.onAdd(event.currentTarget);
        }}
        // The look comes from `Button` (primary, or unavailable); only busy fades (colour review C1).
        className="mt-2 min-h-12 w-full aria-busy:opacity-50 aria-busy:hover:bg-primary"
      />
    </div>
  );
}
