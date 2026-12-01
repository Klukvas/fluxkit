"use client";

import { createTransport } from "@fluxkit/api-client";
import { createTranslator } from "@fluxkit/ui";
import {
  Suspense,
  lazy,
  useMemo,
  useState,
  type ComponentType,
  type LazyExoticComponent,
} from "react";
import { useI18n } from "../components/i18n-provider";
import { browserFetch, useCart, useStoreClient } from "../components/session-provider";
import { failureFromThrown } from "../lib/failure";
import { FEATURE_CONTROL_MOUNTS, type FeatureControlMount } from "./control-mounts";
import type { FeatureControlProps, FeatureSend, GeneratedControlEntry } from "./control-types";
import { generatedControls } from "./controls.generated";
import type { EnabledControls } from "./enabled-controls";

/**
 * The host of the feature controls (discounts plan 4.1; contract `docs/contracts/slots.md`, "Feature control mounts"): renders,
 * at one named mount, the control of every ENABLED feature that supplies one, loaded lazily (`controls.generated.tsx`: each
 * slice's controls are a chunk of their own, fetched only when a page renders them). No enabled control: nothing at all, not
 * even a wrapper, so a page without such a feature keeps exactly its markup.
 *
 * A control sends its feature's own routes with `send` (same origin, CSRF header, the browser's time limits) and changes the
 * cart only through the shared cart store. When a route answers `404` it asks `confirmEnabled`: the config and the cart are
 * read again and, if the feature is off now, the control is removed (a feature switched off after the page rendered).
 */

type LazyControl = LazyExoticComponent<ComponentType<FeatureControlProps>>;

const NO_STORE = { cache: "no-store" } as const;

const send: FeatureSend = createTransport({ baseUrl: "", fetch: browserFetch });

/** Nothing: a slice whose module lacks a mount its manifest names (the registry spec refuses that). */
function NoControl(): null {
  return null;
}

/** One lazy component per slice and mount; the import of a slice's module runs once, when the first of them renders. */
function lazyControls(
  entries: readonly GeneratedControlEntry[],
): ReadonlyMap<string, ReadonlyMap<FeatureControlMount, LazyControl>> {
  return new Map(
    entries.map((entry) => {
      let loading: ReturnType<GeneratedControlEntry["load"]> | null = null;
      const load = () => (loading ??= entry.load());
      return [
        entry.folder,
        new Map(
          FEATURE_CONTROL_MOUNTS.map((mount) => [
            mount,
            lazy(async () => ({ default: (await load()).controls[mount] ?? NoControl })),
          ]),
        ),
      ];
    }),
  );
}

const generatedLazyControls = lazyControls(generatedControls);
const lazyByEntries = new WeakMap<
  readonly GeneratedControlEntry[],
  ReturnType<typeof lazyControls>
>();

function lazyFor(entries: readonly GeneratedControlEntry[]): ReturnType<typeof lazyControls> {
  if (entries === generatedControls) return generatedLazyControls;
  const known = lazyByEntries.get(entries);
  if (known !== undefined) return known;
  const made = lazyControls(entries);
  lazyByEntries.set(entries, made);
  return made;
}

export interface FeatureControlsProps {
  mount: FeatureControlMount;
  /** The page's enabled controls and their texts (`pageControls` of `controls.server.ts`, passed down by the route). */
  controls: EnabledControls;
  /** The page is busy with something a control must not race (the checkout is being sent). */
  disabled?: boolean;
  /** The slices' controls; the generated entry unless a test passes its own. */
  entries?: readonly GeneratedControlEntry[];
}

export function FeatureControls({
  mount,
  controls,
  disabled = false,
  entries = generatedControls,
}: FeatureControlsProps) {
  const { locale, messages } = useI18n();
  const client = useStoreClient();
  const { store: cart } = useCart();
  // Features found switched off after the page rendered (a 404 of their route, then the config): removed for this page.
  const [gone, setGone] = useState<readonly string[]>([]);
  const t = useMemo(
    () => createTranslator({ ...messages, ...controls.messages }, locale),
    [messages, controls.messages, locale],
  );
  const lazies = lazyFor(entries);
  const shown = controls.features.filter(
    (feature) => feature.mounts.includes(mount) && !gone.includes(feature.name),
  );
  if (shown.length === 0) return null;

  async function confirmEnabled(name: string): Promise<boolean> {
    void cart.refresh();
    let config: Awaited<ReturnType<typeof client.getConfig>>;
    try {
      config = await client.getConfig({ fetchOptions: NO_STORE });
    } catch (error) {
      // No answer: whether the feature is on is unknown, so the control stays (its own message says what failed). Anything
      // but a network failure or an unreadable answer is a bug and is rethrown by `failureFromThrown`.
      failureFromThrown(error);
      return true;
    }
    if (config.ok && !config.data.features.includes(name)) {
      setGone((current) => (current.includes(name) ? current : [...current, name]));
      return false;
    }
    return true;
  }

  return (
    <>
      {shown.map((feature) => {
        const Control = lazies.get(feature.name)?.get(mount);
        if (Control === undefined) return null;
        return (
          <Suspense key={feature.name} fallback={null}>
            <Control
              mount={mount}
              locale={locale}
              t={t}
              send={send}
              disabled={disabled}
              confirmEnabled={() => confirmEnabled(feature.name)}
            />
          </Suspense>
        );
      })}
    </>
  );
}
