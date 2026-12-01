/**
 * The client side of a feature slice's controls (discounts plan 4.1; contract `docs/contracts/slots.md`, "Feature control
 * mounts"): what `_feature/controls.tsx` exports and what the host (`features/controls.tsx`) hands each control. Types only.
 */
import type { CallParts, StoreResult, TransportOperation } from "@fluxkit/api-client";
import type { Locale, Translator } from "@fluxkit/ui";
import type { ComponentType } from "react";
import type { FeatureControlMount } from "./control-mounts";

/**
 * The browser's request to one of the feature's own routes (`createTransport` of `@fluxkit/api-client`): same origin, the
 * CSRF header on every write, the browser's time limits. The answer is parsed like any store answer (`StoreResult`).
 */
export type FeatureSend = <T>(
  operation: TransportOperation,
  parts: CallParts,
) => Promise<StoreResult<T>>;

export interface FeatureControlProps {
  /** The mount it renders at. */
  mount: FeatureControlMount;
  locale: Locale;
  /** The page's translator, with the enabled feature's own texts (`features.<name>.`) added. */
  t: Translator;
  send: FeatureSend;
  /** The page is busy with something the control must not race (the checkout is being sent): no write may start. */
  disabled: boolean;
  /**
   * After a `404` of the feature's own route: reads `GET /store/config` and the cart again. Resolves `false` when the feature
   * is off now; the host then removes the control. `true` when it is still on (the 404 was the route's own answer).
   */
  confirmEnabled(): Promise<boolean>;
}

/** The controls of one slice, by mount: exactly the mounts its manifest names (`StorefrontFeature.controls`). */
export type FeatureControls = Readonly<
  Partial<Record<FeatureControlMount, ComponentType<FeatureControlProps>>>
>;

/** The module `_feature/controls.tsx` (a client module, loaded only while its feature is enabled). */
export interface FeatureControlsModule {
  controls: FeatureControls;
}

/** An entry of the generated `features/controls.generated.tsx`: the slice folder's name and its controls' loader. */
export interface GeneratedControlEntry {
  folder: string;
  load: () => Promise<FeatureControlsModule>;
}
