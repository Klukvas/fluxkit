import type { Order, PaymentMethodBody, StoreClient, StoreResult } from "@fluxkit/api-client";
import { failureFromResult, failureFromThrown, type Failure } from "./failure";

export type MethodChangeSource = (body: PaymentMethodBody) => Promise<StoreResult<Order>>;
const NO_STORE = { cache: "no-store" } as const;
export function guestMethodChangeSource(
  client: Pick<StoreClient, "setOrderPaymentMethod">,
  number: string,
  accessToken: string,
  locale: string,
): MethodChangeSource {
  return (body) =>
    client.setOrderPaymentMethod(
      { number, accessToken, ...body },
      { locale, fetchOptions: NO_STORE },
    );
}
export function accountMethodChangeSource(
  client: Pick<StoreClient, "setAccountOrderPaymentMethod">,
  number: string,
  locale: string,
): MethodChangeSource {
  return (body) =>
    client.setAccountOrderPaymentMethod(number, body, { locale, fetchOptions: NO_STORE });
}
export interface MethodChangeState {
  pending: boolean;
  messageKey: string | null;
  failure: Failure | null;
  changed: boolean;
}
export const initialMethodChangeState: MethodChangeState = {
  pending: false,
  messageKey: null,
  failure: null,
  changed: false,
};

/** CAS writes are never optimistic. Even a lost answer is followed by a fresh view before another choice. */
export function createMethodChangeStore(
  source: MethodChangeSource,
  refresh: () => void | Promise<void>,
  signedOut?: () => void,
) {
  let state = initialMethodChangeState;
  const listeners = new Set<() => void>();
  let inFlight: Promise<boolean> | null = null;
  function set(patch: Partial<MethodChangeState>) {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  }
  async function run(
    paymentMethod: string,
    expectedPaymentMethod: string | null,
  ): Promise<boolean> {
    set({ pending: true, messageKey: null, failure: null, changed: false });
    try {
      const result = await source({ paymentMethod, expectedPaymentMethod });
      if (result.ok) {
        await refresh();
        set({ changed: true });
        return true;
      }
      if (result.status === 401) signedOut?.();
      if (result.status === 409) {
        const rule = result.problem.rule ?? result.problem.code;
        set({
          messageKey:
            rule === "payment_in_progress"
              ? "payment.method.switchingBlocked"
              : rule === "payment_method_stale"
                ? "payment.method.stale"
                : "payment.method.unavailable",
        });
        await refresh();
      } else set({ failure: failureFromResult(result) });
      return false;
    } catch (error) {
      set({ failure: failureFromThrown(error) });
      await refresh();
      return false;
    } finally {
      set({ pending: false });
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
    change(paymentMethod: string, expectedPaymentMethod: string | null): Promise<boolean> {
      inFlight ??= run(paymentMethod, expectedPaymentMethod).finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };
}
