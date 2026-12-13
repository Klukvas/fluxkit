import type { SavedAddress } from "@fluxkit/api-client";
import { createTranslator, type Locale } from "@fluxkit/ui";
import type { EffectCallback, FormEvent, ReactElement, SetStateAction } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAccountStore, type AccountStore } from "../lib/account-store";
import { createCartStore, type CartStore } from "../lib/cart-store";
import {
  CHECKOUT_DRAFT_KEY,
  browserCheckoutDraftStorage,
  clearCheckoutDraft,
  clearDraftWhenSessionEnds,
  saveCheckoutDraft,
} from "../lib/checkout-draft";
import { SHIPPING_METHOD_FIELD } from "../lib/checkout-form";
import { json, problem, settle, stagedClient, type PendingCall } from "../lib/test-fetch";
import {
  cartLine,
  cartOf,
  customer,
  shippingOption,
  shippingOptionsOf,
} from "../lib/test-fixtures";
import { messagesByLocale } from "../messages";
import { CheckoutPage, type CheckoutPageViewProps } from "./checkout-page";
import type { SaveAddressCheckbox } from "./save-address-checkbox";
import { SavedAddressChoice } from "./saved-address-choice";
import { findElements } from "./test-helpers";

// Like the checkout-sections specs, drive the real component callbacks and effect lifetimes
// without a DOM. Fetch, tab storage and the shop's preference are the substituted boundaries.
const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  effects: [] as (() => void)[],
  cleanups: new Map<number, () => void>(),
  dirty: false,
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  function memo<T>(make: () => T, deps?: readonly unknown[]): T {
    const index = hooks.cursor++;
    const prior = hooks.slots[index] as
      { value: T; deps: readonly unknown[] | undefined } | undefined;
    const previousDeps = prior?.deps;
    if (prior && previousDeps && deps?.every((value, i) => Object.is(value, previousDeps[i])))
      return prior.value;
    const value = make();
    hooks.slots[index] = { value, deps };
    return value;
  }
  return {
    ...react,
    useMemo: memo,
    useCallback: <T,>(callback: T, deps: readonly unknown[]) => memo(() => callback, deps),
    useRef: <T,>(initial: T) => memo(() => ({ current: initial }), []),
    useState: <T,>(initial: T | (() => T)) =>
      memo(() => {
        let value = typeof initial === "function" ? (initial as () => T)() : initial;
        function set(update: SetStateAction<T>) {
          const next =
            typeof update === "function" ? (update as (previous: T) => T)(value) : update;
          hooks.dirty ||= !Object.is(value, next);
          value = next;
        }
        return () => [value, set] as const;
      }, [])(),
    useEffect: (effect: EffectCallback, deps?: readonly unknown[]) =>
      memo(() => {
        const index = hooks.cursor - 1;
        hooks.effects.push(() => {
          hooks.cleanups.get(index)?.();
          const cleanup = effect();
          if (typeof cleanup === "function") hooks.cleanups.set(index, cleanup);
          else hooks.cleanups.delete(index);
        });
      }, deps),
    useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
  };
});

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const preferences = vi.hoisted(() => ({ defaultChecked: undefined as boolean | undefined }));
vi.mock("../config/checkout-preferences", async (original) => {
  const { checkoutPreferences } = await original<typeof import("../config/checkout-preferences")>();
  return {
    checkoutPreferences: {
      get saveAddressDefaultChecked() {
        return preferences.defaultChecked ?? checkoutPreferences.saveAddressDefaultChecked;
      },
    },
  };
});

let locale: Locale;
let cart: CartStore;
let account: AccountStore;
let client: ReturnType<typeof stagedClient>["client"];
const translate = {
  en: createTranslator(messagesByLocale.en, "en"),
  uk: createTranslator(messagesByLocale.uk, "uk"),
};
vi.mock("./i18n-provider", () => ({ useI18n: () => ({ locale, t: translate[locale] }) }));
vi.mock("./session-provider", async (original) => ({
  ...(await original<typeof import("./session-provider")>()),
  useStoreClient: () => client,
  useAccount: () => ({ store: account, state: account.getState() }),
  useCart: () => ({ store: cart, state: cart.getState() }),
}));

