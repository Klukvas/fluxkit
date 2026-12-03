import type { ShippingCity } from "@fluxkit/api-client";
import { Button, LiveRegion, type Locale, type Translator } from "@fluxkit/ui";
import { useId, useLayoutEffect, useState } from "react";
import type { PopularCitiesConfig } from "../config/checkout";
import { failureFromResult, failureFromThrown, failureText, type Failure } from "../lib/failure";
import { createLookupSource, type LookupSourceOptions } from "../lib/lookup-source";
import { matchPopularCity } from "../lib/popular-city";

type PickStatus = { kind: "idle" | "loading" | "empty" } | { kind: "error"; failure: Failure };

type CitySearch = LookupSourceOptions<ShippingCity>["search"];
type ChooseCity = (city: ShippingCity) => void;

const idle: PickStatus = { kind: "idle" };

export function createCityLookupWithChips(
  options: LookupSourceOptions<ShippingCity>,
  locale: Locale,
  nameFormat: PopularCitiesConfig["nameFormat"] | undefined,
  setStatus: (status: PickStatus) => void,
) {
  const lookup = createLookupSource(options);
  let pending: { controller: AbortController; typedQuery: string } | null = null;

  function abort(): void {
    pending?.controller.abort();
    pending = null;
  }

  function cancel(): void {
    abort();
    setStatus(idle);
  }

  async function pick(label: string, onChoose: ChooseCity): Promise<void> {
    if (nameFormat === undefined) return;
    // A second chip supersedes the first while the typed lookup is still suspended.
    const typedQuery = pending?.typedQuery ?? lookup.getState().query;
    abort();
    lookup.reset();
    const controller = new AbortController();
    const { signal } = controller;
    pending = { controller, typedQuery };
    setStatus({ kind: "loading" });
    let status: PickStatus = idle;
    try {
      let result;
      try {
        result = await options.search(label, signal);
      } catch (error) {
        if (!signal.aborted) status = { kind: "error", failure: failureFromThrown(error) };
        return;
      }
      // Some transports can resolve even after abort. Neither a city nor a message from that request is current.
      if (signal.aborted) return;
      if (!result.ok) {
        status = { kind: "error", failure: failureFromResult(result) };
        return;
      }
      const city = matchPopularCity(result.data.items, label, locale, nameFormat);
      if (city === null) status = { kind: "empty" };
      else onChoose(city);
    } finally {
      if (!signal.aborted) {
        pending = null;
        setStatus(status);
        if (typedQuery !== "" && (status.kind === "empty" || status.kind === "error")) {
          lookup.setQuery(typedQuery);
        }
      }
    }
  }

  const source = {
    ...lookup,
    setQuery(text: string) {
      cancel();
      lookup.setQuery(text);
    },
  };
  return { abort, cancel, pick, source };
}

export function usePopularCityPicker(
  search: CitySearch,
  locale: Locale,
  minChars: number,
  nameFormat: PopularCitiesConfig["nameFormat"] | undefined,
) {
  const [status, setStatus] = useState<PickStatus>(idle);
  const [picker] = useState(() =>
    createCityLookupWithChips({ search, minChars }, locale, nameFormat, setStatus),
  );
  // Cancel as the old method's fields are removed, before a response can change the new method's form.
  useLayoutEffect(() => picker.abort, [picker]);
  return { ...picker, status };
}

function pickErrorText(t: Translator, status: PickStatus): string | null {
  if (status.kind === "error") return failureText(t, status.failure);
  if (status.kind === "empty") return t("checkout.shipping.lookup.empty");
  return null;
}

export function PopularCityChipsView({
  t,
  cityIds,
  status,
  onPick,
}: {
  t: Translator;
  cityIds: readonly string[] | undefined;
  status: PickStatus;
  onPick: (label: string) => void;
}) {
  const labelId = useId();
  if (cityIds === undefined || cityIds.length === 0) return null;
  const loading = status.kind === "loading";
  const error = pickErrorText(t, status);
  return (
    <div className="flex flex-col gap-1">
      <div role="group" aria-labelledby={labelId} aria-busy={loading}>
        <p id={labelId} className="mb-1 text-sm text-muted-foreground">
          {t("checkout.shipping.city.popular.label")}
        </p>
        <div className="flex flex-wrap gap-2">
          {cityIds.map((id) => {
            const label = t(`checkout.shipping.city.popular.${id}`);
            return (
              <Button
                key={id}
                type="button"
                variant="secondary"
                className="min-h-11 min-w-11 text-sm"
                onClick={() => onPick(label)}
              >
                {label}
              </Button>
            );
          })}
        </div>
      </div>
      {/* Keep announcements outside the busy group so they are not deferred. */}
      <LiveRegion>
        {loading ? <span className="sr-only">{t("checkout.shipping.lookup.loading")}</span> : null}
        {error === null ? null : <p className="text-sm text-danger">{error}</p>}
      </LiveRegion>
    </div>
  );
}
