import type { ProviderAbortSignal } from "../shipping/provider-port.js";

/**
 * A synchronous transport start under authority locks; the remote response is awaited after commit. Lives apart from
 * `provider-runtime.ts` so the payment port can name it without a type-import cycle.
 */
export interface IntegrationTransportGate {
  start<T>(signal: ProviderAbortSignal, begin: () => { completion: Promise<T> }): Promise<T>;
}
