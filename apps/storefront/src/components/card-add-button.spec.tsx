import { ActionButton } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Failure } from "../lib/failure";
import { cartOf } from "../lib/test-fixtures";
import {
  addOnce,
  CardAddButtonView,
  statusAfterAdd,
  type CardAddButtonViewProps,
  type CardAddStatus,
} from "./card-add-button";
import { findElements, leftoverText, sentinelTranslator } from "./test-helpers";

const t = sentinelTranslator();

function view(status: CardAddStatus, overrides: Partial<CardAddButtonViewProps> = {}) {
  const props: CardAddButtonViewProps = {
    title: "§mug",
    href: "/uk/p/mug",
    status,
    ready: true,
    t,
    onAdd: () => undefined,
    ...overrides,
  };
  return { props, html: renderToStaticMarkup(<CardAddButtonView {...props} />) };
}

const failure = (messageKey: string): Failure => ({
  messageKey,
  status: 409,
  code: "rule_violation",
  retryAfterSeconds: null,
  fieldErrors: [],
});

describe("the card's add-to-cart button", () => {
  for (const state of ["idle", "pending", "added"] as const) {
    it(`keeps every action label truncated in the ${state} state on narrow cards`, () => {
      const { html } = view({ state });
      expect(html.match(/<span class="min-w-0 truncate">/g)).toHaveLength(4);
      expect(html).toContain('<span class="min-w-0 truncate">§product.card.adding</span>');
      expect(html).toContain('<span class="min-w-0 truncate">§product.card.added</span>');
    });
  }

  it("is a real button above the card's link layer, named with the label and the product title, 44 px high", () => {
    const { html } = view({ state: "idle" });
    expect(html).toMatch(/^<div class="relative z-10 /);
    const [button] = findElements(
      CardAddButtonView(view({ state: "idle" }).props),
      (element) => element.type === ActionButton,
    );
    expect(button?.props.state).toBe("idle");
    expect(button?.props.accessibleSuffix).toBe("§mug");
    expect(html).toContain('type="button"');
    expect(html).toContain("min-h-11");
    // The status region is there from the start (empty), so a later change is announced.
    expect(html).toContain('<p role="status" class="text-sm"></p>');
    expect(leftoverText(html)).toBe("");
  });

  it("before hydration (and without a script) is a working link to the product page instead: one control, same words and size", () => {
    const { html } = view({ state: "idle" }, { ready: false });
    expect(html).not.toContain("<button");
    expect(html).toMatch(
      /^<div class="relative z-10 flex flex-col"><a class="[^"]*min-h-11[^"]*" href="\/uk\/p\/mug"><span class="min-w-0 truncate"><span class="sm:hidden">§product\.card\.addShort<\/span><span class="max-sm:hidden">§product\.addToCart<\/span><\/span> <span class="sr-only">§mug<\/span><\/a><p role="status" class="text-sm"><\/p><\/div>$/,
    );
  });

  it("while adding: says so and stays focusable (aria-disabled, aria-busy, never disabled)", () => {
    const { html } = view({ state: "pending" });
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('disabled=""');
    expect(html).toContain("§product.card.adding");
    expect(html).toContain('<span class="sr-only"> §mug</span>');
  });

  it("adds on a click when idle", () => {
    const onAdd = vi.fn();
    const { props } = view({ state: "idle" }, { onAdd });
    const [button] = findElements(
      CardAddButtonView(props),
      (element) => element.type === ActionButton,
    );
    (button?.props.onClick as (event: unknown) => void)({ currentTarget: {} });
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it("confirms an add in the button and announces it in the status region", () => {
    const { html } = view({ state: "added" });
    expect(html).toContain("§product.card.added");
    expect(html).toContain(
      '<p role="status" class="text-sm"><span class="sr-only">§product.added</span></p>',
    );
  });

  it("keeps failure text out of the card (the island uses the toast stack) and offers retry", () => {
    const { html } = view({ state: "failed", messageKey: "errors.rule.variant_not_sellable" });
    expect(html).not.toContain("§errors.rule.variant_not_sellable");
    expect(html).toContain('<p role="status" class="text-sm"></p>');
    expect(html).toContain(
      '<span class="min-w-0 truncate"><span class="sm:hidden">§product.card.addShort</span><span class="max-sm:hidden">§product.addToCart</span></span>',
    );
    expect(html).not.toContain('aria-disabled="true"');
  });
});

describe("addOnce (the island's in-flight guard)", () => {
  it("sends one add for two rapid clicks, and adds again once the first is answered", async () => {
    let answer: () => void = () => undefined;
    const add = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          answer = resolve;
        }),
    );
    const inFlight = { current: false };
    const first = addOnce(inFlight, add);
    const second = addOnce(inFlight, add);
    expect(add).toHaveBeenCalledTimes(1);
    answer();
    await Promise.all([first, second]);
    expect(inFlight.current).toBe(false);
    const third = addOnce(inFlight, add);
    expect(add).toHaveBeenCalledTimes(2);
    answer();
    await third;
  });

  it("frees the guard when the add throws, and lets the error through", async () => {
    const inFlight = { current: false };
    await expect(addOnce(inFlight, () => Promise.reject(new Error("bug")))).rejects.toThrow("bug");
    expect(inFlight.current).toBe(false);
  });
});

describe("statusAfterAdd", () => {
  it("is added when the cart store took the line, else the store's own failure words", () => {
    expect(statusAfterAdd({ status: "ok", cart: cartOf([]) })).toEqual({ state: "added" });
    expect(
      statusAfterAdd({ status: "failed", failure: failure("errors.rule.quantity_limit") }),
    ).toEqual({ state: "failed", messageKey: "errors.rule.quantity_limit" });
  });

  it("keeps the values a failure's message needs (the order limit of a quantity_limit refusal, ADR 0072)", () => {
    const limited = { ...failure("errors.rule.quantityLimitCount"), messageValues: { count: 3 } };
    expect(statusAfterAdd({ status: "failed", failure: limited })).toEqual({
      state: "failed",
      messageKey: "errors.rule.quantityLimitCount",
      values: { count: 3 },
    });
  });
});

it("keeps the split title and merged href in the unhydrated add link", () => {
  const { html } = view(
    { state: "idle" },
    { ready: false, title: "Shirt — Red", href: "/en/p/shirt?opt.color=red&opt.size=m" },
  );
  expect(html).toContain('href="/en/p/shirt?opt.color=red&amp;opt.size=m"');
  expect(html).toContain('<span class="sr-only">Shirt — Red</span>');
  expect(html).not.toContain("<button");
});
