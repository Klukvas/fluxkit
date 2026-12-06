import type { EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onRouterTransitionStart } from "../instrumentation-client";
import { navigationFeedback } from "../lib/navigation-feedback-store";
import { NavigationFeedback, NavigationPendingBar } from "./navigation-feedback";

const hooks = vi.hoisted(() => ({
  hydrated: false,
  effects: [] as EffectCallback[],
  pathname: "/en/catalog",
  search: "page=1",
}));

vi.mock("next/navigation", () => ({
  usePathname: () => hooks.pathname,
  useSearchParams: () => new URLSearchParams(hooks.search),
}));

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    // Use the browser snapshot and flush effects after rendering, without adding a DOM dependency.
    useEffect: (...args: Parameters<typeof react.useEffect>) => {
      if (hooks.hydrated) hooks.effects.push(args[0]);
      else react.useEffect(...args);
    },
    useSyncExternalStore: (...args: Parameters<typeof react.useSyncExternalStore>) =>
      hooks.hydrated ? args[1]() : react.useSyncExternalStore(...args),
  };
});

const initialUrl = "https://shop.example/en/catalog?page=1";
const hiddenBar = 'aria-hidden="true" hidden="" class="fk-navigation-pending"';
const busyMain = /<main [^>]*aria-busy="true"/;

function render() {
  hooks.effects = [];
  return renderToStaticMarkup(
    <>
      <header>
        <NavigationPendingBar />
      </header>
      <NavigationFeedback>page content</NavigationFeedback>
    </>,
  );
}

describe("shell navigation feedback", () => {
  it("adds only a hidden decorative bar inside the first HTML header", () => {
    const html = render();
    expect(html).toContain(`<header><div ${hiddenBar}></div></header>`);
    expect(html).toContain(">page content</main>");
    expect(html).not.toContain("aria-busy");
  });
});

describe("hydrated navigation feedback", () => {
  let win: EventTarget & { location: URL };
  let cleanup: ReturnType<EffectCallback>;

  beforeEach(() => {
    vi.useFakeTimers();
    win = Object.assign(new EventTarget(), { location: new URL(initialUrl) });
    vi.stubGlobal("window", win);
    hooks.hydrated = true;
    hooks.pathname = "/en/catalog";
    hooks.search = "page=1";

    render();
    const [listen, detect] = hooks.effects;
    cleanup = listen?.();
    detect?.();
  });

  afterEach(() => {
    if (typeof cleanup === "function") cleanup();
    navigationFeedback.finish();
    hooks.hydrated = false;
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function commit(pathname: string, search: string) {
    hooks.pathname = pathname;
    hooks.search = search;
    render();
    const [, detect] = hooks.effects;
    if (!detect) throw new Error("Missing route completion effect");
    detect();
  }

  function expectIdle() {
    const html = render();
    expect(html).toContain(hiddenBar);
    expect(html).not.toContain("aria-busy");
  }

  it("marks the main busy on a router push, reveals at 200 ms, and clears on a pathname change", () => {
    onRouterTransitionStart("/en/p/demo-screwdriver", "push");
    vi.advanceTimersByTime(199);
    expect(render()).toContain(hiddenBar);
    expect(render()).toMatch(busyMain);

    vi.advanceTimersByTime(1);
    expect(render()).not.toContain(hiddenBar);
    expect(render()).toMatch(busyMain);

    commit("/en/p/demo-screwdriver", "");
    expectIdle();
  });

  it.each(["#main-content", ""])("ignores same-route traversal with fragment %j", (hash) => {
    win.location = new URL(initialUrl + hash);
    onRouterTransitionStart(win.location.href, "traverse");
    vi.advanceTimersByTime(200);
    expectIdle();
  });

  it("ignores a same-route push and an external destination", () => {
    onRouterTransitionStart("#main-content", "push");
    onRouterTransitionStart("https://other.example/en/catalog", "replace");
    vi.advanceTimersByTime(200);
    expectIdle();
  });

  it.each([0, 200])("clears a superseded navigation after %i ms on the current route", (delay) => {
    onRouterTransitionStart("/en/p/demo-screwdriver", "push");
    vi.advanceTimersByTime(delay);
    expect(render()).toMatch(busyMain);

    onRouterTransitionStart(initialUrl, "push");
    expectIdle();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears a fast query-only replace before the bar can reveal", () => {
    onRouterTransitionStart("?page=2", "replace");
    expect(render()).toMatch(busyMain);
    commit("/en/catalog", "page=1");
    expect(render()).toMatch(busyMain);
    commit("/en/catalog", "page=2");
    vi.advanceTimersByTime(200);
    expectIdle();
  });

  it("starts on Back/Forward to another route even when location already points there", () => {
    win.location = new URL("/en/cart", initialUrl);
    onRouterTransitionStart(win.location.href, "traverse");
    expect(render()).toMatch(busyMain);
    commit("/en/cart", "");
    expectIdle();
  });

  it("times out when the route never commits", () => {
    onRouterTransitionStart("/en/cart", "push");
    vi.advanceTimersByTime(9_999);
    expect(render()).not.toContain(hiddenBar);
    expect(render()).toMatch(busyMain);
    vi.advanceTimersByTime(1);
    expectIdle();
  });

  it("clears on pagehide and cancels the reveal timer", () => {
    onRouterTransitionStart("/en/cart", "push");
    win.dispatchEvent(new Event("pagehide"));
    vi.advanceTimersByTime(200);
    expectIdle();
  });
});