const ada = customer({
  id: "00000000-0000-4000-8000-000000000001",
  email: "ada@example.test",
  firstName: "Ada",
  phone: "+380501234567",
});
const ben = customer({
  id: "00000000-0000-4000-8000-000000000002",
  email: "ben@example.test",
  firstName: "Ben",
  phone: "+380671234567",
});
const STREET = "2 Example Street";
const LINE1 = "shippingAddress.line1";
const saved: SavedAddress = {
  id: "courier",
  kind: "address",
  isDefault: true,
  lastUsedAt: "2026-12-03",
  createdAt: "2026-12-03",
  address: { countryCode: "UA", city: "Kyiv", line1: STREET },
  pickupPoint: null,
};
const replacement: SavedAddress = {
  ...saved,
  id: "alternate",
  address: { countryCode: "UA", city: "Lviv", line1: "41 Example Road" },
};
const book = (items: SavedAddress[], limit = 20) =>
  json({ items, limit, pickupProviders: [], courierCountries: ["UA"] });
const cartAnswer = cartOf([cartLine("a")]);
const methods = shippingOptionsOf([shippingOption("courier"), shippingOption("other")]);

function unmount() {
  for (const cleanup of hooks.cleanups.values()) cleanup();
  hooks.cleanups.clear();
  hooks.slots = [];
  hooks.effects = [];
}

afterEach(() => {
  unmount();
  vi.unstubAllGlobals();
  router.replace.mockReset();
  preferences.defaultChecked = undefined;
});

function draw() {
  for (let count = 0; count < 15; count++) {
    hooks.cursor = 0;
    hooks.dirty = false;
    const { props } = CheckoutPage({ exponent: 2 }) as ReactElement<CheckoutPageViewProps>;
    for (const effect of hooks.effects.splice(0)) effect();
    if (!hooks.dirty) return props;
  }
  throw new Error("Checkout did not settle");
}

function radios(view: ReturnType<typeof draw>): [unknown, unknown][] {
  const choice = view.savedAddressChoice as ReactElement<Parameters<typeof SavedAddressChoice>[0]>;
  const tree = SavedAddressChoice(choice.props);
  return findElements(tree, (node) => node.props.type === "radio").map((node) => [
    node.props.value,
    node.props.checked,
  ]);
}

function selectNew(view: ReturnType<typeof draw>) {
  const choice = view.savedAddressChoice as ReactElement<Parameters<typeof SavedAddressChoice>[0]>;
  const [radio] = findElements(
    SavedAddressChoice(choice.props),
    (node) => node.props.type === "radio" && node.props.value === "new",
  );
  expect(radio).toBeDefined();
  (radio?.props.onChange as () => void)();
}

function saveCheckbox(view: ReturnType<typeof draw>) {
  return view.saveAddressCheckbox as ReactElement<Parameters<typeof SaveAddressCheckbox>[0]>;
}

