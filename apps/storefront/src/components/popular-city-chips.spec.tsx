import { NetworkError, type ShippingCity, type StoreResult } from "@fluxkit/api-client";
import { createTranslator } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { isValidElement, type ComponentProps, type EffectCallback } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkoutConfig } from "../config/checkout";
import { checkoutFieldIds, SHIPPING_CITY_FIELD, type CheckoutValues } from "../lib/checkout-form";
import {
  initialLookupState,
  type LookupPage,
  type LookupSourceOptions,
} from "../lib/lookup-source";
import { messagesByLocale } from "../messages";
import { PickupPointFields } from "./delivery-section";
import { LookupCombobox, type LookupComboboxProps } from "./lookup-combobox";
import {
  createCityLookupWithChips,
  PopularCityChipsView,
  usePopularCityPicker,
} from "./popular-city-chips";
import { findElements } from "./test-helpers";

// Keep the real picker and field handlers. Supply the hook lifecycle and focus boundary in Node.
const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  layout: [] as EffectCallback[],
  effects: [] as EffectCallback[],
  setState: vi.fn(),
  listShippingCities: vi.fn(),
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: <T,>(initial: T | (() => T)) => {
      const index = hooks.cursor++;
      if (!(index in hooks.slots))
        hooks.slots[index] = typeof initial === "function" ? (initial as () => T)() : initial;
      return [
        hooks.slots[index],
        (next: T) => {
          hooks.setState(next);
          hooks.slots[index] = next;
        },
      ];
    },
    useRef: <T,>(initial: T) => {
      const index = hooks.cursor++;
      if (!(index in hooks.slots)) hooks.slots[index] = { current: initial };
      return hooks.slots[index];
    },
    useEffect: (effect: EffectCallback) => {
      hooks.effects.push(effect);
    },
    useLayoutEffect: (effect: EffectCallback) => {
      hooks.layout.push(effect);
    },
  };
});
vi.mock("./session-provider", () => ({
  useStoreClient: () => ({ listShippingCities: hooks.listShippingCities }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  hooks.slots = [];
  hooks.cursor = 0;
  hooks.layout = [];
  hooks.effects = [];
  hooks.setState.mockClear();
  hooks.listShippingCities.mockReset();
});

const t = createTranslator(messagesByLocale.en, "en");
const kyiv: ShippingCity = { ref: "kyiv", name: "Kyiv", region: "Kyiv" };
const lviv: ShippingCity = { ref: "lviv", name: "Lviv", region: "Lviv" };

function answer(...items: ShippingCity[]): StoreResult<LookupPage<ShippingCity>> {
  return { ok: true, status: 200, data: { items, total: items.length, stale: false } };
}

const providerUnavailable = {
  ok: false,
  status: 503,
  retryAfter: "30",
  problem: {
    type: "about:blank",
    title: "Unavailable",
    status: 503,
    code: "shipping_provider_unavailable",
    detail: "Internal carrier detail",
  },
} satisfies StoreResult<LookupPage<ShippingCity>>;

type PickStatus = ComponentProps<typeof PopularCityChipsView>["status"];
type CitySearch = LookupSourceOptions<ShippingCity>["search"];

function render(cityIds: readonly string[] | undefined, status: PickStatus = { kind: "idle" }) {
  return renderToStaticMarkup(
    <PopularCityChipsView t={t} cityIds={cityIds} status={status} onPick={vi.fn()} />,
  );
}

function setup(search: CitySearch) {
  let status: PickStatus = { kind: "idle" };
  const chooseCity = vi.fn<(city: ShippingCity) => void>();
  const picker = createCityLookupWithChips({ search, minChars: 2 }, "en", "plain", (next) => {
    status = next;
  });
  return { ...picker, chooseCity, status: () => status };
}

function pendingSearch() {
  const calls: {
    signal: AbortSignal;
    resolve(result: StoreResult<LookupPage<ShippingCity>>): void;
    reject(error: unknown): void;
  }[] = [];
  const search: CitySearch = (_query, signal) =>
    new Promise((resolve, reject) => {
      calls.push({ signal, resolve, reject });
    });
  return { search, calls };
}

describe("popular city chips view and configuration", () => {
  it("ships five Nova Post cities in order and has non-empty labels for every configured id", () => {
    expect(checkoutConfig.popularCities["nova_post"]).toEqual({
      cities: ["kyiv", "kharkiv", "odesa", "dnipro", "lviv"],
      nameFormat: "cityKindPrefix",
    });
    expect(checkoutConfig.popularCities["fake"]).toEqual({
      cities: ["kyiv", "lviv", "odesa"],
      nameFormat: "plain",
    });
    for (const { cities } of Object.values(checkoutConfig.popularCities)) {
      for (const id of cities) {
        expect(id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
        for (const messages of Object.values(messagesByLocale)) {
          expect(messages[`checkout.shipping.city.popular.${id}`]?.trim()).toBeTruthy();
        }
      }
    }
  });

  it("renders non-submit buttons in order inside a group named by its visible label", () => {
    const html = render(checkoutConfig.popularCities["fake"]?.cities);
    const group = /<div role="group" aria-labelledby="([^"]+)" aria-busy="false">/.exec(html);
    expect(group).not.toBeNull();
    const labelId = group?.[1];
    expect(html).toContain(
      `<p id="${labelId}" class="mb-1 text-sm text-muted-foreground">Popular cities</p>`,
    );
    const buttons = [...html.matchAll(/<button type="button"[^>]*>([^<]+)<\/button>/g)];
    expect(buttons.map((button) => button[1])).toEqual(["Kyiv", "Lviv", "Odesa"]);
    expect(html).toContain(`${buttons[2]?.[0]}</div></div><div role="status"`);
  });

  it("does not render a group or live region for a carrier without configured chips", () => {
    expect(render(checkoutConfig.popularCities["not_configured"]?.cities)).toBe("");
    expect(render([])).toBe("");
  });
});

describe("popular city pick flow", () => {
  const ids = checkoutConfig.popularCities["fake"]?.cities;

  it("searches for the translated label and passes the matched carrier city to selection", async () => {
    const search = vi.fn().mockResolvedValue(answer(lviv, kyiv));
    const picker = setup(search);
    const request = picker.pick("Kyiv", picker.chooseCity);
    expect(search).toHaveBeenCalledExactlyOnceWith("Kyiv", expect.any(AbortSignal));
    expect(render(ids, picker.status())).toContain('aria-busy="true"');
    expect(render(ids, picker.status())).toContain(
      '<div role="status" aria-live="polite" aria-atomic="true"><span class="sr-only">Searching</span>',
    );
    await request;
    expect(picker.chooseCity).toHaveBeenCalledExactlyOnceWith(kyiv);
    expect(picker.status()).toEqual({ kind: "idle" });
  });

  it("shows a translated API failure and retry wait, never the API detail", async () => {
    const picker = setup(async () => providerUnavailable);
    await picker.pick("Kyiv", picker.chooseCity);
    const html = render(ids, picker.status());
    expect(html).toContain(
      `<p class="text-sm text-danger">${t("errors.shipping_provider_unavailable")} ${t.plural("errors.retryAfter", 30)}</p>`,
    );
    expect(html).not.toContain("Internal carrier detail");
    expect(picker.chooseCity).not.toHaveBeenCalled();
  });

  it("shows the usual friendly message on a thrown network failure", async () => {
    const picker = setup(async () => {
      throw new NetworkError("Internal transport detail", { cause: null, aborted: false });
    });
    await picker.pick("Kyiv", picker.chooseCity);
    const html = render(ids, picker.status());
    expect(html).toContain(
      `<div role="status" aria-live="polite" aria-atomic="true"><p class="text-sm text-danger">${t("errors.network")}</p>`,
    );
    expect(html).not.toContain("Internal transport detail");
    expect(picker.chooseCity).not.toHaveBeenCalled();
  });

  it("shows the empty message if there is no exact match", async () => {
    const picker = setup(async () => answer(lviv));
    await picker.pick("Kyiv", picker.chooseCity);
    expect(render(ids, picker.status())).toContain(
      `<p class="text-sm text-danger">${t("checkout.shipping.lookup.empty")}</p>`,
    );
    expect(picker.chooseCity).not.toHaveBeenCalled();
    expect(picker.source.getState()).toEqual(initialLookupState());
  });

  it.each(["empty", "api error", "network error"] as const)(
    "restarts the typed search with the normal debounce after a chip pick ends with %s",
    async (outcome) => {
      vi.useFakeTimers();
      const search = vi.fn<CitySearch>().mockResolvedValue(answer(lviv));
      if (outcome === "api error") {
        search.mockResolvedValueOnce(providerUnavailable);
      } else if (outcome === "network error") {
        search.mockRejectedValueOnce(new NetworkError("Offline", { cause: null, aborted: false }));
      }
      const picker = setup(search);
      picker.source.setQuery("Lvi");
      await picker.pick("Kyiv", picker.chooseCity);

      expect(picker.status().kind).toBe(outcome === "empty" ? "empty" : "error");
      expect(picker.chooseCity).not.toHaveBeenCalled();
      expect(picker.source.getState()).toMatchObject({ status: "waiting", query: "Lvi" });
      expect(search).toHaveBeenCalledExactlyOnceWith("Kyiv", expect.any(AbortSignal));
      await vi.runAllTimersAsync();
      expect(search).toHaveBeenNthCalledWith(2, "Lvi", expect.any(AbortSignal));
      expect(picker.source.getState()).toMatchObject({ status: "ready", items: [lviv] });
    },
  );

  it("restores a short typed query without sending a lookup", async () => {
    vi.useFakeTimers();
    const search = vi.fn<CitySearch>().mockResolvedValue(answer());
    const picker = setup(search);
    picker.source.setQuery("L");
    await picker.pick("Kyiv", picker.chooseCity);
    await vi.runAllTimersAsync();
    expect(search).toHaveBeenCalledExactlyOnceWith("Kyiv", expect.any(AbortSignal));
    expect(picker.source.getState()).toMatchObject({ status: "idle", query: "L" });
  });

  it("restores the typed query only after the latest chip pick fails", async () => {
    vi.useFakeTimers();
    const { search, calls } = pendingSearch();
    const picker = setup(search);
    picker.source.setQuery("Ode");
    const older = picker.pick("Kyiv", picker.chooseCity);
    const newer = picker.pick("Lviv", picker.chooseCity);
    calls[0]?.resolve(answer());
    await older;
    expect(picker.source.getState()).toEqual(initialLookupState());

    calls[1]?.resolve(answer());
    await newer;
    expect(picker.source.getState()).toMatchObject({ status: "waiting", query: "Ode" });
    expect(picker.chooseCity).not.toHaveBeenCalled();
    picker.source.dispose();
  });

  it("aborts the prior click and ignores its stale success while the next click is pending", async () => {
    const { search, calls } = pendingSearch();
    const picker = setup(search);
    const older = picker.pick("Kyiv", picker.chooseCity);
    const newer = picker.pick("Lviv", picker.chooseCity);
    const [first, second] = calls;
    expect(first?.signal.aborted).toBe(true);
    expect(second?.signal.aborted).toBe(false);
    first?.resolve(answer(kyiv));
    await older;
    expect(picker.chooseCity).not.toHaveBeenCalled();
    expect(picker.status()).toEqual({ kind: "loading" });
    second?.resolve(answer(lviv));
    await newer;
    expect(picker.chooseCity).toHaveBeenCalledExactlyOnceWith(lviv);
  });

  it("typing cancels the chip lookup without announcing the abort", async () => {
    vi.useFakeTimers();
    const { search, calls } = pendingSearch();
    const picker = setup(search);
    picker.source.setQuery("Lvi");
    const request = picker.pick("Kyiv", picker.chooseCity);
    picker.source.setQuery("K");
    expect(calls[0]?.signal.aborted).toBe(true);
    calls[0]?.reject(new NetworkError("Aborted", { cause: null, aborted: true }));
    await request;
    await vi.runAllTimersAsync();
    expect(calls).toHaveLength(1);
    expect(picker.status()).toEqual({ kind: "idle" });
    expect(picker.source.getState().query).toBe("K");
    expect(render(ids, picker.status())).not.toContain("text-danger");
    expect(picker.chooseCity).not.toHaveBeenCalled();
  });

  it.each(["ready", "error", "loading"] as const)(
    "clears a typed lookup in the %s state as soon as a chip pick starts",
    async (status) => {
      vi.useFakeTimers();
      const { search, calls } = pendingSearch();
      const picker = setup(search);
      picker.source.setQuery("Missing city");
      await vi.runAllTimersAsync();
      const [typed] = calls;
      if (status === "ready") typed?.resolve(answer());
      if (status === "error") {
        typed?.reject(new NetworkError("Offline", { cause: null, aborted: false }));
      }
      await Promise.resolve();
      expect(picker.source.getState()).toMatchObject({ status, query: "Missing city", items: [] });

      const request = picker.pick("Kyiv", picker.chooseCity);
      expect(picker.status()).toEqual({ kind: "loading" });
      expect(picker.source.getState()).toEqual(initialLookupState());
      if (status === "loading") {
        expect(typed?.signal.aborted).toBe(true);
        typed?.resolve(answer(lviv));
        await Promise.resolve();
        expect(picker.source.getState()).toEqual(initialLookupState());
      }
      calls[1]?.resolve(answer(kyiv));
      await request;
      expect(picker.chooseCity).toHaveBeenCalledExactlyOnceWith(kyiv);
    },
  );

  it("cancels the debounce if a chip pick starts before the typed request", async () => {
    vi.useFakeTimers();
    const search = vi.fn<CitySearch>().mockResolvedValue(answer(kyiv));
    const picker = setup(search);
    picker.source.setQuery("Missing city");
    expect(picker.source.getState().status).toBe("waiting");

    await picker.pick("Kyiv", picker.chooseCity);
    await vi.runAllTimersAsync();
    expect(search).toHaveBeenCalledExactlyOnceWith("Kyiv", expect.any(AbortSignal));
    expect(picker.source.getState()).toEqual(initialLookupState());
  });
});

describe("popular city pick lifecycle", () => {
  it.each([answer(kyiv), answer()])(
    "keeps the manual selection and focus after a stale chip response (%#)",
    async (staleAnswer) => {
      vi.useFakeTimers();
      const { search, calls } = pendingSearch();
      hooks.listShippingCities.mockImplementation(
        (_provider, query: string, { signal }: { signal: AbortSignal }) => search(query, signal),
      );
      const focus = vi.fn();
      vi.stubGlobal("document", { getElementById: () => ({ focus }) });
      let values: CheckoutValues = {};
      const onValueChange = (path: string, value: string) => {
        values = { ...values, [path]: value };
      };
      const ids = checkoutFieldIds(checkoutConfig);
      const draw = () => {
        hooks.cursor = 0;
        const tree = PickupPointFields({
          t,
          locale: "en",
          providerCode: "fake",
          values,
          failure: null,
          ids,
          onValueChange,
        });
        hooks.effects.splice(0).forEach((effect) => effect());
        return tree;
      };
      const tree = draw();
      const [chips] = findElements(tree, ({ type }) => type === PopularCityChipsView);
      const [city] = findElements(tree, ({ type }) => type === LookupCombobox);
      if (!isValidElement<ComponentProps<typeof PopularCityChipsView>>(chips)) {
        throw new Error("Missing popular city chips");
      }
      if (!isValidElement<LookupComboboxProps<ShippingCity>>(city)) {
        throw new Error("Missing city combobox");
      }
      city.props.source.setQuery("Lvi");
      chips.props.onPick("Kyiv");
      const old = calls[0];
      expect(old?.signal.aborted).toBe(false);
      city.props.onChoose(lviv);
      draw();
      expect(values[SHIPPING_CITY_FIELD]).toBe(lviv.ref);
      expect.soft(hooks.setState).toHaveBeenLastCalledWith({ kind: "idle" });
      hooks.setState.mockClear();

      old?.resolve(staleAnswer);
      await Promise.resolve();
      await vi.runAllTimersAsync();
      draw();
      expect.soft(values[SHIPPING_CITY_FIELD]).toBe(lviv.ref);
      expect.soft(focus).not.toHaveBeenCalled();
      expect.soft(hooks.setState).not.toHaveBeenCalled();
      expect.soft(city.props.source.getState()).toEqual(initialLookupState());
      expect.soft(calls).toHaveLength(1);
      expect(old?.signal.aborted).toBe(true);
    },
  );

  it.each([answer(kyiv), answer()])(
    "does not choose, restore or publish status after layout cleanup (%#)",
    async (staleAnswer) => {
      vi.useFakeTimers();
      const { search, calls } = pendingSearch();
      const picker = usePopularCityPicker(search, "en", 2, "plain");
      const unmount = hooks.layout[0]?.();
      if (typeof unmount !== "function") throw new Error("Missing picker layout cleanup");
      const choose = vi.fn();
      picker.source.setQuery("Lvi");
      const request = picker.pick("Kyiv", choose);
      unmount();
      hooks.setState.mockClear();

      calls[0]?.resolve(staleAnswer);
      await request;
      await vi.runAllTimersAsync();
      expect(choose).not.toHaveBeenCalled();
      expect(hooks.setState).not.toHaveBeenCalled();
      expect(picker.source.getState()).toEqual(initialLookupState());
      expect(calls).toHaveLength(1);
      expect(calls[0]?.signal.aborted).toBe(true);
    },
  );

  it("can pick again after layout cleanup and setup with the same picker state", async () => {
    const { search, calls } = pendingSearch();
    const picker = usePopularCityPicker(search, "en", 2, "plain");
    const mount = hooks.layout[0];
    const unmount = mount?.();
    if (typeof unmount !== "function") throw new Error("Missing picker layout cleanup");
    const choose = vi.fn();
    const old = picker.pick("Kyiv", choose);
    unmount();
    mount?.();
    hooks.setState.mockClear();

    calls[0]?.resolve(answer(kyiv));
    await old;
    expect(choose).not.toHaveBeenCalled();
    expect(hooks.setState).not.toHaveBeenCalled();

    const next = picker.pick("Lviv", choose);
    expect(calls[1]?.signal.aborted).toBe(false);
    calls[1]?.resolve(answer(lviv));
    await next;
    expect(choose).toHaveBeenCalledExactlyOnceWith(lviv);
    expect(hooks.setState.mock.calls).toEqual([[{ kind: "loading" }], [{ kind: "idle" }]]);
  });
});
