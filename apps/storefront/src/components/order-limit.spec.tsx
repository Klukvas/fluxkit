import type { CartLine } from "@fluxkit/api-client";
import { createTranslator } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { initialCartState, type CartState } from "../lib/cart-store";
import { cartLine, cartOf, product, variant } from "../lib/test-fixtures";
import { messagesByLocale } from "../messages";
import { CartDrawerView } from "./cart-drawer-view";
import { CartLineView, CartPageView } from "./cart-page";
import { StockWarningsView } from "./checkout-summary";
import { purchaseBarNote, ProductPurchaseView } from "./product-purchase";
import { LIMIT_NOTE_ID, ORDER_LIMIT_HINT_ID } from "./product-purchase-form";

/** The variant's own order limit (ADR 0072) on the product page, the cart line, the cart page, the drawer and the checkout. */

const en = createTranslator(messagesByLocale.en, "en");
const uk = createTranslator(messagesByLocale.uk, "uk");

const ready = (lines: CartLine[]): CartState => ({
  ...initialCartState,
  status: "ready",
  cart: cartOf(lines),
});

describe("product page: the variant's order limit", () => {
  const limitedProduct = (maxOrderQuantity: number | null) =>
    product({ variants: [variant("v1", {}, { maxOrderQuantity })] });
  const view = (
    maxOrderQuantity: number | null,
    inCart?: number | "empty",
    t = en,
    locale: "en" | "uk" = "en",
  ) =>
    renderToStaticMarkup(
      <ProductPurchaseView
        onAddToCart={async () => ({ status: "added" as const })}
        product={limitedProduct(maxOrderQuantity)}
        gallery={[]}
        exponent={2}
        locale={locale}
        t={t}
        brand={null}
        cartLines={
          inCart === undefined
            ? null
            : inCart === "empty"
              ? new Map()
              : new Map([["v1", { quantity: inCart, insufficientStock: false, maxQuantity: null }]])
        }
      />,
    );
  const quantityInput = (html: string) => html.match(/<input[^>]*id="product-quantity"[^>]*>/)?.[0];

  it("shows a quiet hint that the quantity field is described by, and stops the stepper at the limit", () => {
    const html = view(3);
    expect(html).toContain(`<p id="${ORDER_LIMIT_HINT_ID}" class="text-sm text-muted-foreground">`);
    expect(html).toContain("At most 3 per order.");
    expect(view(3, undefined, uk, "uk")).toContain("Не більше 3 шт. в одному замовленні.");
    const input = quantityInput(html);
    expect(input).toContain(`aria-describedby="${ORDER_LIMIT_HINT_ID}"`);
    expect(input).toContain('max="3"');
  });

  it("shows no hint and no description without a limit (999 per line stays)", () => {
    const html = view(null);
    expect(html).not.toContain(ORDER_LIMIT_HINT_ID);
    expect(quantityInput(html)).toContain('max="999"');
  });

  it.each([
    [null, false, 3, "Blue"],
    [null, true, 3, "At most 3 per order."],
    [{ kind: "stockOnly", available: 2, inCart: 0 }, true, 3, "Only 2 available."],
    [
      { kind: "stockOnly", available: 2, inCart: 1 },
      true,
      null,
      "Only 2 available, 1 of them already in your cart.",
    ],
    [null, true, null, "Blue"],
  ] as const)(
    "shows the applicable buy-bar note for %j, bound %s, limit %s",
    (hint, atBound, limit, expected) => {
      expect(purchaseBarNote(en, hint, atBound, limit, "Blue")).toBe(expected);
    },
  );

  it.each([
    ["empty", 3],
    [2, 1],
  ] as const)(
    "keeps the general hint and remaining room for cart quantity %s",
    (quantity, room) => {
      const html = view(3, quantity);
      expect(html).toContain("At most 3 per order.");
      expect(quantityInput(html)).toContain(`aria-describedby="${ORDER_LIMIT_HINT_ID}"`);
      expect(quantityInput(html)).toContain(`max="${room}"`);
    },
  );

  it("names the limit as the maximum when the cart's line has reached it", () => {
    const html = view(3, 3);
    const ukrainian = view(3, 3, uk, "uk");
    expect(ukrainian).not.toContain(ORDER_LIMIT_HINT_ID);
    expect(ukrainian).toContain("це найбільша кількість одного товару (3 шт.)");
    expect(html).not.toContain(ORDER_LIMIT_HINT_ID);
    expect(html).toContain(
      "You already have 3 of this item in your cart, the most one item allows (3).",
    );
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*aria-disabled="true"/);
  });

  it("asks to lower the cart's line, with a link to the cart, when it holds more than a lowered limit", () => {
    const html = view(2, 3);
    const ukrainian = view(2, 3, uk, "uk");
    expect(ukrainian).not.toContain(ORDER_LIMIT_HINT_ID);
    expect(ukrainian).toContain("Зменште кількість до 2.");
    expect(html).not.toContain(ORDER_LIMIT_HINT_ID);
    expect(html).toContain("At most 2 per order. Lower the quantity to 2.");
    expect(html).toContain('href="/en/cart"');
    expect(html).not.toContain("the most one item allows");
    expect(html).toMatch(new RegExp(`<input[^>]*aria-describedby="${LIMIT_NOTE_ID}"`));
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*aria-disabled="true"/);
  });
});