function setup() {
  const tab = new Map<string, string>();
  vi.stubGlobal("window", {
    sessionStorage: {
      getItem: (key: string) => tab.get(key) ?? null,
      setItem: (key: string, value: string) => void tab.set(key, value),
      removeItem: (key: string) => void tab.delete(key),
    },
  });
  vi.stubGlobal("document", { getElementById: () => null });
  locale = "en";
  const { client: staged, calls } = stagedClient();
  client = staged;
  const named = (path: string) => calls.filter(({ url }) => url.split("?")[0] === path);
  const accountReads = () => named("/store/account/me");
  const books = () => named("/store/account/addresses");
  const checkouts = () => named("/store/checkout");
  const answered = new Set<PendingCall>();

  async function pump() {
    for (let round = 0; round < 12; round++) {
      const view = draw();
      if (
        view.paymentMethods?.pending === true &&
        named("/store/checkout/payment-methods").every((call) => answered.has(call))
      ) {
        view.onRetryPaymentMethods?.();
      }
      let dirty = false;
      for (const [path, response] of [
        ["/store/cart", () => json(cartAnswer)],
        ["/store/shipping/options", () => json(methods)],
        [
          "/store/checkout/payment-methods",
          () => json({ manualFallback: true, methods: [], reasons: [] }),
        ],
      ] as const) {
        for (const call of named(path)) {
          if (answered.has(call)) continue;
          answered.add(call);
          call.answer(response());
          dirty = true;
        }
      }
      if (!dirty) return view;
      await settle();
    }
    throw new Error("Checkout requests did not settle");
  }

  function startStores() {
    account = createAccountStore({ client });
    cart = createCartStore({ client, locale, events: new EventTarget() });
    account.start();
    cart.start();
  }

  async function mount(person: typeof ada) {
    startStores();
    const loading = await pump();
    for (const call of accountReads()) call.answer(json({ customer: person }));
    await settle();
    return { loading, view: await pump() };
  }

  return { tab, startStores, mount, books, checkouts, pump, named, accountReads };
}

describe("checkout summary interactions", () => {
  it("reopens a collapsed summary for a new price notice and respects the next toggle", async () => {
    const { mount } = setup();
    const { view } = await mount(ada);
    view.onSummaryOpenChange?.(false);
    expect(draw().summaryOpen).toBe(false);
    cart.applyCart(
      cartOf([
        cartLine("a", {
          notices: [{ code: "price_changed", previousAmount: { currency: "UAH", amount: 1500 } }],
        }),
      ]),
    );
    expect(draw().summaryOpen).toBeUndefined();
    draw().onSummaryOpenChange?.(false);
    expect(draw().summaryOpen).toBe(false);
  });

  it("reopens for a total-only change, focuses the alert once it mounts, and clears the resolved failure", async () => {
    const { mount, pump, checkouts } = setup();
    const { view } = await mount(ada);
    view.onValueChange("shippingAddress.city", "Kyiv");
    view.onValueChange(LINE1, STREET);
    await pump();
    view.onSummaryOpenChange?.(false);
    const ready = await pump();
    expect(ready.summaryOpen).toBe(false);
    const submitted = ready.onSubmit({
      preventDefault: vi.fn(),
    } as unknown as FormEvent<HTMLFormElement>);
    await vi.waitFor(() => expect(checkouts()).toHaveLength(1));
    checkouts()[0]?.answer(
      problem(409, "cart_changed", {
        cart: { ...cartAnswer, total: { currency: "UAH", amount: cartAnswer.total.amount + 100 } },
      }),
    );
    await submitted;
    const pending = draw();
    expect(pending.summaryOpen).toBeUndefined();
    expect(pending.failure?.messageKey).toBe("errors.cart_changed");
    expect(pending.hideFormSummary).toBe(true);

    const alert = { scrollIntoView: vi.fn(), focus: vi.fn() };
    vi.stubGlobal("document", {
      getElementById: (id: string) => (id === "checkout-confirm-alert" ? alert : null),
    });
    await pump();
    expect(alert.scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "center" });
    expect(alert.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    draw().onSummaryOpenChange?.(false);
    const collapsed = draw();
    expect(collapsed.summaryOpen).toBe(false);
    expect(alert.focus).toHaveBeenCalledTimes(1);
    collapsed.onConfirmTotal();
    expect(draw().failure).toBeNull();
  });
});

