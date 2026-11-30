import type { Cart, Order } from "@fluxkit/api-client";
import { createTranslator } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { checkoutConfig } from "../config/checkout";
import { initialCartState, type CartState } from "../lib/cart-store";
import { initialCheckoutValues } from "../lib/checkout-form";
import { initialCheckoutState } from "../lib/checkout-store";
import { formatMoney } from "../lib/money";
import { initialOrderState } from "../lib/order-store";
import { initialPaymentMethodsState } from "../lib/payment-methods-store";
import { initialShippingState, type ShippingState } from "../lib/shipping-model";
import { cartLine, cartOf, shippingOption, shippingOptionsOf } from "../lib/test-fixtures";
import { messagesByLocale } from "../messages";
import { CartDrawerView } from "./cart-drawer-view";
import { CartPageView } from "./cart-page";
import { CheckoutPageView, type CheckoutPageViewProps } from "./checkout-page";
import { OrderDetailsView, orderTotalsRows } from "./order-details";

/*
 * The generic discount readers of the storefront (discounts plan 11, PR 2 stage B): cart drawer, cart page, checkout
 * summary and order details show gross lines and shipping, a negative merchandise line labelled with the code, a negative
 * delivery line, then the payable total, every amount the API's. A code-free view shows none of it.
 */

const t = createTranslator(messagesByLocale.en, "en");
const UAH = (amount: number) => ({ amount, currency: "UAH" });
const text = (amount: number) => formatMoney(UAH(amount), 2, "en");
const ready = (cart: Cart): CartState => ({ ...initialCartState, status: "ready", cart });

/** Amounts are given, never sums of each other, so a view that computed money would show a value not listed here. */
const discountedCart: Cart = cartOf([cartLine("a", { lineTotal: UAH(2000) })], {
  subtotal: UAH(2000),
  total: UAH(1801),
  discount: { source: "coupons", code: "SAVE10", status: "applied" },
  discountTotal: UAH(-199),
});
const plainCart: Cart = cartOf([cartLine("a", { lineTotal: UAH(2000) })], {
  subtotal: UAH(2000),
  total: UAH(2000),
});

