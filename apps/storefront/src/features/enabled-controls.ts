/**
 * The controls a page may render (discounts plan 4.1): every ENABLED slice with controls, with its mounts, and the texts of
 * those slices only. Pure and small: the server computes it (`controls.server.ts`) and the client host receives it as a prop
 * (`controls.tsx`), so this module imports no manifest (the registry would put every slice's manifest into the browser).
 */
import type { FeatureControlMount } from "./control-mounts";
import { featureMessagePrefix } from "./namespace";
import type { StorefrontFeature } from "./types";

export interface EnabledControls {
  features: readonly { name: string; mounts: readonly FeatureControlMount[] }[];
  /**
   * `features.<name>.` texts of the listed slices, from the page locale's final messages (a fork's overrides apply). The
   * `features` namespace is not sent to the browser with the page's other texts (`messages/areas.ts`), so these are the only
   * feature texts a page carries; a disabled feature's texts are never in a page.
   */
  messages: Readonly<Record<string, string>>;
}

export const NO_CONTROLS: EnabledControls = { features: [], messages: {} };

export function enabledControls(
  features: readonly Pick<StorefrontFeature, "name" | "controls">[],
  enabled: readonly string[],
  messages: Readonly<Record<string, string>>,
): EnabledControls {
  const withControls = features.filter(
    (feature) => enabled.includes(feature.name) && (feature.controls ?? []).length > 0,
  );
  if (withControls.length === 0) return NO_CONTROLS;
  const prefixes = withControls.map((feature) => featureMessagePrefix(feature.name));
  return {
    features: withControls.map((feature) => ({
      name: feature.name,
      mounts: [...(feature.controls ?? [])],
    })),
    messages: Object.fromEntries(
      Object.entries(messages).filter(([key]) => prefixes.some((prefix) => key.startsWith(prefix))),
    ),
  };
}
