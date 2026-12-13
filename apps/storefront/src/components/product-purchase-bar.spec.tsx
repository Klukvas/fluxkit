import { createTranslator } from "@fluxkit/ui";
import type { FormEvent, SetStateAction } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { product, variant } from "../lib/test-fixtures";
import { messagesByLocale } from "../messages";
import { ProductPurchaseView } from "./product-purchase";
import { ProductPurchaseForm } from "./product-purchase-form";
import { StickyBuyBar } from "./sticky-buy-bar";
import { findElements } from "./test-helpers";

vi.mock("./sticky-buy-bar", async (original) => ({
  ...(await original<typeof import("./sticky-buy-bar")>()),
  useMediaQuery: () => true,
  useViewState: () => ({ inView: false, above: true }),
  useInView: () => false,
}));

// Keep the purchase island's state across draws so the real submit callback drives the success label.
const hooks = vi.hoisted(() => ({ cursor: 0, slots: [] as unknown[] }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: <T,>(initial: T | (() => T)) => {
    const index = hooks.cursor++;
    if (index === hooks.slots.length)
      hooks.slots.push(typeof initial === "function" ? (initial as () => T)() : initial);
    return [
      hooks.slots[index],
      (next: SetStateAction<T>) => {
        hooks.slots[index] =
          typeof next === "function" ? (next as (prior: T) => T)(hooks.slots[index] as T) : next;
      },
    ];
  },
}));

afterEach(() => {
  hooks.slots = [];
  vi.unstubAllGlobals();
});

it("shows the stock bound in the phone bar and keeps its added button solid after buying the last unit", async () => {
  const onAddToCart = vi.fn(async () => ({ status: "added" as const }));
  function draw(quantity: number) {
    hooks.cursor = 0;
    let submit: ((event: FormEvent<HTMLFormElement>) => void) | undefined;
    function PurchaseBar() {
      const tree = ProductPurchaseView({
        product: product({
          variants: [variant("v1", {}, { orderableQuantity: 2, maxOrderQuantity: 3 })],
        }),
        gallery: [],
        exponent: 2,
        locale: "en",
        t: createTranslator(messagesByLocale.en, "en"),
        brand: null,
        cartLines: new Map([["v1", { quantity, insufficientStock: false, maxQuantity: null }]]),
        onAddToCart,
      });
      const [form] = findElements(tree, (el) => el.type === ProductPurchaseForm);
      submit = form?.props.onSubmit as typeof submit;
      const [bar] = findElements(tree, (el) => el.type === StickyBuyBar);
      if (!bar) throw new Error("Missing phone buy bar");
      return bar;
    }
    const bar = renderToStaticMarkup(<PurchaseBar />);
    if (!submit) throw new Error("Missing purchase form");
    return { bar, submit };
  }
  const last = draw(1);
  expect(last.bar).toContain("Only 2 available, 1 of them already in your cart.");
  vi.stubGlobal("HTMLElement", vi.fn());
  await last.submit({
    preventDefault: vi.fn(),
    nativeEvent: { submitter: null },
  } as unknown as FormEvent<HTMLFormElement>);
  expect(onAddToCart).toHaveBeenCalledExactlyOnceWith({ variantId: "v1", quantity: 1 });
  const { bar } = draw(2);
  const button = bar.match(/<button[^>]*fk-action-button[^>]*>/)?.[0];
  expect(button).toContain('aria-disabled="true"');
  expect(button).not.toContain("border-dashed");
  expect(bar).toMatch(/data-visible="true"[^>]*><svg[^>]*fk-action-check/);
});
