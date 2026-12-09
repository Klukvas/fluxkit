import { createTranslator } from "@fluxkit/ui";
import type { EffectCallback } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCartStore, type CartStore } from "../lib/cart-store";
import { isFocusLost } from "../lib/focus-lost";
import { json, settle, stagedClient } from "../lib/test-fetch";
import { cartLine, cartOf } from "../lib/test-fixtures";
import { messagesByLocale } from "../messages";
import { CartPage } from "./cart-page";

// Match the existing controller specs: persist hooks and flush real effects after the
// host tree changes. The project has no Testing Library or DOM environment dependency.
const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  effects: [] as (() => void)[],
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  function memo<T>(make: () => T, deps: readonly unknown[]): T {
    const index = hooks.cursor++;
    const prior = hooks.slots[index] as { value: T; deps: readonly unknown[] } | undefined;
    if (prior && deps.every((value, i) => Object.is(value, prior.deps[i]))) return prior.value;
    const value = make();
    hooks.slots[index] = { value, deps };
    return value;
  }
  function effect(run: EffectCallback, deps: readonly unknown[]) {
    memo(() => hooks.effects.push(() => run()), deps);
  }
  return {
    ...react,
    useMemo: memo,
    useCallback: <T,>(callback: T, deps: readonly unknown[]) => memo(() => callback, deps),
    useRef: <T,>(initial: T) => memo(() => ({ current: initial }), []),
    useState: <T,>(initial: T) => {
      const state = memo(() => ({ value: initial }), []);
      return [
        state.value,
        (value: T) => {
          state.value = value;
        },
      ];
    },
    useEffect: effect,
    useLayoutEffect: effect,
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./i18n-provider", () => ({
  useI18n: () => ({ locale: "en", t: createTranslator(messagesByLocale.en, "en") }),
}));
let store: CartStore;
vi.mock("./session-provider", async (original) => ({
  ...(await original<typeof import("./session-provider")>()),
  useCart: () => ({ store, state: store.getState() }),
}));

class HostElement {
  tabIndex = -1;
  isContentEditable = false;
  role: string | null = null;
  constructor(
    readonly tagName: string,
    readonly parent: HostElement | null = null,
  ) {}
  contains(node: HostElement): boolean {
    return node === this || (node.parent !== null && this.contains(node.parent));
  }
  getAttribute(name: string) {
    return name === "role" ? this.role : null;
  }
  /** Line title links by selector, for the focus that goes on after a removal (review Q8b). */
  readonly found = new Map<string, HostElement>();
  querySelector(selector: string): HostElement | null {
    return this.found.get(selector) ?? null;
  }
  focus() {
    host.activeElement = this;
  }
}
const body = new HostElement("BODY");
const main = new HostElement("MAIN", body);
const region = new HostElement("DIV", main);
const heading = new HostElement("H1", region);
const reason = new HostElement("P", region);
const host = {
  body,
  activeElement: null as HostElement | null,
  querySelector: () => region,
  getElementById: (id: string) => (id === "cart-heading" ? heading : reason),
};
let api: ReturnType<typeof stagedClient>;
function render() {
  hooks.cursor = 0;
  const tree = CartPage({ exponent: 2, imageHosts: [] });
  hooks.effects.splice(0).forEach((effect) => effect());
  return tree;
}
async function load(lines = [cartLine("one")]) {
  const pending = store.refresh();
  api.calls[0]?.answer(json(cartOf(lines)));
  await pending;
  const tree = render();
  // The page refreshes on arrival, independently of the removal under test.
  api.calls[1]?.answer(json(cartOf(lines)));
  await settle();
  render();
  return tree;
}
async function answerRemoval(lines: ReturnType<typeof cartLine>[] = []) {
  const call = api.calls.find((call) => call.method === "DELETE");
  expect(call).toBeDefined();
  call?.answer(json(cartOf(lines)));
  await settle();
  render();
}
beforeEach(() => {
  hooks.slots = [];
  hooks.effects = [];
  api = stagedClient();
  store = createCartStore({ client: api.client, locale: "en", events: new EventTarget() });
  host.activeElement = body;
  vi.stubGlobal("document", host);
  vi.stubGlobal("HTMLElement", HostElement);
});
afterEach(() => vi.unstubAllGlobals());

