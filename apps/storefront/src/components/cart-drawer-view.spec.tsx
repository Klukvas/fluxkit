import { Button, createTranslator, EmptyState } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { initialCartState, type CartState } from "../lib/cart-store";
import { formatMoney } from "../lib/money";
import { cartLine, cartOf } from "../lib/test-fixtures";
import { messagesByLocale } from "../messages";
import {
  CartDrawerView,
  DrawerQuantityBlockReason,
  type CartDrawerViewProps,
} from "./cart-drawer-view";
import { CartLineSkeleton } from "./cart-line-skeleton";
import { EmptyCartIllustration } from "./empty-cart-illustration";
import { findElements } from "./test-helpers";

const t = createTranslator(messagesByLocale.en, "en");
function props(state: CartState): CartDrawerViewProps {
  return {
    state,
    open: true,
    onClose: vi.fn(),
    t,
    locale: "en",
    exponent: 2,
    imageHosts: [],
    onRetry: vi.fn(),
    onRemove: vi.fn(),
    onAcknowledge: vi.fn(),
    onSetQuantity: vi.fn(),
    registerLine: vi.fn(),
    onViewCart: vi.fn(),
    onCheckout: vi.fn(),
  };
}
const ready = (cart = cartOf([])): CartState => ({ ...initialCartState, status: "ready", cart });

