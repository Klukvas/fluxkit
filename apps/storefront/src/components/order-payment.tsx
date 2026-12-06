"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { sessionAttemptStorage, webAttemptCrypto } from "../lib/checkout-attempt";
import { createPaymentAttemptManager, type PaymentAttemptManager } from "../lib/payment-attempt";
import { shouldAutostartPayment, takePaymentAutostart } from "../lib/payment-autostart";
import { selectedPaymentProvider, type PaymentSectionModel } from "../lib/payment-model";
import { goToProvider } from "../lib/payment-redirect";
import { paymentReturnHref } from "../lib/payment-return";
import {
  initialPayState,
  payFocusTarget,
  createPayStore,
  type PaySource,
  type PayState,
  type PayStore,
} from "../lib/payment-store";
import type { MethodChangeSource } from "../lib/payment-method-change";
import { OrderMethodChange } from "./order-method-change";
import { useI18n } from "./i18n-provider";
import { PAYMENT_FOCUS_IDS, PaymentSectionView } from "./payment-section";

/** The epoch milliseconds, ticking every second while a wait is running (and not at all otherwise). */
function useNow(until: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until === null) return;
    setNow(Date.now());
    const id = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= until) window.clearInterval(id);
    }, 1000);
    return () => window.clearInterval(id);
  }, [until]);
  return now;
}

/** Moves the focus to the message when a start was refused (`payFocusTarget`); the message is also announced. */
function usePayFocus(state: PayState): void {
  const previous = useRef(state);
  useEffect(() => {
    const target = payFocusTarget(previous.current, state);
    previous.current = state;
    if (target !== null) document.getElementById(PAYMENT_FOCUS_IDS[target])?.focus();
  }, [state]);
}

/**
 * The payment section of one order page (guest or customer). `makeSource` builds the guest or account twin for the
 * shopper's provider choice (`payment-store.ts`); the page re-reads the order through `onOrderChanged` when a start shows
 * the order moved on. The store keeps its state across renders; the browser parts (`sessionStorage`, the navigation) are
 * made here, in the browser only. The page renders this only when `paymentSection` found something to show.
 */
export function OrderPayment({
  model,
  orderExpiresAt,
  makeSource,
  changeSource,
  onOrderChanged,
  onSignedOut,
}: {
  model: PaymentSectionModel;
  orderExpiresAt: string;
  makeSource: (provider: string | null) => PaySource;
  changeSource?: MethodChangeSource;
  onOrderChanged: () => void | Promise<void>;
  onSignedOut?: () => void;
}) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const [methodPending, setMethodPending] = useState(false);
  const [chosenProvider, setChosenProvider] = useState<string | null>(null);
  const provider = model.paymentMethod ?? selectedPaymentProvider(model.providers, chosenProvider);
  const [payment, setPayment] = useState<{
    store: PayStore;
    orderNumber: string;
  } | null>(null);
  const store = payment?.store ?? null;
  const checkedAutostart = useRef(false);
  const callbacks = useRef({ onOrderChanged, onSignedOut, makeSource });
  callbacks.current = { onOrderChanged, onSignedOut, makeSource };

  useEffect(() => {
    // Drop a stale choice when the order's provider list changes (config reload).
    if (chosenProvider !== null && !model.providers.includes(chosenProvider)) {
      setChosenProvider(null);
    }
  }, [chosenProvider, model.providers]);

  useEffect(() => {
    // Rebuild only when the shopper's provider choice changes. `makeSource` is read from a ref so an unstable
    // parent callback (or an order re-read after a refused start) cannot wipe the pay outcome and focus target.
    const original = callbacks.current.makeSource(model.paymentMethod == null ? provider : null);
    const source = { ...original, identity: { ...original.identity, provider } };
    const storage = sessionAttemptStorage(() => window.sessionStorage);
    let manager: PaymentAttemptManager | null = null;
    let active = true;
    const makeStore = () =>
      createPayStore({
        source,
        // Made on the first use: Web Crypto exists only in a secure context, and the store reports its absence.
        attempts: () => {
          manager ??= createPaymentAttemptManager({
            storage,
            crypto: webAttemptCrypto(globalThis.crypto),
          });
          return manager;
        },
        returnStorage: storage,
        navigate: (url) => active && goToProvider(window, url),
        onOrderChanged: () => callbacks.current.onOrderChanged(),
        onSignedOut: () => callbacks.current.onSignedOut?.(),
      });
    let activeStore = makeStore();
    const publish = () =>
      setPayment({ store: activeStore, orderNumber: source.identity.orderNumber });
    publish();

    // Back may restore the old document, including its redirecting state, instead of mounting a fresh order page.
    const refreshOnReturn = async (event: PageTransitionEvent) => {
      if (!event.persisted || activeStore.getState().phase !== "redirecting") return;
      await callbacks.current.onOrderChanged();
      if (!active) return;
      activeStore = makeStore();
      publish();
    };
    const onPageShow = (event: PageTransitionEvent) => void refreshOnReturn(event);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      active = false;
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [provider, model.paymentMethod]);

  const state = useSyncExternalStore(
    (listener) => store?.subscribe(listener) ?? (() => {}),
    () => store?.getState() ?? initialPayState,
    () => initialPayState,
  );
  const now = useNow(state.waitUntil);
  usePayFocus(state);

  useEffect(() => {
    if (payment === null || checkedAutostart.current) return;
    checkedAutostart.current = true;
    if (takePaymentAutostart(payment.orderNumber, Date.now()) && shouldAutostartPayment(model)) {
      void payment.store.pay();
    }
  }, [payment, model]);

  return (
    <div className="flex flex-col gap-3">
      <PaymentSectionView
        disabled={methodPending}
        t={t}
        locale={locale}
        model={model}
        orderExpiresAt={orderExpiresAt}
        pay={state}
        now={now}
        selectedProvider={provider}
        onSelectProvider={setChosenProvider}
        onPay={() => void store?.pay()}
        onContinue={(url, paymentId) => store?.continuePayment(url, paymentId)}
        onCheckStatus={(paymentId) => {
          store?.rememberReturn(paymentId);
          router.push(paymentReturnHref(locale, paymentId));
        }}
      />
      {model.paymentMethod != null && changeSource !== undefined ? (
        <OrderMethodChange
          t={t}
          canChange={model.canChangeMethod === true}
          current={model.paymentMethod}
          codes={model.providers}
          source={changeSource}
          onPending={setMethodPending}
          onChanged={onOrderChanged}
          onSignedOut={onSignedOut}
          busy={state.phase === "pending" || state.phase === "redirecting"}
        />
      ) : null}
    </div>
  );
}