function drawer(cart: Cart): string {
  return renderToStaticMarkup(
    <CartDrawerView
      state={ready(cart)}
      open
      onClose={vi.fn()}
      t={t}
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
}

function cartPage(cart: Cart): string {
  return renderToStaticMarkup(
    <CartPageView
      state={ready(cart)}
      t={t}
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
}

describe("cart drawer", () => {
  it("shows the server's signed discount next to a plain label, and only the one link to the cart", () => {
    const html = drawer(discountedCart);
    expect(html).toMatch(/<dt>Discount<\/dt><dd>-UAH\u00a01\.99<\/dd>/);
    // "View cart" already opens the cart page; the discount row adds no second link to it.
    expect(html.split('href="/en/cart"').length - 1).toBe(1);
  });

  it("shows nothing of it without a code or without a saving", () => {
    for (const cart of [
      plainCart,
      { ...discountedCart, discountTotal: UAH(0), total: UAH(2000) },
    ]) {
      const html = drawer(cart);
      expect(html).not.toContain("<dt>Discount</dt>");
    }
  });
});

describe("cart page summary", () => {
  it("shows the discount line with the code and the server's total", () => {
    const html = cartPage(discountedCart);
    expect(html).toContain("Discount (SAVE10)");
    expect(html).toContain(text(-199));
    expect(html).toContain(text(1801));
    expect(html).toContain('data-discount-row="merchandise"');
  });

  it.each([
    ["pending_shipping", "the delivery saving is shown when you choose a delivery method"],
    ["no_benefit", "gives no saving for this order"],
    ["invalid", "cannot be used for this order now"],
  ] as const)("shows a neutral note for %s and no discount line", (status, note) => {
    const html = cartPage({
      ...discountedCart,
      discount: { source: "coupons", code: "SAVE10", status },
      discountTotal: UAH(0),
      total: UAH(2000),
    });
    expect(html).toContain(note);
    expect(html).toContain("SAVE10");
    expect(html).not.toContain("data-discount-row");
  });

  it("keeps a code-free summary free of discount rows and notes", () => {
    const html = cartPage(plainCart);
    expect(html).not.toContain("data-discount-row");
    expect(html).not.toContain("Discount");
  });
});

// ------------------------------------------------------------------ checkout

function checkout(cart: Cart, shipping: ShippingState, methodCode = ""): string {
  const props: CheckoutPageViewProps = {
    t,
    locale: "en",
    exponent: 2,
    config: checkoutConfig,
    cartState: ready(cart),
    checkout: initialCheckoutState,
    shipping,
    paymentMethods: {
      ...initialPaymentMethodsState,
      answer: { methods: [], manualFallback: true, reasons: [] },
    },
    pickup: null,
    signedIn: false,
    values: { ...initialCheckoutValues(checkoutConfig), "shipping.methodCode": methodCode },
    failure: null,
    pending: false,
    summaryRef: null,
    ordersHref: null,
    signInHref: "/en/account/login",
    onValueChange: vi.fn(),
    onSubmit: vi.fn(),
    onAcknowledge: vi.fn(),
    onConfirmTotal: vi.fn(),
    onConfirmShipping: vi.fn(),
    onSelectMethod: vi.fn(),
    onRetryShipping: vi.fn(),
    onRetryCart: vi.fn(),
  };
  return renderToStaticMarkup(<CheckoutPageView {...props} />);
}

const answered = (options: ReturnType<typeof shippingOption>[]): ShippingState => ({
  ...initialShippingState,
  started: true,
  answer: shippingOptionsOf(options, UAH(2000)),
  appliedSeq: 1,
});

describe("checkout summary", () => {
  it("without delivery: the cart's discount line and its total", () => {
    const html = checkout(discountedCart, answered([]));
    expect(html).toContain("Discount (SAVE10)");
    expect(html).toContain(text(-199));
    expect(html).toContain(text(1801));
    expect(html).toContain(`Discounts included: ${text(-199)}`);
  });

  it("free delivery code: gross delivery, a negative delivery line, the payable delivery as detail and the option's total", () => {
    const waived = shippingOption("courier", {
      price: UAH(5000),
      total: UAH(2000),
      discountAmount: UAH(5000),
      payablePrice: UAH(0),
      discountTotal: UAH(-5000),
      discountStatus: "applied",
    });
    const cart: Cart = {
      ...discountedCart,
      discount: { source: "coupons", code: "FREESHIP", status: "pending_shipping" },
      discountTotal: UAH(0),
      total: UAH(2000),
    };
    const html = checkout(cart, answered([waived]), "courier");
    expect(html).toContain(text(5000));
    expect(html).toContain("Delivery discount");
    // The positive saving is shown with exactly the minus sign (U+002D) of a signed amount: one form everywhere.
    expect(html).toMatch(
      /data-discount-row="shipping"><dt[^>]*>Delivery discount<\/dt><dd[^>]*>-UAH\u00a050\.00</,
    );
    expect(text(-5000)).toBe("\u002dUAH\u00a050.00");
    expect(html).toContain("Delivery after the discount");
    expect(html).toContain(text(0));
    expect(html).toContain(`Discounts included: ${text(-5000)}`);
    expect(html).not.toContain("Discount (FREESHIP)");
    // The option's status (applied) wins over the cart's pending note.
    expect(html).not.toContain("the delivery saving is shown");
  });

  it("an option that refuses the code shows the gross total, no discount line and the neutral note", () => {
    const refused = shippingOption("courier", {
      total: UAH(7000),
      discountStatus: "invalid",
    });
    const html = checkout(discountedCart, answered([refused]), "courier");
    expect(html).not.toContain("data-discount-row");
    expect(html).toContain("cannot be used for this order now");
    expect(html).toContain(text(7000));
  });

  it("a code-free checkout has no discount rows or notes", () => {
    const html = checkout(plainCart, answered([shippingOption("courier")]), "courier");
    expect(html).not.toContain("data-discount-row");
    expect(html).not.toContain("Discounts included");
    expect(html).not.toContain("Delivery after the discount");
  });
});

// ------------------------------------------------------------------ order details

function anOrder(overrides: Partial<Order> = {}): Order {
  return {
    number: "7K3M-9QX2",
    status: "paid",
    placedAt: "2026-10-19T10:00:00.000Z",
    expiresAt: "2026-10-19T10:30:00.000Z",
    currency: "UAH",
    items: [
      {
        sku: "SKU-1",
        productTitle: "Product",
        variantTitle: null,
        optionValues: [],
        imageUrl: null,
        unitPrice: UAH(1000),
        compareAtAmount: null,
        quantity: 2,
        lineTotal: UAH(2000),
        discountAmount: UAH(0),
        paidLineTotal: UAH(2000),
      },
    ],
    subtotal: UAH(2000),
    shippingTotal: UAH(0),
    discountTotal: UAH(0),
    taxTotal: UAH(0),
    total: UAH(2000),
    adjustments: [],
    discounts: [],
    merchandiseDiscountTotal: UAH(0),
    shippingDiscountTotal: UAH(0),
    contact: { email: "a@example.test", phone: "+380441234567", firstName: "A", lastName: "B" },
    shippingAddress: null,
    billingAddress: null,
    shipping: null,
    shipments: [],
    history: [],
    payment: { canPay: false, providers: [], latest: null },
    ...overrides,
  };
}

function firstItem(): Order["items"][number] {
  const item = anOrder().items[0];
  if (item === undefined) throw new Error("The fixture order has a line.");
  return item;
}

function orderHtml(order: Order): string {
  return renderToStaticMarkup(
    <OrderDetailsView
      order={order}
      t={t}
      locale="en"
      shop={{ currency: "UAH", exponent: 2 }}
      cancel={initialOrderState.cancel}
      onAskCancel={vi.fn()}
      onKeepOrder={vi.fn()}
      onConfirmCancel={vi.fn()}
    />,
  );
}

const courierShipping = {
  methodCode: "courier",
  kind: "address" as const,
  title: "Courier",
  providerCode: null,
  amount: UAH(5000),
  payer: "shop_charge" as const,
  estimatedCarrierAmount: null,
  destination: null,
  discountAmount: UAH(0),
  shippingPayableTotal: UAH(5000),
};

describe("order details", () => {
  it("percentage code: gross line, a negative line labelled with the code, the per-line paid detail, the API total", () => {
    const order = anOrder({
      items: [{ ...firstItem(), discountAmount: UAH(201), paidLineTotal: UAH(1799) }],
      discountTotal: UAH(-201),
      total: UAH(1799),
      discounts: [
        {
          source: "coupons",
          code: "SAVE10",
          type: "percentage",
          merchandiseAmount: UAH(201),
          shippingAmount: UAH(0),
          totalAmount: UAH(201),
        },
      ],
      merchandiseDiscountTotal: UAH(201),
    });
    const html = orderHtml(order);
    expect(html).toContain(text(2000));
    expect(html).toContain("Discount (SAVE10)");
    expect(html).toMatch(/<dt[^>]*>Discount \(SAVE10\)<\/dt><dd[^>]*>-UAH\u00a02\.01</);
    expect(html).toContain(text(-201));
    expect(html).toContain("After the discount");
    expect(html).toContain(text(1799));
    expect(html).not.toContain("Delivery discount");
  });

  it("free-shipping code: gross delivery, a negative delivery line, the delivery after the waiver as detail", () => {
    const order = anOrder({
      shipping: { ...courierShipping, discountAmount: UAH(5000), shippingPayableTotal: UAH(0) },
      shippingTotal: UAH(5000),
      discountTotal: UAH(-5000),
      total: UAH(2000),
      discounts: [
        {
          source: "coupons",
          code: "FREESHIP",
          type: "free_shipping",
          merchandiseAmount: UAH(0),
          shippingAmount: UAH(5000),
          totalAmount: UAH(5000),
        },
      ],
      shippingDiscountTotal: UAH(5000),
    });
    const html = orderHtml(order);
    expect(html).toContain("Delivery discount");
    expect(html).toMatch(/<dt[^>]*>Delivery discount<\/dt><dd[^>]*>-UAH\u00a050\.00</);
    expect(html).toContain("Delivery after the discount");
    expect(html).not.toContain("Discount (FREESHIP)");
    expect(html).not.toContain("After the discount</dt>");
  });

  it("legacy order: one line from the existing discount adjustment, allocation shown as unavailable", () => {
    const order = anOrder({
      items: [{ ...firstItem(), discountAmount: null, paidLineTotal: null }],
      discountTotal: UAH(-300),
      total: UAH(1700),
      adjustments: [
        {
          kind: "discount",
          code: "OLD",
          label: "Spring sale",
          amount: UAH(-300),
          includedInPrice: false,
        },
      ],
      merchandiseDiscountTotal: null,
      shippingDiscountTotal: null,
    });
    const html = orderHtml(order);
    expect(html).toContain("Spring sale");
    expect(html).toContain(text(-300));
    expect(html).toContain("Discount share");
    expect(html).toContain("Not available for this order");
    expect(html).not.toContain("Discount (");
  });

  it("legacy order without a discount adjustment uses the generic label", () => {
    const html = orderHtml(
      anOrder({
        items: [{ ...firstItem(), discountAmount: null, paidLineTotal: null }],
        discountTotal: UAH(-300),
        total: UAH(1700),
        merchandiseDiscountTotal: null,
        shippingDiscountTotal: null,
      }),
    );
    expect(html).toMatch(/<dt[^>]*>Discount<\/dt><dd[^>]*>-UAH/);
  });

  it("keys the totals rows by kind, so a legacy discount label equal to another row's label keeps both rows", () => {
    const order = anOrder({
      items: [{ ...firstItem(), discountAmount: null, paidLineTotal: null }],
      taxTotal: UAH(100),
      discountTotal: UAH(-300),
      total: UAH(1800),
      adjustments: [
        {
          kind: "discount",
          code: "OLD",
          label: "Subtotal",
          amount: UAH(-300),
          includedInPrice: false,
        },
      ],
      merchandiseDiscountTotal: null,
      shippingDiscountTotal: null,
    });
    const money = (value: Order["total"]) => formatMoney(value, 2, "en");
    const rows = orderTotalsRows(t, order, money);
    expect(rows.map((row) => row.label)).toEqual(["Subtotal", "Subtotal", "Tax"]);
    expect(rows.map((row) => row.id)).toEqual(["subtotal", "discount-aggregate", "tax"]);
    const html = orderHtml(order);
    expect(html.split(">Subtotal</dt>").length - 1).toBe(2);
    expect(html).toContain(text(-300));
  });

  it("a code-free order shows no discount row and no per-line or delivery detail", () => {
    const html = orderHtml(anOrder({ shipping: courierShipping, shippingTotal: UAH(5000) }));
    expect(html).not.toContain("Discount");
    expect(html).not.toContain("After the discount");
    expect(html).not.toContain("Delivery after the discount");
    expect(html).not.toContain("Not available for this order");
  });
});