describe("checkout saved-address interactions", () => {
  it("does not send the shop's opt-in default while revalidating an opted-out account", async () => {
    preferences.defaultChecked = true;
    const { mount, pump, accountReads, checkouts, tab } = setup();
    const { view } = await mount(ada);
    expect(saveCheckbox(view).props.checked).toBe(true);
    saveCheckbox(view).props.onChange(false);
    await pump();
    expect(tab.get(CHECKOUT_DRAFT_KEY)).toContain('"saveAddress":"false"');

    unmount(); // The checkout remounts while the layout still holds Ada's cached account.
    const pending = await pump();
    expect(accountReads().at(-1)?.init.cache).toBe("no-store");
    expect(renderToStaticMarkup(pending.saveAddressCheckbox)).toBe("");
    for (const [field, value] of Object.entries({
      email: ada.email,
      phone: "+380501234567",
      firstName: "Ada",
      lastName: "Example",
      "shippingAddress.city": "Kyiv",
      [LINE1]: STREET,
    })) {
      pending.onValueChange(field, value);
    }
    await pump(); // Let the changed delivery values schedule payment discovery.
    const ready = await pump();
    const submit = ready.onSubmit({
      preventDefault: vi.fn(),
    } as unknown as FormEvent<HTMLFormElement>);
    await vi.waitFor(() => {
      expect(draw().failure).toBeNull();
      expect(checkouts()).toHaveLength(1);
    });
    const request = checkouts()[0];
    request?.fail(new TypeError("Failed to fetch"));
    await submit;
    expect(request?.body).toMatchObject({ email: ada.email });
    expect(request?.body).not.toHaveProperty("saveAddress");

    accountReads()
      .at(-1)
      ?.answer(json({ customer: ada }));
    await settle();
    expect(saveCheckbox(await pump()).props.checked).toBe(false);
  });

  it("revalidates before restoring an owned draft when navigation keeps the cached account", async () => {
    const { mount, books, pump, accountReads, tab } = setup();
    await mount(ada);
    books()[0]?.answer(book([saved]));
    await settle();
    expect((await pump()).values[LINE1]).toBe(STREET);
    expect(tab.get(CHECKOUT_DRAFT_KEY)).toContain(ada.email);
    const readsBeforeReturn = accountReads().length;

    unmount(); // The locale layout stays mounted. Another tab changes the account cookie to Ben.
    const pending = await pump();
    expect(pending.values).toMatchObject({ email: "", [LINE1]: "" });
    expect(books()).toHaveLength(1);
    expect(accountReads()).toHaveLength(readsBeforeReturn + 1);
    expect(accountReads().at(-1)?.init.cache).toBe("no-store");
    accountReads()
      .at(-1)
      ?.answer(json({ customer: ben }));
    await settle();

    const next = await pump();
    expect(next.values).toMatchObject({ email: ben.email, [LINE1]: "" });
    expect(tab.get(CHECKOUT_DRAFT_KEY)).not.toContain(ada.email);
  });

  it.each(["guest", "signed-in"] as const)(
    "keeps typed text, deliberate clears and the method when a %s draft resolves late",
    async (session) => {
      const { startStores, pump, accountReads } = setup();
      saveCheckoutDraft(
        browserCheckoutDraftStorage(),
        {
          values: { email: "old@example.test", firstName: "Old name", [LINE1]: STREET },
          methodCode: "courier",
        },
        Date.now(),
        session === "guest" ? null : ada.id,
      );
      startStores();
      const view = await pump();
      expect(view.values[SHIPPING_METHOD_FIELD]).toBe("courier");
      view.onValueChange("email", "new@example.test");
      view.onValueChange("firstName", "Temporary name");
      view.onValueChange("firstName", "");
      view.onSelectMethod("other");
      for (const call of accountReads()) {
        call.answer(
          session === "guest" ? problem(401, "unauthenticated") : json({ customer: ada }),
        );
      }
      await settle();
      expect((await pump()).values).toMatchObject({
        email: "new@example.test",
        firstName: "",
        [LINE1]: STREET,
        [SHIPPING_METHOD_FIELD]: "other",
      });
    },
  );

  it("does not consume an owned draft when the first account read returns 503", async () => {
    const { startStores, accountReads, pump, tab } = setup();
    saveCheckoutDraft(
      browserCheckoutDraftStorage(),
      { values: { [LINE1]: STREET }, methodCode: "courier" },
      Date.now(),
      ada.id,
    );
    const draft = tab.get(CHECKOUT_DRAFT_KEY);
    startStores();
    await pump();
    for (const call of accountReads()) call.answer(problem(503, "unavailable"));
    await settle();
    expect((await pump()).values[LINE1]).toBe("");
    expect(tab.get(CHECKOUT_DRAFT_KEY)).toBe(draft);

    const refresh = account.refresh();
    accountReads()
      .at(-1)
      ?.answer(json({ customer: ada }));
    await refresh;
    expect((await pump()).values[LINE1]).toBe(STREET);
  });

  it.each(["503", "network"] as const)(
    "keeps an owned draft unread after a %s account failure and restores it on confirmation",
    async (failure) => {
      const { mount, books, accountReads, pump, tab } = setup();
      await mount(ada);
      books()[0]?.answer(book([saved]));
      await settle();
      expect((await pump()).values[LINE1]).toBe(STREET);
      const draft = tab.get(CHECKOUT_DRAFT_KEY);
      const readsBeforeReturn = accountReads().length;
      const stop = clearDraftWhenSessionEnds(account, () =>
        clearCheckoutDraft(browserCheckoutDraftStorage()),
      );
      try {
        unmount();
        expect((await pump()).values[LINE1]).toBe("");
        expect(accountReads()).toHaveLength(readsBeforeReturn + 1);
        const pending = accountReads().at(-1);
        if (failure === "503") pending?.answer(problem(503, "unavailable"));
        else pending?.fail(new TypeError("Failed to fetch"));
        await settle();
        expect((await pump()).values[LINE1]).toBe("");
        expect(tab.get(CHECKOUT_DRAFT_KEY)).toBe(draft);

        const refresh = account.refresh();
        accountReads()
          .at(-1)
          ?.answer(json({ customer: ada }));
        await refresh;
        expect((await pump()).values).toMatchObject({ email: ada.email, [LINE1]: STREET });
      } finally {
        stop();
      }
    },
  );

  it("does not restore A's contact or place after another tab switches the account and this tab reloads", async () => {
    const { mount, books, pump, tab } = setup();
    await mount(ada);
    const first = books()[0];
    expect(first).toBeDefined();
    first?.answer(book([saved]));
    await settle();
    expect((await pump()).values[LINE1]).toBe(STREET);
    expect(tab.get(CHECKOUT_DRAFT_KEY)).toContain(STREET);

    unmount(); // Another tab changed the shared session cookie, but this tab keeps its storage.
    const { loading, view } = await mount(ben);
    expect(loading.values[LINE1]).toBe("");
    expect(view.values).toMatchObject({ email: ben.email, firstName: "Ben", [LINE1]: "" });
    books()[1]?.answer(book([replacement]));
    await settle();
    const next = await pump();
    expect(next.values[LINE1]).toBe(replacement.address?.line1);
    expect(radios(next)).toEqual([
      ["alternate", true],
      ["new", false],
    ]);
  });

  it("clears every old contact and delivery value before a new guest edit can persist", async () => {
    const { mount, books, named, pump, tab } = setup();
    await mount(ada);
    books()[0]?.answer(book([saved]));
    await settle();
    let view = await pump();
    expect(view.values).toMatchObject({ email: ada.email, [LINE1]: STREET });
    const signOut = account.logout();
    named("/store/account/logout")[0]?.answer(new Response(null, { status: 204 }));
    expect(await signOut).toMatchObject({ status: "ok" });
    view = await pump();
    expect(view.values).toMatchObject({
      email: "",
      phone: "",
      firstName: "",
      lastName: "",
      [LINE1]: "",
      "shippingAddress.city": "",
    });
    expect(tab.has(CHECKOUT_DRAFT_KEY)).toBe(false);
    view.onValueChange(LINE1, "New guest street");
    await pump();
    expect(tab.get(CHECKOUT_DRAFT_KEY)).toContain("New guest street");
    expect(tab.get(CHECKOUT_DRAFT_KEY)).not.toContain(ada.email);
    expect(tab.get(CHECKOUT_DRAFT_KEY)).not.toContain(STREET);
  });

  it("replaces the in-memory values when the mounted account changes directly", async () => {
    const { mount, books, named, pump, tab } = setup();
    await mount(ada);
    books()[0]?.answer(book([saved]));
    await settle();
    expect((await pump()).values[LINE1]).toBe(STREET);

    const refresh = account.refresh();
    named("/store/account/me")
      .at(-1)
      ?.answer(json({ customer: ben }));
    await refresh;
    expect((await pump()).values).toMatchObject({
      email: ben.email,
      firstName: "Ben",
      [LINE1]: "",
    });
    expect(tab.get(CHECKOUT_DRAFT_KEY)).not.toContain(ada.email);
    books()[1]?.answer(book([replacement]));
    await settle();
    const view = await pump();
    expect(view.values[LINE1]).toBe(replacement.address?.line1);
    expect(radios(view)).toEqual([
      ["alternate", true],
      ["new", false],
    ]);
  });

  it("replays the same key and body even when the pending book read fills before the retry", async () => {
    const { mount, books, checkouts, pump } = setup();
    let { view } = await mount(ada);
    expect(books()).toHaveLength(1);
    view.onValueChange("shippingAddress.city", "Kyiv");
    view.onValueChange(LINE1, STREET);
    view.onValueChange("saveAddress", "true");
    await pump();
    unmount();
    ({ view } = await mount(ada));
    expect(books()).toHaveLength(2);
    const submit = (page: typeof view) =>
      page.onSubmit({ preventDefault: vi.fn() } as unknown as FormEvent<HTMLFormElement>);
    const firstSubmit = submit(view);
    await vi.waitFor(() => expect(checkouts()).toHaveLength(1));
    expect(checkouts()[0]?.body).toMatchObject({ saveAddress: true });
    checkouts()[0]?.fail(new TypeError("Failed to fetch"));
    await firstSubmit;
    // The full response is from the read that began before the first submit.
    books()[1]?.answer(book([saved], 1));
    await settle();
    view = await pump();
    expect(view.saveAddressCheckbox).toMatchObject({
      props: { context: { addressBookFull: true } },
    });
    const retry = submit(view);
    await vi.waitFor(() => expect(checkouts()).toHaveLength(2));
    expect(checkouts()[1]?.headers.get("Idempotency-Key")).toBe(
      checkouts()[0]?.headers.get("Idempotency-Key"),
    );
    expect(checkouts()[1]?.body).toEqual(checkouts()[0]?.body);
    checkouts()[1]?.answer(json({ order: { number: "7K3M-9QX2", status: "awaiting_payment" } }));
    await retry;
    expect(router.replace).toHaveBeenCalledWith("/en/account/orders/7K3M-9QX2");
  });

  it.each([true, false])("reuses the unchecked retry body (default %s)", async (defaultChecked) => {
    preferences.defaultChecked = defaultChecked;
    const { mount, books, checkouts, pump } = setup();
    const { view } = await mount(ada);
    view.onValueChange("shippingAddress.city", "Kyiv");
    view.onValueChange(LINE1, STREET);
    await pump();
    unmount();
    const restored = (await mount(ada)).view;
    expect(saveCheckbox(restored).props.checked).toBe(defaultChecked);
    saveCheckbox(restored).props.onChange(false);
    const ready = await pump();
    const submit = (page: typeof view) =>
      page.onSubmit({ preventDefault: vi.fn() } as unknown as FormEvent<HTMLFormElement>);
    const first = submit(ready);
    await vi.waitFor(() => expect(checkouts()).toHaveLength(1));
    const key = checkouts()[0]?.headers.get("Idempotency-Key");
    expect(key).toBeTruthy();
    expect(checkouts()[0]?.body).not.toHaveProperty("saveAddress");
    checkouts()[0]?.fail(new TypeError("Failed to fetch"));
    await first;

    saveCheckbox(await pump()).props.onChange(true);
    books()[1]?.answer(book([saved], 1));
    await settle();
    const full = await pump();
    expect(full.saveAddressCheckbox).toMatchObject({
      props: { checked: true, context: { addressBookFull: true } },
    });
    const second = submit(full);
    await vi.waitFor(() => expect(checkouts()).toHaveLength(2));
    expect(checkouts()[1]?.headers.get("Idempotency-Key")).toBe(key);
    expect(checkouts()[1]?.body).toEqual(checkouts()[0]?.body);
    checkouts()[1]?.fail(new TypeError("Failed to fetch"));
    await second;

    unmount();
    const reloaded = (await mount(ada)).view;
    expect(reloaded.saveAddressCheckbox).toMatchObject({
      props: { checked: true, context: { addressBookFull: false } },
    });
    const third = submit(reloaded);
    await vi.waitFor(() => expect(checkouts()).toHaveLength(3));
    expect(checkouts()[2]?.headers.get("Idempotency-Key")).toBe(key);
    expect(checkouts()[2]?.body).toEqual(checkouts()[0]?.body);
    checkouts()[2]?.fail(new TypeError("Failed to fetch"));
    await third;
  });

  it.each(["field edit", "method switch", "sign-out"] as const)(
    "discards a pending book after a %s without changing fields or radios",
    async (interaction) => {
      const { mount, books, named, pump } = setup();
      let { view } = await mount(ada);
      expect(books()).toHaveLength(1);
      expect(view.values[SHIPPING_METHOD_FIELD]).toBe("courier");
      if (interaction === "field edit") {
        // Restoring an empty field still counts as a deliberate edit.
        view.onValueChange(LINE1, "Typed street");
        (await pump()).onValueChange(LINE1, "");
      } else if (interaction === "method switch") {
        view.onSelectMethod("other");
        // The reply can win the race with React's render of the new method. The click itself must invalidate it.
        books()[0]?.answer(book([saved]));
        await settle();
      } else {
        const signOut = account.logout();
        named("/store/account/logout")[0]?.answer(problem(401, "unauthenticated"));
        await signOut;
        expect(books()[0]?.init.signal?.aborted).toBe(true);
      }
      view = await pump();
      const before = { ...view.values };
      expect(radios(view)).toEqual([]);
      if (interaction !== "method switch") books()[0]?.answer(book([saved]));
      await settle();
      view = await pump();
      expect(view.values).toEqual(before);
      expect(radios(view)).toEqual([]);
    },
  );

  it("leaves New address selected and delivery blank when an in-flight book reread resolves", async () => {
    const { mount, books, pump } = setup();
    await mount(ada);
    books()[0]?.answer(book([saved]));
    await settle();
    expect(radios(await pump())).toEqual([
      ["courier", true],
      ["new", false],
    ]);
    locale = "uk"; // A different locale starts a book reread while the existing choices are still rendered.
    const current = await pump();
    expect(books()).toHaveLength(2);
    selectNew(current);
    const before = await pump();
    expect(radios(before)).toEqual([
      ["courier", false],
      ["new", true],
    ]);
    expect(before.values[LINE1]).toBe("");
    books()[1]?.answer(book([replacement]));
    await settle();
    const after = await pump();
    expect(after.values).toEqual(before.values);
    expect(radios(after)).toEqual(radios(before));
  });
});
