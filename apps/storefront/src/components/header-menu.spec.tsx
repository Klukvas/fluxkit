import type { ComponentProps, EffectCallback, RefObject } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SortMenu } from "./sort-menu";
import { findElements } from "./test-helpers";

// Flush the real dismissal effects after assigning refs, as in navigation-feedback.spec.tsx.
// The suite runs in Node without a DOM package; only the host nodes/events are supplied here.
const hooks = vi.hoisted(() => ({ effects: [] as EffectCallback[] }));
vi.mock("next/navigation", () => ({ usePathname: () => "/uk/catalog" }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (effect: EffectCallback) => {
    hooks.effects.push(effect);
  },
}));

class HostNode extends EventTarget {
  constructor(readonly parent: HostNode | null = null) {
    super();
  }

  contains(node: HostNode): boolean {
    return node === this || (node.parent !== null && this.contains(node.parent));
  }
}

describe("shared disclosure dismissal (sort menu)", () => {
  let documentEvents: EventTarget;
  let body: HostNode;
  let main: HostNode;
  let details: HostNode & { open: boolean };
  let summary: HostNode;
  let linkSpan: HostNode;
  let outside: HostNode;
  let focusSummary: ReturnType<typeof vi.fn>;
  let activeElement: HostNode;
  let field: { value: string; form: { requestSubmit: ReturnType<typeof vi.fn> } };
  let click: NonNullable<ComponentProps<"a">["onClick"]>;
  let cleanups: (() => void)[];

  function send(type: string, target: HostNode, key?: string): Event {
    const event = new Event(type, { cancelable: true });
    Object.defineProperty(event, "target", { value: target });
    if (key !== undefined) Object.defineProperty(event, "key", { value: key });
    (type === "keydown" ? details : documentEvents).dispatchEvent(event);
    return event;
  }

  beforeEach(() => {
    hooks.effects = [];
    cleanups = [];
    documentEvents = new EventTarget();
    body = new HostNode();
    main = new HostNode(body);
    focusSummary = vi.fn(() => {
      activeElement = summary;
    });
    details = Object.assign(new HostNode(main), {
      open: true,
      querySelector: (selector: string) =>
        selector === "summary" ? { focus: focusSummary } : null,
    });
    summary = new HostNode(details);
    linkSpan = new HostNode(new HostNode(details));
    outside = new HostNode(main);
    activeElement = summary;
    field = { value: "newest", form: { requestSubmit: vi.fn() } };
    vi.stubGlobal("Node", HostNode);
    vi.stubGlobal("document", documentEvents);

    function CaptureSortMenu() {
      const tree = SortMenu({
        label: "Sort by",
        selected: "newest",
        choices: [
          { value: "newest", label: "Newest", href: "/uk/catalog?sort=newest" },
          { value: "price_asc", label: "Price: low to high", href: "/uk/catalog?sort=price_asc" },
        ],
      });
      const [disclosure] = findElements(tree, (element) => element.type === "details");
      const [input] = findElements(tree, (element) => element.type === "input");
      const [choice] = findElements(
        tree,
        (element) => element.type === "a" && element.props.href === "/uk/catalog?sort=price_asc",
      );
      (disclosure?.props.ref as RefObject<unknown>).current = details;
      (input?.props.ref as RefObject<unknown>).current = field;
      click = choice?.props.onClick as typeof click;
      return tree;
    }

    renderToStaticMarkup(<CaptureSortMenu />);
    for (const effect of hooks.effects) {
      const cleanup = effect();
      if (typeof cleanup === "function") cleanups.push(cleanup);
    }
  });

  afterEach(() => {
    for (const cleanup of cleanups) cleanup();
    vi.unstubAllGlobals();
  });

  it.each(["main", "body"])("keeps the sort link clickable when Safari focuses %s", (ancestor) => {
    send("pointerdown", linkSpan);
    send("mousedown", linkSpan);
    activeElement = ancestor === "main" ? main : body;
    send("focusin", activeElement);
    expect(details.open).toBe(true);
    send("pointerup", linkSpan);

    const preventDefault = vi.fn();
    click({ button: 0, preventDefault } as unknown as Parameters<typeof click>[0]);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(field.value).toBe("price_asc");
    expect(field.form.requestSubmit).toHaveBeenCalledOnce();
    expect(details.open).toBe(false);
  });

  it("keeps open when focus moves inside the disclosure", () => {
    send("focusin", linkSpan);
    expect(details.open).toBe(true);
  });

  it("closes when focus moves to an outside control without returning focus", () => {
    activeElement = outside;
    send("focusin", outside);
    expect(details.open).toBe(false);
    expect(activeElement).toBe(outside);
    expect(focusSummary).not.toHaveBeenCalled();
  });

  it.each(["control", "main", "body"])("closes on pointerdown outside (%s)", (target) => {
    send("pointerdown", target === "main" ? main : target === "body" ? body : outside);
    expect(details.open).toBe(false);
    expect(focusSummary).not.toHaveBeenCalled();
  });

  it("closes on Escape and returns focus to the summary", () => {
    activeElement = linkSpan;
    const event = send("keydown", linkSpan, "Escape");
    expect(details.open).toBe(false);
    expect(event.defaultPrevented).toBe(true);
    expect(focusSummary).toHaveBeenCalledOnce();
    expect(activeElement).toBe(summary);
  });
});
