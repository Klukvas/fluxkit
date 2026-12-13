import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useInView, useViewState, type ViewState } from "./sticky-buy-bar";

// The hooks run as plain functions: `useState` keeps one slot and `useEffect` runs at once and keeps its cleanup, so the
// test drives the observers' callbacks directly, without a DOM or a renderer.
const hooks = vi.hoisted(() => ({
  state: undefined as unknown,
  cleanups: [] as Array<() => void>,
}));

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useState: <T>(initial: T) => {
      if (hooks.state === undefined) hooks.state = initial;
      return [
        hooks.state,
        (next: T) => {
          hooks.state = next;
        },
      ];
    },
    useEffect: (effect: import("react").EffectCallback) => {
      const cleanup = effect();
      if (typeof cleanup === "function") hooks.cleanups.push(cleanup);
    },
  };
});

class FakeObserver {
  static instances: FakeObserver[] = [];
  readonly observed: Element[] = [];
  disconnected = false;

  constructor(
    readonly callback: (entries: IntersectionObserverEntry[]) => void,
    readonly options?: IntersectionObserverInit,
  ) {
    FakeObserver.instances.push(this);
  }

  observe(element: Element) {
    this.observed.push(element);
  }

  disconnect() {
    this.disconnected = true;
  }

  report(...intersecting: boolean[]) {
    this.callback(
      intersecting.map((isIntersecting) => ({ isIntersecting }) as IntersectionObserverEntry),
    );
  }
}

const element = {} as Element;
const ref = { current: element };

/** The plain viewport observer and the one whose root reaches far below the screen. */
function observers() {
  const [view, extended] = FakeObserver.instances;
  if (view === undefined || extended === undefined) throw new Error("expected two observers");
  return { view, extended };
}

function current() {
  return hooks.state as ViewState | null;
}

beforeEach(() => {
  hooks.state = undefined;
  hooks.cleanups = [];
  FakeObserver.instances = [];
  vi.stubGlobal("IntersectionObserver", FakeObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useViewState", () => {
  it("watches the element with a plain observer and one whose root extends far below the screen", () => {
    useViewState(ref);
    const { view, extended } = observers();
    expect(view.observed).toEqual([element]);
    expect(view.options?.rootMargin).toBeUndefined();
    expect(extended.observed).toEqual([element]);
    expect(extended.options?.rootMargin).toMatch(/^0px 0px \d{6,}px 0px$/);
  });

  it("stays null until both observers have reported", () => {
    expect(useViewState(ref)).toBeNull();
    const { view, extended } = observers();
    view.report(false);
    expect(current()).toBeNull();
    extended.report(true);
    expect(current()).toEqual({ inView: false, above: false });
  });

  it("reports an element on screen as in view, not above", () => {
    useViewState(ref);
    const { view, extended } = observers();
    view.report(true);
    extended.report(true);
    expect(current()).toEqual({ inView: true, above: false });
  });

  it("reports an element that was scrolled past as above the screen", () => {
    useViewState(ref);
    const { view, extended } = observers();
    view.report(true);
    extended.report(true);
    view.report(false);
    extended.report(false);
    expect(current()).toEqual({ inView: false, above: true });
  });

  it("notices a jump from below the screen to above it, where the plain observer stays silent", () => {
    useViewState(ref);
    const { view, extended } = observers();
    view.report(false);
    extended.report(true);
    expect(current()).toEqual({ inView: false, above: false });
    extended.report(false);
    expect(current()).toEqual({ inView: false, above: true });
  });

  it("uses the last entry of a batch", () => {
    useViewState(ref);
    const { view, extended } = observers();
    view.report(true, false);
    extended.report(false, true);
    expect(current()).toEqual({ inView: false, above: false });
  });

  it("finds the element by selector", () => {
    const querySelector = vi.fn(() => element);
    vi.stubGlobal("document", { querySelector });
    useViewState("footer");
    expect(querySelector).toHaveBeenCalledWith("footer");
    expect(observers().view.observed).toEqual([element]);
  });

  it("treats a missing element as out of view and below, without observing", () => {
    vi.stubGlobal("document", { querySelector: () => null });
    useViewState("footer");
    expect(current()).toEqual({ inView: false, above: false });
    expect(FakeObserver.instances).toEqual([]);
  });

  it("stays null when disabled", () => {
    expect(useViewState(ref, false)).toBeNull();
    expect(FakeObserver.instances).toEqual([]);
  });

  it("stays null without IntersectionObserver, so the buy bar stays hidden", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    expect(useViewState(ref)).toBeNull();
    expect(current()).toBeNull();
  });

  it("disconnects both observers on cleanup", () => {
    useViewState(ref);
    const { view, extended } = observers();
    for (const cleanup of hooks.cleanups) cleanup();
    expect(view.disconnected).toBe(true);
    expect(extended.disconnected).toBe(true);
  });
});

describe("useInView", () => {
  it("is null before the first observation, then the element's in-view flag", () => {
    expect(useInView(ref)).toBeNull();
    const { view, extended } = observers();
    view.report(true);
    extended.report(true);
    expect((current() as ViewState).inView).toBe(true);
  });
});