describe("cart line: over the variant's order limit", () => {
  const lineHtml = (line: CartLine) =>
    renderToStaticMarkup(
      <CartLineView
        line={line}
        currency="UAH"
        busy={false}
        t={en}
        locale="en"
        exponent={2}
        imageHosts={[]}
        onSetQuantity={vi.fn()}
        onRemove={vi.fn()}
      />,
    );
  const over = cartLine("over", { title: "§over", quantity: 5, maxOrderQuantity: 3 });

  it("says the limit in the line's polite live region, without a stock badge", () => {
    const html = lineHtml(over);
    expect(html).toMatch(
      /<div[^>]*aria-live="polite"[^>]*>(?:(?!<\/div>).)*At most 3 per order\. Lower the quantity to 3\./s,
    );
    expect(html).not.toContain(en("cart.stock.badge"));
  });

  it("clamps a typed number to the limit and stops the + button there, saying why (review Q5)", () => {
    const html = lineHtml(cartLine("at", { quantity: 3, maxOrderQuantity: 3 }));
    expect(html).toMatch(/<input[^>]*type="number"[^>]*max="3"/);
    expect(html).toMatch(/<input[^>]*aria-describedby="cart-line-at-limit"/);
    expect(html).toMatch(
      /<div aria-live="polite" aria-atomic="true" class="w-0 min-w-full empty:-mt-1"><p id="cart-line-at-limit" class="text-sm text-muted-foreground">At most 3 per order\.<\/p><\/div>/,
    );
    expect(html).not.toContain("Lower the quantity");
    expect(html).not.toContain(en("cart.limit.badge"));
  });

  it("says nothing about the limit below it", () => {
    const html = lineHtml(cartLine("below", { quantity: 2, maxOrderQuantity: 3 }));
    expect(html).not.toContain("per order");
    expect(html).not.toContain("aria-describedby");
  });

  it("leads an over-limit line with the blocking limit badge (review I2, colour review C2)", () => {
    const html = lineHtml(over);
    expect(html).toMatch(
      new RegExp(
        `text-danger gap-1"><svg[^>]*>(?:(?!</svg>).)*</svg>${en("cart.limit.badge")}</span>`,
        "s",
      ),
    );
    // The over-limit text is the whole story: no second "at the limit" hint under the stepper.
    expect(html).not.toContain('id="cart-line-over-limit"');
  });

  it("says the stock instead when the shop has fewer than the limit (lowering to the limit is not enough)", () => {
    const html = lineHtml(
      cartLine("short", {
        quantity: 5,
        maxOrderQuantity: 3,
        insufficientStock: true,
        maxQuantity: 2,
      }),
    );
    expect(html).toContain("Only 2 available. Lower the quantity to 2 or remove the item.");
    expect(html).not.toContain("per order");
  });
});