describe("CartDrawerView", () => {
  it.each(["uk", "en"] as const)(
    "separates the title and item count in the dialog name in %s",
    (locale) => {
      const translate = createTranslator(messagesByLocale[locale], locale);
      for (const count of [0, 1, 2, 5]) {
        const cart = cartOf(count === 0 ? [] : [cartLine("drawer", { quantity: count })]);
        const html = renderToStaticMarkup(
          <CartDrawerView {...props(ready(cart))} t={translate} locale={locale} />,
        );
        const title = html.match(
          /<dialog[^>]* aria-labelledby="([^"]+)"[^>]*>.*<h2 id="\1"[^>]*>(.*?)<\/h2>/,
        )?.[2];
        expect(title).toBeDefined();
        expect(
          title
            ?.replace(/<[^>]+>/g, "")
            .replace(/\s+/g, " ")
            .trim(),
        ).toBe(`${translate("cart.title")} ${translate.plural("cart.count", count)}`);
      }
    },
  );
  it("shows server free-shipping progress in the footer only for non-empty carts", () => {
    const freeShipping = {
      threshold: { amount: 5000, currency: "UAH" },
      remaining: { amount: 1234, currency: "UAH" },
    };
    const cart = cartOf([cartLine("drawer")], { freeShipping });
    const html = renderToStaticMarkup(<CartDrawerView {...props(ready(cart))} />);
    expect(html).toContain("12.34");
    expect(html).toContain("more for free delivery");
    expect(html).toContain("<progress");
    expect(html.indexOf("<progress")).toBeLessThan(html.indexOf("Subtotal"));
    for (const hidden of [cartOf([], { freeShipping }), cartOf([cartLine("drawer")])]) {
      const hiddenHtml = renderToStaticMarkup(<CartDrawerView {...props(ready(hidden))} />);
      expect(hiddenHtml).not.toContain("<progress");
      expect(hiddenHtml).not.toContain("more for free delivery");
    }
  });
  it("includes loading in the opening dialog name and shows two skeletons without a spinner", () => {
    const html = renderToStaticMarkup(<CartDrawerView {...props(initialCartState)} />);
    expect(html).toMatch(
      /<dialog[^>]* aria-labelledby="([^"]+)"[^>]*>.*<h2 id="\1"[^>]*>Cart<span[^>]*> Loading the cart<\/span><\/h2>/,
    );
    expect(html).toContain('aria-busy="true"');
    expect(html.split("Loading the cart")).toHaveLength(2);
    expect(html).toContain("Close the cart");
    const skeleton = renderToStaticMarkup(<CartLineSkeleton />);
    expect(html.split(skeleton)).toHaveLength(3);
    expect(html).not.toContain("animate-spin");
  });
  it("offers retry on a first-read error", () => {
    const input = props({
      ...initialCartState,
      status: "error",
      failure: {
        messageKey: "errors.network",
        status: null,
        code: null,
        retryAfterSeconds: null,
        fieldErrors: [],
      },
    });
    const tree = CartDrawerView(input);
    const retry = findElements(
      tree,
      (element) => element.type === Button && element.props.onClick === input.onRetry,
    );
    expect(retry).toHaveLength(1);
    (retry[0]?.props.onClick as () => void)();
    expect(input.onRetry).toHaveBeenCalledOnce();
  });
  it("offers the catalog and a decorative illustration when empty", () => {
    const input = props(ready());
    const html = renderToStaticMarkup(<CartDrawerView {...input} />);
    expect(
      findElements(CartDrawerView(input), (element) => element.type === EmptyState),
    ).toHaveLength(1);
    expect(html).toMatch(/<h3[^>]*>Your cart is empty<\/h3>/);
    expect(html).toContain('href="/en/catalog"');
    const illustration = renderToStaticMarkup(<EmptyCartIllustration />);
    expect(html).toContain(illustration);
    expect(illustration).toContain('aria-hidden="true" focusable="false"');
    expect(illustration).toContain('class="fk-empty-cart-float"');
    expect(html.indexOf(illustration)).toBeLessThan(html.indexOf("Your cart is empty"));
    expect(html).not.toContain('href="/en/checkout"');
  });
  it("keeps the bag out of loading, error and populated states and preserves the empty catalog close handler", () => {
    for (const state of [
      initialCartState,
      { ...initialCartState, status: "error" as const },
      ready(cartOf([cartLine("drawer")])),
    ]) {
      expect(renderToStaticMarkup(<CartDrawerView {...props(state)} />)).not.toContain(
        "fk-empty-cart-float",
      );
    }
    const input = props(ready());
    const link = findElements(
      CartDrawerView(input),
      (element) => element.props.href === "/en/catalog",
    )[0];
    expect(link?.props.onClick).toBe(input.onClose);
  });
  it("renders server totals without deriving them from draft quantities or prices", () => {
    const cart = {
      ...cartOf([
        cartLine("drawer", {
          quantity: 3,
          title: "Screwdriver",
          unitPrice: { amount: 1111, currency: "UAH" },
          lineTotal: { amount: 7777, currency: "UAH" },
        }),
      ]),
      subtotal: { amount: 8888, currency: "UAH" },
    };
    const html = renderToStaticMarkup(<CartDrawerView {...props(ready(cart))} />);
    expect(html).toContain('aria-label="Items in the cart"');
    expect(html).toContain("Screwdriver");
    expect(html).toContain("77.77");
    expect(html).toContain("88.88");
    expect(html).not.toContain("33.33");
    expect(html).toContain('href="/en/cart"');
    expect(html).toContain('href="/en/checkout"');
    expect(html).toContain("Decrease quantity of Screwdriver");
    // The title link is a 24 px target, as on the cart page (UX plan 2026-12-09, lane D).
    expect(html).toMatch(
      /<a data-cart-undo-line="[^"]+" class="inline-flex min-h-6 items-center [^"]*"[^>]*>Screwdriver</,
    );
  });
  it("makes View cart secondary while keeping Checkout primary", () => {
    const tree = CartDrawerView(props(ready(cartOf([cartLine("drawer")]))));
    const viewCart = findElements(tree, (element) => element.props.href === "/en/cart");
    const checkout = findElements(tree, (element) => element.props.href === "/en/checkout");
    expect(viewCart).toHaveLength(1);
    expect(checkout).toHaveLength(1);
    const secondaryClasses = String(viewCart[0]?.props.className).split(" ");
    expect(secondaryClasses).toEqual(
      expect.arrayContaining([
        "border-frame",
        "border-foreground",
        "bg-background",
        "text-foreground",
        "hover:bg-muted",
        "min-h-11",
        "rounded-control",
        "px-4",
        "py-2",
        "font-medium",
        "focus-visible:outline-ring",
      ]),
    );
    expect(secondaryClasses).not.toContain("bg-primary");
    expect(String(checkout[0]?.props.className).split(" ")).toEqual(
      expect.arrayContaining(["bg-primary", "text-primary-foreground"]),
    );
  });
  it("marks both navigation links busy with saving wording", () => {
    const input = { ...props(ready(cartOf([cartLine("drawer")]))), leaving: true };
    const tree = CartDrawerView(input);
    for (const [path, handler] of [
      ["/en/cart", input.onViewCart],
      ["/en/checkout", input.onCheckout],
    ] as const) {
      const link = findElements(tree, (element) => element.props.href === path)[0];
      expect(link?.props["aria-busy"]).toBe(true);
      expect(link?.props["aria-disabled"]).toBe(true);
      expect(link?.props.children).toBe(t("cart.checkout.saving"));
      expect(link?.props.onClick).toBe(handler);
    }
  });
  it("uses a standalone plural stock message for only the blocked lines", () => {
    const cart = cartOf([
      cartLine("stock-one", { insufficientStock: true, maxQuantity: 0 }),
      cartLine("stock-two", { insufficientStock: true, maxQuantity: 1 }),
      cartLine("available"),
    ]);
    const html = renderToStaticMarkup(<CartDrawerView {...props(ready(cart))} />);
    expect(html).toContain("Change 2 items to continue.");
    expect(html).not.toContain("Change them to continue:");
    expect(html).not.toContain("style=");
  });
  it("blocks checkout for stock and unavailable lines", () => {
    for (const line of [
      cartLine("stock", { insufficientStock: true, maxQuantity: 0 }),
      cartLine("gone", { notices: [{ code: "unavailable" }], unitPrice: null, lineTotal: null }),
    ]) {
      const cart = cartOf([line]);
      if (line.unitPrice === null) cart.purchasable = false;
      const html = renderToStaticMarkup(<CartDrawerView {...props(ready(cart))} />);
      expect(html).not.toContain('href="/en/checkout"');
      expect(html).toContain('id="drawer-checkout-reason"');
    }
  });

  it("blocks the checkout with an unavailable button, a red reason and a way to the first problem line (C1, C2, Q15)", () => {
    const cart = cartOf([
      cartLine("fine"),
      cartLine("over", { quantity: 5, maxOrderQuantity: 2 }),
      cartLine("short", { insufficientStock: true, maxQuantity: 1, quantity: 3 }),
    ]);
    const html = renderToStaticMarkup(<CartDrawerView {...props(ready(cart))} />);
    expect(html).toMatch(
      /<button[^>]*class="[^"]*border-dashed[^"]*"[^>]*aria-describedby="drawer-checkout-reason"[^>]*aria-disabled="true"/,
    );
    expect(html).not.toMatch(
      /<button[^>]*disabled=""[^>]*aria-describedby="drawer-checkout-reason"/,
    );
    expect(html).toMatch(
      /<p class="[^"]*text-danger[ "]><span id="drawer-checkout-reason">Change 2 items to continue\.<\/span><button/,
    );
    expect(html).toContain('id="drawer-line-over"');
    const [goFirst] = findElements(
      <CartDrawerView {...props(ready(cart))} />,
      (element) =>
        element.type === "button" && element.props.children === t("cart.checkout.firstLine"),
      [CartDrawerView, DrawerQuantityBlockReason],
    );
    expect(goFirst).toBeDefined();
    const focus = vi.fn();
    const scrollIntoView = vi.fn();
    const decrease = { focus };
    const item = {
      scrollIntoView,
      querySelector: (selector: string) => (selector === '[role="group"] button' ? decrease : null),
    };
    const getElementById = vi.fn(() => item);
    vi.stubGlobal("document", { getElementById });
    try {
      (goFirst?.props.onClick as () => void)();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(getElementById).toHaveBeenCalledWith("drawer-line-over");
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });
  it("says the order limit under a stepper that reached it, linked from the stepper group (Q5)", () => {
    const cart = cartOf([cartLine("at", { quantity: 2, maxOrderQuantity: 2 })]);
    const html = renderToStaticMarkup(<CartDrawerView {...props(ready(cart))} />);
    expect(html).toMatch(/role="group"[^>]*aria-describedby="drawer-line-at-limit"/);
    expect(html).toContain(
      '<p id="drawer-line-at-limit" class="text-sm text-muted-foreground">At most 2 per order.</p>',
    );
  });
  it("marks stock that blocks the purchase red and keeps low stock amber (colour review C2)", () => {
    const cart = cartOf([
      cartLine("short", { insufficientStock: true, maxQuantity: 1, quantity: 3 }),
      cartLine("low", { availability: "low_stock" }),
    ]);
    const html = renderToStaticMarkup(<CartDrawerView {...props(ready(cart))} />);
    expect(html).toMatch(
      new RegExp(
        `text-danger gap-1"><svg[^>]*>(?:(?!</svg>).)*</svg>${t("cart.stock.badge")}</span>`,
        "s",
      ),
    );
    expect(html).toContain(`text-warning">${t("availability.low_stock")}</span>`);
  });

  it("shows the shared badge and detail rows", () => {
    const previous = { amount: 1500, currency: "UAH" };
    const current = { amount: 1900, currency: "UAH" };
    const input = props(
      ready(
        cartOf([
          cartLine("changed", {
            unitPrice: current,
            notices: [{ code: "price_changed", previousAmount: previous }],
          }),
          cartLine("gone", { notices: [{ code: "unavailable" }], unitPrice: null }),
          cartLine("out", { notices: [{ code: "out_of_stock" }], availability: "out_of_stock" }),
        ]),
      ),
    );
    const html = renderToStaticMarkup(<CartDrawerView {...input} />);
    expect(html).toContain(`text-warning">${t("cart.notice.priceChanged")}</span>`);
    expect(html).toContain(
      t("cart.notice.priceChanged.detail", {
        previous: formatMoney(previous, 2, "en"),
        current: formatMoney(current, 2, "en"),
      }),
    );
    // Blocking problems: outlined danger with a glyph (colour review C2); a changed price stays amber.
    const blocking = (text: string) =>
      new RegExp(`text-danger gap-1"><svg[^>]*>(?:(?!</svg>).)*</svg>${text}</span>`, "s");
    expect(html).toMatch(blocking(t("cart.notice.unavailable")));
    expect(html).toContain(t("cart.notice.unavailable.hint"));
    expect(html).toMatch(blocking(t("availability.out_of_stock")));
    expect(html).toContain(t("cart.notice.outOfStock.hint"));
    expect(html).toContain('aria-live="polite" aria-atomic="true" class="empty:-mt-2"');
  });
});
