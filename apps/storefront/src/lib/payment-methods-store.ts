import type { PaymentMethods, PaymentMethodsBody, StoreClient } from "@fluxkit/api-client";
import { failureFromResult, failureFromThrown, type Failure } from "./failure";

export interface PaymentContext {
  /** Local dependency identity, including the cart and the authoritative delivery total; never sent to the API. */
  key: string;
  body: PaymentMethodsBody;
}

export interface PaymentMethodsState {
  context: PaymentContext | null;
  pending: boolean;
  answer: PaymentMethods | null;
  failure: Failure | null;
  selected: string | null;
  /** An unavailable or rejected choice needs fresh consent, including when only one method remains. */
  needsSelection: boolean;
  messageKey: string | null;
}

export const initialPaymentMethodsState: PaymentMethodsState = {
  context: null,
  pending: false,
  answer: null,
  failure: null,
  selected: null,
  needsSelection: false,
  messageKey: null,
};

export function paymentMethodsReady(state: PaymentMethodsState, key: string | null): boolean {
  return (
    key !== null &&
    state.context?.key === key &&
    !state.pending &&
    state.failure === null &&
    state.answer !== null &&
    (state.answer.manualFallback || state.selected !== null)
  );
}

export const PAYMENT_METHOD_DEBOUNCE_MS = 500;

export type PaymentMethodsStore = ReturnType<typeof createPaymentMethodsStore>;

/** Last request wins. No stale response or failed refresh can authorize placement. */
export function createPaymentMethodsStore(client: Pick<StoreClient, "getPaymentMethods">) {
  let state = initialPaymentMethodsState;
  let sequence = 0;
  let scheduled: ReturnType<typeof setTimeout> | null = null;
  function cancelScheduled(): void {
    if (scheduled !== null) clearTimeout(scheduled);
    scheduled = null;
  }
  const listeners = new Set<() => void>();
  function set(patch: Partial<PaymentMethodsState>) {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  }
  async function refresh(): Promise<void> {
    cancelScheduled();
    const context = state.context;
    if (context === null) return;
    const mine = ++sequence;
    set({ pending: true, failure: null });
    try {
      const result = await client.getPaymentMethods(context.body, {
        fetchOptions: { cache: "no-store" },
      });
      if (mine !== sequence) return;
      if (!result.ok) {
        set({ pending: false, failure: failureFromResult(result) });
        return;
      }
      const answer = result.data;
      const lost =
        state.selected !== null && !answer.methods.some((method) => method.code === state.selected);
      const needsSelection = !answer.manualFallback && (state.needsSelection || lost);
      const selected = answer.manualFallback
        ? null
        : lost
          ? null
          : (state.selected ??
            (!needsSelection && answer.methods.length === 1
              ? (answer.methods[0]?.code ?? null)
              : null));
      set({
        answer,
        pending: false,
        selected,
        needsSelection,
        messageKey: answer.manualFallback
          ? null
          : lost
            ? "payment.method.unavailable"
            : state.messageKey,
      });
    } catch (error) {
      if (mine !== sequence) return;
      try {
        set({ pending: false, failure: failureFromThrown(error) });
      } catch (bug) {
        set({ pending: false, answer: null });
        throw bug;
      }
    }
  }
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read(context: PaymentContext | null): Promise<void> {
      if (context?.key === state.context?.key) return Promise.resolve();
      cancelScheduled();
      ++sequence;
      set({ context, pending: context !== null, failure: null, answer: null });
      return refresh();
    },
    /** Address edits invalidate readiness now; only the settled context spends the shared checkout rate budget. */
    schedule(context: PaymentContext | null): void {
      if (context?.key === state.context?.key) return;
      cancelScheduled();
      ++sequence;
      set({ context, pending: context !== null, failure: null, answer: null });
      if (context !== null)
        scheduled = setTimeout(() => {
          void refresh();
        }, PAYMENT_METHOD_DEBOUNCE_MS);
    },
    dispose(): void {
      cancelScheduled();
      ++sequence;
      set({ context: null, pending: false, answer: null });
    },
    refresh,
    select(code: string) {
      if (
        state.pending ||
        state.failure !== null ||
        !state.answer?.methods.some((method) => method.code === code)
      )
        return;
      set({ selected: code, needsSelection: false, messageKey: null });
    },
    /** A placement refused the choice; `messageKey` says why (a COD refusal names its reason). */
    reject(messageKey = "payment.method.unavailable") {
      set({ selected: null, needsSelection: true, messageKey });
      return refresh();
    },
  };
}