describe("cart page and drawer: an over-limit line blocks the checkout like a short one", () => {
  const over = cartLine("over", { title: "§over", quantity: 5, maxOrderQuantity: 3 });
  const short = cartLine("short", { quantity: 8, insufficientStock: true, maxQuantity: 3 });
  const page = (lines: CartLine[]) =>
    renderToStaticMarkup(
      <CartPageView
        state={ready(lines)}
        t={en}
        locale="en"
        exponent={2}
        imageHosts={[]}
        onRetry={vi.fn()}
        onSetQuantity={vi.fn()}
        onRemove={vi.fn()}
        onAcknowledge={vi.fn()}
        onDismissFailure={vi.fn()}
      />,
    );

  it("replaces the checkout link and lists the line with words that are not only about stock", () => {
    const html = page([over, cartLine("fine")]);
    expect(html).not.toContain('href="/en/checkout"');
    expect(html).toContain(en("cart.checkout.quantityBlocked"));
    expect(html).not.toContain(en("cart.checkout.stockBlocked"));
    expect(html).toContain('href="#cart-line-over"');
    expect(html).not.toContain('href="#cart-line-fine"');
    expect(html).toContain("Change 1 item to continue.");
  });

  it("keeps the stock words while every listed line is a stock problem, and counts both kinds", () => {
    expect(page([short])).toContain(en("cart.checkout.stockBlocked"));
    const both = page([over, short]);
    expect(both).toContain(en("cart.checkout.quantityBlocked"));
    expect(both).toContain("Change 2 items to continue.");
  });

  it("blocks the drawer's checkout too and shows the limit on the line", () => {
    const html = renderToStaticMarkup(
      <CartDrawerView
        state={ready([over])}
        open
        onClose={vi.fn()}
        t={en}
        locale="en"
        exponent={2}
        imageHosts={[]}
        onRetry={vi.fn()}
        onRemove={vi.fn()}
        onAcknowledge={vi.fn()}
        onSetQuantity={vi.fn()}
        registerLine={vi.fn()}
        onViewCart={vi.fn()}
        onCheckout={vi.fn()}
      />,
    );
    expect(html).not.toContain('href="/en/checkout"');
    expect(html).toContain("Change 1 item to continue.");
    expect(html).toContain("At most 3 per order. Lower the quantity to 3.");
  });
});

describe("checkout: over-limit lines are listed above the form like short ones", () => {
  const over = cartLine("over", { title: "Over", quantity: 5, maxOrderQuantity: 3 });
  const short = cartLine("short", {
    title: "Short",
    quantity: 8,
    insufficientStock: true,
    maxQuantity: 3,
  });
  const warnings = (lines: CartLine[], t = en, locale: "en" | "uk" = "en") =>
    renderToStaticMarkup(<StockWarningsView cart={cartOf(lines)} t={t} locale={locale} />);

  it("names the line, links it to the cart and says the limit, under a title not only about stock", () => {
    const html = warnings([over]);
    expect(html).toContain(en("checkout.quantity.title"));
    expect(html).not.toContain(en("checkout.stock.title"));
    expect(html).toContain('href="/en/cart#cart-line-over"');
    expect(html).toContain("At most 3 per order. Lower the quantity to 3.");
    expect(warnings([over], uk, "uk")).toContain(uk("checkout.quantity.title"));
  });

  it("keeps the stock title for stock lines only, and lists both kinds together", () => {
    expect(warnings([short])).toContain(en("checkout.stock.title"));
    const both = warnings([short, over]);
    expect(both).toContain(en("checkout.quantity.title"));
    expect(both).toContain("Only 3 available.");
    expect(both).toContain("At most 3 per order.");
    expect(warnings([cartLine("fine", { maxOrderQuantity: 3, quantity: 3 })])).toBe("");
  });
});