describe("cart focus after Safari pointer activation", () => {
  it.each([
    { tag: "BUTTON" },
    { tag: "A" },
    { tag: "INPUT" },
    { tag: "SELECT" },
    { tag: "TEXTAREA" },
    { tag: "SUMMARY" },
    { tag: "DIALOG" },
    { tag: "DIV", role: "button" },
    { tag: "DIV", role: "dialog" },
    { tag: "DIV", role: "textbox" },
    { tag: "DIV", editable: true },
    { tag: "DIV", tabIndex: 0 },
  ])("does not recover from an interactive ancestor (%j)", (control) => {
    const ancestor = new HostElement(control.tag, body);
    ancestor.role = control.role ?? null;
    ancestor.isContentEditable = control.editable ?? false;
    ancestor.tabIndex = control.tabIndex ?? -1;
    ancestor.focus();
    expect(isFocusLost(new HostElement("DIV", ancestor) as unknown as Element)).toBe(false);
  });

  it("ignores a non-interactive container outside the cart", () => {
    new HostElement("MAIN", body).focus();
    expect(isFocusLost(region as unknown as Element)).toBe(false);
  });

  it.each([main, region, body, null])(
    "focuses the heading after local last removal (%#)",
    async (focused) => {
      const tree = await load();
      host.activeElement = focused;
      tree.props.onRemove("one");
      render();
      expect(host.activeElement).toBe(focused);
      await answerRemoval();
      expect(host.activeElement === heading).toBe(true);
    },
  );

  it.each(["BUTTON", "A", "INPUT", "DIALOG"])(
    "keeps focus on another %s during removal",
    async (tag) => {
      const tree = await load();
      host.activeElement = main;
      tree.props.onRemove("one");
      const other = new HostElement(tag, body);
      other.focus();
      await answerRemoval();
      expect(host.activeElement).toBe(other);
    },
  );

  it("keeps focus on another line's button", async () => {
    const tree = await load([cartLine("one"), cartLine("two")]);
    host.activeElement = main;
    tree.props.onRemove("one");
    const button = new HostElement("BUTTON", region);
    button.focus();
    await answerRemoval([cartLine("two")]);
    expect(host.activeElement).toBe(button);
  });

  it.each([main, region, body, null])(
    "focuses the next line's title after a local removal that leaves lines (review Q8b, %#)",
    async (focused) => {
      vi.stubGlobal("CSS", { escape: (value: string) => value });
      const titleThree = new HostElement("A", region);
      region.found.set('[data-cart-undo-line="three"]', titleThree);
      try {
        const tree = await load([cartLine("one"), cartLine("two"), cartLine("three")]);
        host.activeElement = focused;
        tree.props.onRemove("two");
        render();
        await answerRemoval([cartLine("one"), cartLine("three")]);
        expect(host.activeElement === titleThree).toBe(true);
      } finally {
        region.found.clear();
      }
    },
  );

  it("moves no focus when another tab removes a line", async () => {
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    const titleTwo = new HostElement("A", region);
    region.found.set('[data-cart-undo-line="two"]', titleTwo);
    try {
      await load([cartLine("one"), cartLine("two")]);
      host.activeElement = main;
      const pending = store.refresh();
      api.calls.at(-1)?.answer(json(cartOf([cartLine("two")])));
      await pending;
      render();
      expect(host.activeElement).toBe(main);
    } finally {
      region.found.clear();
    }
  });

  it.each([main, body, null])(
    "does not focus after another tab empties the cart (%#)",
    async (focused) => {
      await load();
      host.activeElement = focused;
      const pending = store.refresh();
      api.calls.at(-1)?.answer(json(cartOf([])));
      await pending;
      render();
      expect(host.activeElement).toBe(focused);
    },
  );

  it.each([true, false])(
    "focuses a new checkout reason only if focus was lost (%s)",
    async (lost) => {
      await load();
      const field = new HostElement("INPUT", region);
      host.activeElement = lost ? main : field;
      const pending = store.refresh();
      api.calls
        .at(-1)
        ?.answer(json(cartOf([cartLine("one", { insufficientStock: true, maxQuantity: 0 })])));
      await pending;
      render();
      expect(host.activeElement === (lost ? reason : field)).toBe(true);
    },
  );
});
