import { Button, createTranslator } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import type { FormEvent, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkoutConfig } from "../config/checkout";
import { messagesByLocale } from "../messages";
import { pickClientMessages } from "../lib/client-messages";
import { checkoutPaymentContext } from "../lib/checkout-payment";
import { initialPaymentMethodsState, type PaymentMethodsState } from "../lib/payment-methods-store";
import { EXTENSION_BUSY_KEY, initialCartState, type CartState } from "../lib/cart-store";
import { initialShippingState, type ShippingState } from "../lib/shipping-model";
import { initialCheckoutValues } from "../lib/checkout-form";
import { initialCheckoutState, type CheckoutState } from "../lib/checkout-store";
import { clientFailure, failureFromResult } from "../lib/failure";
import { formatMoney } from "../lib/money";
import { cartLine, cartOf } from "../lib/test-fixtures";
import { CheckoutPage, CheckoutPageView, type CheckoutPageViewProps } from "./checkout-page";
import { I18nProvider } from "./i18n-provider";
import { SessionProvider } from "./session-provider";
import * as formModule from "./use-form";
import * as checkoutModule from "../lib/checkout-store";
import { phoneFailure, phonePlaceholder } from "../lib/phone";
import { useConfirmAlertFocus } from "./use-confirm-alert-focus";
import { CheckoutSummary } from "./checkout-summary";
import { CheckoutSection } from "./checkout-section";
import {
  findElements,
  leftoverText,
  sentinelTranslator,
  textAttributes,
  textOf,
} from "./test-helpers";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

const { uk, en } = messagesByLocale;

const t = sentinelTranslator();

/** Two lines whose totals do NOT add up to the cart total: the view must show the API's total, never a sum. */
const cart = cartOf(
  [
    cartLine("a", { title: "§title-a", lineTotal: { amount: 1000, currency: "UAH" } }),
    cartLine("b", { title: "§title-b", lineTotal: { amount: 2000, currency: "UAH" }, quantity: 2 }),
  ],
  { subtotal: { amount: 4321, currency: "UAH" }, total: { amount: 4321, currency: "UAH" } },
);

/** One line the checkout would refuse for stock (with a count) and one without a count (999 of 22). */
const stockCart = cartOf(
  [
    cartLine("a", {
      title: "§title-a",
      lineTotal: { amount: 1000, currency: "UAH" },
      quantity: 5,
      insufficientStock: true,
      maxQuantity: 3,
    }),
    cartLine("b", {
      title: "§title-b",
      lineTotal: { amount: 2000, currency: "UAH" },
      quantity: 999,
      insufficientStock: true,
    }),
  ],
  { subtotal: { amount: 4321, currency: "UAH" }, total: { amount: 4321, currency: "UAH" } },
);

function ready(value = cart): CartState {
  return { ...initialCartState, status: "ready", cart: value };
}

/** The shop has no active shipping method: the options answer is empty, the checkout is the one without delivery. */
const noMethods: ShippingState = {
  ...initialShippingState,
  started: true,
  answer: { subtotal: { amount: 4321, currency: "UAH" }, options: [] },
  appliedSeq: 1,
};

function props(overrides: Partial<CheckoutPageViewProps> = {}): CheckoutPageViewProps {
  const result: CheckoutPageViewProps = {
    t,
    locale: "uk",
    exponent: 2,
    config: checkoutConfig,
    cartState: ready(),
    checkout: initialCheckoutState,
    shipping: noMethods,
    paymentMethods: {
      ...initialPaymentMethodsState,
      answer: { methods: [], manualFallback: true, reasons: [] },
    },
    pickup: null,
    signedIn: false,
    values: initialCheckoutValues(checkoutConfig),
    failure: null,
    pending: false,
    summaryRef: null,
    ordersHref: null,
    signInHref: "/uk/account/login?next=%2Fuk%2Fcheckout",
    onValueChange: vi.fn(),
    onSubmit: vi.fn(),
    onAcknowledge: vi.fn(),
    onConfirmTotal: vi.fn(),
    onConfirmShipping: vi.fn(),
    onSelectMethod: vi.fn(),
    onRetryShipping: vi.fn(),
    onRetryCart: vi.fn(),
    ...overrides,
  };
  if (result.paymentMethods !== undefined && result.paymentMethods.context === null) {
    result.paymentMethods = {
      ...result.paymentMethods,
      context: checkoutPaymentContext(
        result.cartState.cart,
        result.shipping,
        result.values,
        result.config,
      ),
    };
  }
  return result;
}

/** Data in the markup (amounts formatted by Intl, the country name from Intl.DisplayNames), not text of the template. */
function withoutData(html: string): string {
  // Phone picker labels/flags/dial codes are library/Intl data; exclude only that control and its display.
  let rest = html
    .replace(/<select[^>]*id="[^"]*phone-country"[\s\S]*?<\/select>/g, "")
    .replace(/<span aria-hidden="true">[\p{Regional_Indicator} ]+\+\d+<\/span>/gu, "");
  for (const amount of [1000, 2000, 4321]) {
    rest = rest.split(formatMoney({ amount, currency: "UAH" }, 2, "uk")).join(" ");
  }
  return rest.split("Україна").join(" ").replaceAll("+380", " ");
}

const render = (overrides: Partial<CheckoutPageViewProps> = {}) =>
  renderToStaticMarkup(<CheckoutPageView {...props(overrides)} />);

function tagOf(html: string, id: string): string {
  const match = html.match(new RegExp(`<(input|select)[^>]*id="${id}"[^>]*>`));
  expect(match, `control #${id}`).not.toBeNull();
  return (match as RegExpMatchArray)[0];
}

function submitButton(html: string): string {
  const button = html.match(/<button[^>]*type="submit"[^>]*>/)?.[0];
  expect(button).toBeDefined();
  return button ?? "";
}

function expectFadedSubmit(html: string) {
  const button = submitButton(html);
  expect(button).toContain(' disabled=""');
  expect(button).toContain("disabled:opacity-50");
  expect(button).not.toContain("border-dashed");
}

describe("checkout page: states of the cart", () => {
  it.each([
    ["loading", initialCartState],
    ["error", { ...initialCartState, status: "error" }],
    ["empty", ready(cartOf([]))],
    ["ready", ready()],
  ] as const)("shows the demo info only when enabled in the %s state", (_name, cartState) => {
    const enabled = render({ cartState, demoNotice: true });
    expect(enabled).toContain("§demo.checkout");
    expect(enabled).toMatch(
      /role="status"[^>]*class="[^"]*border-foreground[^>]*>§demo\.checkout<\/div>/,
    );
    expect(render({ cartState, demoNotice: false })).not.toContain("§demo.checkout");
    expect(render({ cartState })).not.toContain("§demo.checkout");
  });

  it("matches the three section headers and responsive summary while the cart loads", () => {
    const html = render({ cartState: initialCartState });
    expect(html).toContain('class="grid gap-8 lg:grid-cols-3" aria-busy="true"');
    expect(html).toContain('class="flex flex-col gap-4 lg:col-start-3 lg:row-start-1"');
    expect(html).toContain(
      'class="flex flex-col gap-6 lg:col-span-2 lg:col-start-1 lg:row-start-1"',
    );
    expect(html.match(/size-8 shrink-0 rounded-full/g)).toHaveLength(3);
    expect(html).toMatch(/<span class="sr-only" role="status">§checkout\.loading<\/span>/);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).not.toContain("<form");
    expect(html).not.toContain("animate-spin");
  });

  it("shows a retry when the cart could not be read", () => {
    const onRetryCart = vi.fn();
    const state: CartState = {
      ...initialCartState,
      status: "error",
      failure: clientFailure("errors.network"),
    };
    const element = CheckoutPageView(props({ cartState: state, onRetryCart }));
    const [retry] = findElements(element, (node) => node.type === Button);
    (retry?.props.onClick as () => void)();
    expect(onRetryCart).toHaveBeenCalledTimes(1);
    expect(renderToStaticMarkup(element)).toContain("§errors.network");
  });

  it("shows the empty state with a link to the catalog for an empty cart, and no form", () => {
    const html = render({ cartState: ready(cartOf([])) });
    expect(html).toContain("§checkout.empty.title");
    expect(html).toContain('href="/uk/catalog"');
    expect(html).not.toContain("<form");
  });
});

describe("checkout page: the form", () => {
  it("labels every control and gives it the autocomplete token of its meaning", () => {
    const html = render();
    const expected: Record<string, string> = {
      "checkout-email": "email",
      "checkout-phone": "tel",
      "checkout-firstName": "given-name",
      "checkout-lastName": "family-name",
      "checkout-shippingAddress-countryCode": "country",
      "checkout-shippingAddress-region": "address-level1",
      "checkout-shippingAddress-city": "address-level2",
      "checkout-shippingAddress-postalCode": "postal-code",
      "checkout-shippingAddress-line1": "address-line1",
      "checkout-shippingAddress-line2": "address-line2",
    };
    for (const [id, token] of Object.entries(expected)) {
      expect(tagOf(html, id), id).toContain(`autoComplete="${token}"`);
      expect(html, `label of ${id}`).toContain(`for="${id}"`);
    }
    expect(tagOf(html, "checkout-email")).toContain('type="email"');
    expect(tagOf(html, "checkout-phone")).toContain('type="tel"');
    expect(tagOf(html, "checkout-phone")).toContain('placeholder="(__) ___-__-__"');
    expect(tagOf(html, "checkout-phone")).not.toContain("aria-describedby=");
    expect(tagOf(html, "checkout-phone-country")).toContain(
      'aria-label="§checkout.field.phone.country"',
    );
    expect(html).toContain("🇺🇦 +380</span>");

    expect(html).toContain("<form");
    expect(html).toContain("noValidate");
  });

  it("asks for a shipping address ONLY when the cart requires shipping", () => {
    const shipping = render();
    expect(shipping).toContain('name="shippingAddress.city"');
    expect(shipping).toContain('<option value="UA" selected="">');
    expect(shipping).not.toContain("§checkout.address.none");
    const digital = render({
      cartState: ready(cartOf([cartLine("a")], { requiresShipping: false })),
    });
    expect(digital).not.toContain("shippingAddress");
    expect(digital).toContain("§checkout.address.none");
  });

  it("marks required fields from the config and the optional ones in their label", () => {
    const html = render();
    expect(tagOf(html, "checkout-shippingAddress-city")).toContain("required");
    expect(tagOf(html, "checkout-shippingAddress-region")).not.toContain("required");
    expect(html).toContain("§checkout.field.optional");
  });

  it("asks a guest for the email and offers sign-in; a customer may leave the email blank", () => {
    const guest = render();
    expect(tagOf(guest, "checkout-email")).toContain("required");
    expect(guest).toContain('href="/uk/account/login?next=%2Fuk%2Fcheckout"');
    const customer = render({ signedIn: true });
    expect(tagOf(customer, "checkout-email")).not.toContain("required");
    expect(customer).toContain("§checkout.field.email.hintCustomer");
    expect(customer).not.toContain("§checkout.signIn");
  });

  it("shows the API's field errors on their fields and in the summary, linked by id", () => {
    const failure = failureFromResult({
      ok: false,
      status: 400,
      retryAfter: null,
      problem: {
        type: "about:blank",
        title: "t",
        status: 400,
        code: "validation_failed",
        detail: "English detail",
        errors: [
          { path: "shippingAddress.city", code: "empty" },
          { path: "shippingAddress", code: "shipping_address_required" },
        ],
      },
    });
    const html = render({ failure });
    expect(tagOf(html, "checkout-shippingAddress-city")).toContain('aria-invalid="true"');
    expect(html).toContain('href="#checkout-shippingAddress-city"');
    expect(html).toContain('href="#checkout-shippingAddress-countryCode"');
    expect(html).toContain("§errors.field.shipping_address_required");
    expect(html).not.toContain("English detail");
  });

  it("disables the submit with an accessible busy state while the order is sent", () => {
    const html = render({ pending: true });
    expectFadedSubmit(html);
    expect(submitButton(html)).toContain('aria-busy="true"');
    expect(html).toContain("§checkout.submitting");
  });

  it("states the neutral payment wording while the shop takes no payment online", () => {
    const html = render();
    expect(html).toContain("§checkout.payment.note");
    expect(html).not.toContain("§checkout.payment.noteOnline");
    expect(en["checkout.payment.note"]).toMatch(/contact you to arrange payment/);
    expect(en["checkout.payment.note"]).toMatch(/No payment is taken on this site/);
  });

  it("states the online payment wording only when the shop takes payments online, and never asks for card details", () => {
    const html = renderToStaticMarkup(
      CheckoutPageView(
        props({
          paymentMethods: {
            ...initialPaymentMethodsState,
            selected: "fake",
            answer: {
              methods: [{ code: "fake", kind: "online", labelKey: "payment.method.fake" }],
              manualFallback: false,
              reasons: [],
            },
          },
        }),
      ),
    );
    expect(html).toContain("§checkout.payment.noteOnline");
    expect(html).not.toContain("§checkout.payment.note<");
    expect(en["checkout.payment.noteOnline"]).toMatch(/does not take or store card details/);
    // The wording that says "no payment is taken" must not be shown beside a pay button.
    expect(en["checkout.payment.noteOnline"]).not.toMatch(/No payment is taken/);
    for (const messages of [en, uk]) {
      // Legal copy describes the card data the shop does not receive; checkout copy must never request it.
      const nonLegal = Object.fromEntries(
        Object.entries(messages).filter(([key]) => !key.startsWith("legal.")),
      );
      expect(JSON.stringify(nonLegal)).not.toMatch(/card number|номер картки/i);
    }
    // The checkout form itself has no card field (the card is entered on the provider's page).
    expect(html).not.toMatch(/autocomplete="cc-|name="card/);
  });
});

describe("checkout page: blocks and confirmations", () => {
  it.each<[string, PaymentMethodsState]>([
    ["loading", { ...initialPaymentMethodsState, pending: true }],
    ["failed", { ...initialPaymentMethodsState, failure: clientFailure("errors.network") }],
    [
      "unselected",
      {
        ...initialPaymentMethodsState,
        answer: {
          methods: [
            { code: "fake", kind: "online" as const, labelKey: "payment.method.fake" },
            { code: "liqpay", kind: "online" as const, labelKey: "payment.method.liqpay" },
          ],
          manualFallback: false,
          reasons: [],
        },
      },
    ],
    [
      "stale context",
      {
        ...initialPaymentMethodsState,
        context: { key: "old-cart", body: {} },
        answer: { methods: [], manualFallback: true, reasons: [] },
      },
    ],
  ])(
    "keeps submit in the Tab order when payment methods are %s, but guards activation",
    (_name, paymentMethods) => {
      const onSubmit = vi.fn();
      for (const openSection of ["contact", "delivery"] as const) {
        const early = render({ paymentMethods, onSubmit, openSection });
        expect(early).toMatch(/<button type="submit"[^>]*border-dashed[\s"]/);
        expect(submitButton(early)).toContain('aria-describedby="checkout-blocked-reason"');
        expect(submitButton(early)).toContain('aria-disabled="true"');
        expect(submitButton(early)).not.toContain(' disabled=""');
        expect(early).toMatch(
          /id="checkout-blocked-reason"[^>]*role="status"[^>]*><span>§checkout\.blocked\.steps</,
        );
      }
      const element = CheckoutPageView(props({ paymentMethods, onSubmit, openSection: "payment" }));
      const html = renderToStaticMarkup(element);
      expect(html).toMatch(/<button type="submit"[^>]*border-dashed[\s"]/);
      expect(html).toMatch(/<p[^>]*id="checkout-blocked-reason"[^>]*class="[^"]*text-foreground"/);
      const button = submitButton(html);
      expect(button).not.toMatch(/\sdisabled(?:[\s=>])/);
      expect(button).not.toContain('tabindex="-1"');
      expect(button).toContain('aria-disabled="true"');
      expect(button).toContain('aria-describedby="checkout-blocked-reason"');
      expect(html).toMatch(/<p[^>]*id="checkout-blocked-reason"[^>]*role="status"/);
      expect(html).toMatch(/id="checkout-blocked-reason"[^>]*><span>§payment\.method\.required</);
      expect(html).not.toContain("§checkout.blocked.steps");
      const preventDefault = vi.fn();
      const event = {
        preventDefault,
      } as unknown as FormEvent<HTMLFormElement>;
      const [form] = findElements(element, (node) => node.type === "form");
      const submit = form?.props.onSubmit as (event: FormEvent<HTMLFormElement>) => void;
      submit(event);
      submit(event);
      expect(preventDefault).toHaveBeenCalledTimes(2);
      expect(onSubmit).not.toHaveBeenCalled();

      const readyView = CheckoutPageView(props({ onSubmit }));
      const [readyForm] = findElements(readyView, (node) => node.type === "form");
      (readyForm?.props.onSubmit as (event: FormEvent<HTMLFormElement>) => void)(event);
      expect(onSubmit).toHaveBeenCalledExactlyOnceWith(event);
    },
  );

  it.each(["contact", "delivery", "payment"] as const)(
    "keeps submit available with a selected payment method while %s is open",
    (openSection) => {
      const html = render({
        openSection,
        paymentMethods: {
          ...initialPaymentMethodsState,
          selected: "fake",
          answer: {
            methods: [{ code: "fake", kind: "online", labelKey: "payment.method.fake" }],
            manualFallback: false,
            reasons: [],
          },
        },
      });
      const button = submitButton(html);
      expect(button).not.toMatch(/ (?:aria-)?disabled=|aria-describedby=|border-dashed[\s"]/);
      expect(button).toContain(openSection === "payment" ? "bg-primary " : "border-foreground ");
      expect(html).not.toContain("§checkout.blocked.steps");
    },
  );

  it("natively disables submit and explains an ongoing cart update", () => {
    const html = render({ cartState: { ...ready(), busy: [EXTENSION_BUSY_KEY] } });
    expectFadedSubmit(html);
    expect(html).toMatch(
      /id="checkout-blocked-reason"[^>]*><span>§checkout\.blocked\.cartUpdating</,
    );
  });

  it("still natively disables submission while sending, even when payment discovery also blocks", () => {
    const html = render({
      pending: true,
      cartState: ready(stockCart),
      paymentMethods: initialPaymentMethodsState,
    });
    expectFadedSubmit(html);
    expect(submitButton(html)).toContain('aria-busy="true"');
  });

  it("blocks the submit while prices changed and offers OK (acknowledge)", () => {
    const changed = cartOf(
      [
        cartLine("a", {
          notices: [{ code: "price_changed", previousAmount: { amount: 1500, currency: "UAH" } }],
        }),
      ],
      { total: { amount: 1999, currency: "UAH" } },
    );
    const onAcknowledge = vi.fn();
    const element = CheckoutPageView(props({ cartState: ready(changed), onAcknowledge }));
    const html = renderToStaticMarkup(element);
    expectFadedSubmit(html);
    expect(submitButton(html)).toContain('aria-describedby="checkout-blocked-reason"');
    expect(html).toContain('id="checkout-blocked-reason"');
    expect(html).toContain("§checkout.blocked.pricesChanged");
    expect(html).toContain("§cart.notice.priceChanged.detail");
    expect(html).toMatch(/aria-expanded="true" aria-controls="checkout-summary-details"/);
    expect(html).toContain('id="checkout-summary-details" class="flex flex-col gap-4"');
    expect(render({ cartState: ready(changed), summaryOpen: false })).toMatch(
      /aria-expanded="false" aria-controls="checkout-summary-details"/,
    );
    const [ok] = findElements(
      element,
      (node) => node.type === Button && textOf(node.props.children as never) === "§cart.banner.ok",
      [CheckoutSummary],
    );
    (ok?.props.onClick as () => void)();
    expect(onAcknowledge).toHaveBeenCalledTimes(1);
  });

  it("after cart_changed shows the NEW total from the API and blocks until it is confirmed", () => {
    const onConfirmTotal = vi.fn();
    const checkout: CheckoutState = { ...initialCheckoutState, needsConfirmation: true };
    const element = CheckoutPageView(props({ checkout, onConfirmTotal }));
    const html = renderToStaticMarkup(element);
    expectFadedSubmit(html);
    expect(html).toContain("§checkout.confirm.title");
    expect(html).toMatch(/aria-expanded="true" aria-controls="checkout-summary-details"/);
    const [confirm] = findElements(
      element,
      (node) =>
        node.type === Button && textOf(node.props.children as never) === "§checkout.confirm.button",
      [CheckoutSummary],
    );
    (confirm?.props.onClick as () => void)();
    expect(onConfirmTotal).toHaveBeenCalledTimes(1);
  });

  it.each([
    { key: "errors.cart_changed", needsConfirmation: true, priceChanged: false, hidden: true },
    { key: "errors.cart_changed", needsConfirmation: false, priceChanged: true, hidden: true },
    { key: "errors.cart_changed", needsConfirmation: false, priceChanged: false, hidden: false },
    { key: "errors.generic", needsConfirmation: true, priceChanged: false, hidden: false },
  ])(
    "renders the form summary for $key with confirmation=$needsConfirmation and price notice=$priceChanged",
    ({ key, needsConfirmation, priceChanged, hidden }) => {
      const failure = clientFailure(key);
      const shown = priceChanged
        ? cartOf([
            cartLine("a", {
              notices: [
                { code: "price_changed", previousAmount: { currency: "UAH", amount: 1500 } },
              ],
            }),
          ])
        : cart;
      function View() {
        const hideFormSummary = useConfirmAlertFocus(failure, needsConfirmation, shown, vi.fn());
        return (
          <CheckoutPageView
            {...props({
              cartState: ready(shown),
              failure,
              hideFormSummary,
              checkout: { ...initialCheckoutState, needsConfirmation },
            })}
          />
        );
      }
      expect(renderToStaticMarkup(<View />).includes("§account.form.errorTitle")).toBe(!hidden);
    },
  );

  it("blocks a cart that is not purchasable and says why", () => {
    const html = render({ cartState: ready(cartOf([cartLine("a")], { purchasable: false })) });
    expectFadedSubmit(html);
    expect(html).toContain("§checkout.blocked.notPurchasable");
  });

  it("refuses to submit without a secure context and warns when the attempt cannot be kept", () => {
    const insecure = render({ checkout: { ...initialCheckoutState, insecure: true } });
    expectFadedSubmit(insecure);
    expect(insecure).toContain("§checkout.error.insecureContext");
    const volatile = render({ checkout: { ...initialCheckoutState, attemptPersistent: false } });
    expect(volatile).toContain("§checkout.warning.storage");
    expect(submitButton(volatile)).not.toMatch(/ (?:aria-)?disabled=/);
  });

  // Review SQ-02 (2026-11-02), plan 2026-11-03: the stock refusal came only after the whole form was filled in; the cart's
  // `insufficientStock` now says which lines the checkout would refuse.
  it("lists the lines the checkout would refuse for stock above the form, links each to the cart and flags the submit", () => {
    const flaggedCart = cartOf([
      cartLine("a", {
        title: "§title-a",
        availability: "out_of_stock",
        notices: [{ code: "out_of_stock" }],
        insufficientStock: true,
        maxQuantity: 0,
      }),
      cartLine("b", { title: "§title-b", availability: "low_stock", quantity: 3 }),
      cartLine("c", { title: "§title-c", quantity: 999, insufficientStock: true }),
    ]);
    const html = render({ cartState: ready(flaggedCart) });
    const form = html.indexOf("<form");
    const alert = html.indexOf("§checkout.stock.title");
    expect(alert).toBeGreaterThan(-1);
    expect(alert).toBeLessThan(form);
    expect(html.indexOf('href="/uk/cart#cart-line-a"')).toBeLessThan(form);
    expect(html).toContain('href="/uk/cart#cart-line-c"');
    expect(html).not.toContain("#cart-line-b");
    expect(html).toContain("§cart.stock.none");
    expect(html).toContain("§cart.stock.short");
    // Owner's Q2 (UX plan 2026-12-09, A4): unavailable, not disabled: focusable, dashed, with the reason and the cart link.
    expect(submitButton(html)).not.toMatch(/\sdisabled(?:[\s=>])/);
    expect(submitButton(html)).toContain('aria-disabled="true"');
    expect(submitButton(html)).toContain('aria-describedby="checkout-blocked-reason"');
    expect(html).toMatch(/<button type="submit"[^>]*border-dashed[ "]/);
    expect(html).toMatch(
      /<p id="checkout-blocked-reason" role="status" tabindex="-1" class="[^"]*text-danger"><span>§checkout.blocked.quantity<\/span> <a[^>]*href="\/uk\/cart">§checkout.goToCart<\/a><\/p>/,
    );
    expect(html).toContain('id="checkout-stock-warning"');
    // Enter in a field (or a click) submits nothing and takes the shopper to the reason, next to the cart link.
    const onSubmit = vi.fn();
    const blocked = CheckoutPageView(props({ cartState: ready(flaggedCart), onSubmit }));
    const [blockedForm] = findElements(blocked, (node) => node.type === "form");
    const preventDefault = vi.fn();
    const reason = { focus: vi.fn() };
    vi.stubGlobal("document", {
      getElementById: (id: string) => (id === "checkout-blocked-reason" ? reason : null),
    });
    try {
      (blockedForm?.props.onSubmit as (event: FormEvent<HTMLFormElement>) => void)({
        preventDefault,
      } as unknown as FormEvent<HTMLFormElement>);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(reason.focus).toHaveBeenCalledTimes(1);
    // Colour review C2: lines that must change are red, not amber.
    expect(html).toMatch(
      /role="alert"[^>]*class="[^"]*border-danger|class="[^"]*border-danger[^"]*"[^>]*role="alert"/,
    );
    // A low-stock line that fits says nothing here (the PR 213 "confirmed at checkout" note is gone).
    const low = render({
      cartState: ready(cartOf([cartLine("b", { availability: "low_stock", quantity: 3 })])),
    });
    expect(low).not.toContain("§checkout.stock.");
    expect(submitButton(low)).not.toContain("aria-describedby");
    expect(render()).not.toContain("§checkout.stock.");
  });

  // The 409 cart_changed path itself (its cart applied with the hints) is driven through the store in
  // `lib/checkout-store.spec.ts`; here: the warning also shows while the new total waits for confirmation.
  it("keeps the stock warning above the form while a changed total waits for confirmation", () => {
    const changed = cartOf([
      cartLine("a", { title: "§title-a", quantity: 4, insufficientStock: true, maxQuantity: 2 }),
    ]);
    const html = render({
      cartState: ready(changed),
      checkout: { ...initialCheckoutState, needsConfirmation: true },
    });
    expect(html.indexOf("§checkout.stock.title")).toBeLessThan(html.indexOf("<form"));
    expect(html).toContain("§cart.stock.only");
  });

  // UX plan 2026-12-09, lane A4 (review finding 3): the confirm button is in the summary, out of sight from the bar.
  it("offers Review in the bar for a confirmation, which scrolls to the summary's alert and focuses it", () => {
    const element = CheckoutPageView(
      props({ checkout: { ...initialCheckoutState, needsConfirmation: true } }),
    );
    const html = renderToStaticMarkup(element);
    expect(html).toMatch(
      /<div id="checkout-confirm-alert" tabindex="-1"[^>]*>.*§checkout.confirm.title/,
    );
    expect(html).toMatch(
      /<p id="checkout-blocked-reason"[^>]*><span>§checkout.blocked.confirmTotal<\/span> <button type="button"[^>]*>§checkout.blocked.review<\/button>/,
    );
    const alert = { scrollIntoView: vi.fn(), focus: vi.fn() };
    vi.stubGlobal("document", {
      getElementById: (id: string) => (id === "checkout-confirm-alert" ? alert : null),
    });
    try {
      // The reason line is its own component: render it to reach its button.
      const [reason] = findElements(
        element,
        (node) => typeof node.type === "function" && node.type.name === "BarReason",
      );
      const line = (reason?.type as (props: unknown) => ReactNode)(reason?.props);
      const [review] = findElements(line, (node) => node.type === "button");
      (review?.props.onClick as () => void)();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(alert.scrollIntoView).toHaveBeenCalledWith({ block: "center" });
    expect(alert.focus).toHaveBeenCalledWith({ preventScroll: true });
    // A step still to take has no Review: its fix is in the form, next to the bar.
    const method = render({ openSection: "payment" });
    expect(method).not.toContain("§checkout.blocked.review");
  });

  it("shows one alert per refusal: the form's summary, not also the stock list (colour review C2)", () => {
    const flagged = cartOf([
      cartLine("a", {
        title: "§title-a",
        availability: "out_of_stock",
        notices: [{ code: "out_of_stock" }],
        insufficientStock: true,
        maxQuantity: 0,
      }),
    ]);
    const before = render({ cartState: ready(flagged) });
    expect(before).toContain("§checkout.stock.title");
    expect(before).toMatch(
      /class="[^"]*border-danger text-danger[^"]*"><svg[^>]*>.*?<\/svg>§availability.out_of_stock/,
    );
    expect(before).toMatch(/<span class="text-end tabular-nums">/);
    const errors = [
      { index: 0, code: "insufficient_stock", messageKey: "errors.field.insufficient_stock" },
    ];
    const refused = render({
      cartState: ready(flagged),
      checkout: { ...initialCheckoutState, lineErrors: { cart: flagged, errors } },
      failure: clientFailure("errors.checkout_refused"),
    });
    expect(refused).not.toContain("§checkout.stock.title");
    expect(refused).toContain("§errors.checkout_refused");
    expect(refused).toContain('id="checkout-line-0-refusal"');
    // The cart changed since the refusal: no line is marked any more, so the stock list is the guidance again.
    const stale = render({
      cartState: ready(flagged),
      checkout: {
        ...initialCheckoutState,
        lineErrors: { cart: cartOf([cartLine("z")]), errors },
      },
      failure: clientFailure("errors.checkout_refused"),
    });
    expect(stale).toContain("§checkout.stock.title");
  });

  it("marks the refused lines of checkout_refused, only for the cart they were refused in", () => {
    const errors = [
      { index: 1, code: "insufficient_stock", messageKey: "errors.field.insufficient_stock" },
    ];
    const html = render({ checkout: { ...initialCheckoutState, lineErrors: { cart, errors } } });
    expect(html).toContain('id="checkout-line-1-refusal"');
    expect(html).toContain('aria-describedby="checkout-line-1-refusal"');
    expect(html).not.toContain("checkout-line-0-refusal");
    const other = render({
      checkout: { ...initialCheckoutState, lineErrors: { cart: cartOf([cartLine("a")]), errors } },
    });
    expect(other).not.toContain("refusal");
    // The cart is read again after an insufficient_stock refusal: the same lines in a new answer keep their errors.
    const reread = render({
      cartState: ready(cartOf(cart.lines.map((line) => ({ ...line })))),
      checkout: { ...initialCheckoutState, lineErrors: { cart, errors } },
    });
    expect(reread).toContain('id="checkout-line-1-refusal"');
    const changedQuantity = render({
      cartState: ready(cartOf(cart.lines.map((line) => ({ ...line, quantity: 1 })))),
      checkout: { ...initialCheckoutState, lineErrors: { cart, errors } },
    });
    expect(changedQuantity).not.toContain("refusal");
  });

  it("puts the order summary before the form, collapsed below lg behind a toggle, and opens it for a refused line (mobile batch)", () => {
    const closed = render();
    expect(closed.indexOf('aria-labelledby="checkout-summary-heading"')).toBeLessThan(
      closed.indexOf("<form"),
    );
    expect(closed).toMatch(/aria-expanded="false" aria-controls="checkout-summary-details"/);
    expect(closed).toContain(
      'id="checkout-summary-details" class="flex flex-col gap-4 max-lg:hidden"',
    );
    expect(closed).toContain("§checkout.summary.toggleDetail");
    expect(render({ summaryOpen: true })).toMatch(
      /aria-expanded="true" aria-controls="checkout-summary-details"/,
    );
    const errors = [
      { index: 1, code: "insufficient_stock", messageKey: "errors.field.insufficient_stock" },
    ];
    const refused = render({ checkout: { ...initialCheckoutState, lineErrors: { cart, errors } } });
    expect(refused).toContain('id="checkout-summary-details" class="flex flex-col gap-4"');
    // The shopper can still close it after a refusal, and the toggle says so (review m2 of PR 216).
    const closedAfterRefusal = render({
      checkout: { ...initialCheckoutState, lineErrors: { cart, errors } },
      summaryOpen: false,
    });
    expect(closedAfterRefusal).toMatch(
      /aria-expanded="false" aria-controls="checkout-summary-details"/,
    );
    expect(closedAfterRefusal).toContain(
      'id="checkout-summary-details" class="flex flex-col gap-4 max-lg:hidden"',
    );
    // The submit row sticks to the bottom below lg, with the total.
    expect(closed).toMatch(
      /class="fk-sticky-bottom fk-bottom-bar[^"]*max-lg:sticky max-lg:bottom-0/,
    );
  });

  it("links a customer at the open-order limit to the order history", () => {
    expect(render({ ordersHref: "/uk/account/orders" })).toContain('href="/uk/account/orders"');
  });
});

describe("checkout page: money and text", () => {
  it("shows the API's subtotal and total, never a sum of the lines", () => {
    const real = createTranslator(uk, "uk");
    const html = renderToStaticMarkup(<CheckoutPageView {...props({ t: real })} />);
    expect(html).toContain(formatMoney({ amount: 4321, currency: "UAH" }, 2, "uk"));
    expect(html).not.toContain(formatMoney({ amount: 3000, currency: "UAH" }, 2, "uk"));
    expect(html).toContain(formatMoney({ amount: 2000, currency: "UAH" }, 2, "uk"));
  });

  it("has no hardcoded text and one h1 followed by h2 sections", () => {
    for (const overrides of [
      {},
      { signedIn: true },
      {
        checkout: {
          ...initialCheckoutState,
          needsConfirmation: true,
          insecure: true,
          attemptPersistent: false,
        },
      },
      { cartState: ready(cartOf([])) },
      { cartState: ready(stockCart) },
    ] satisfies Partial<CheckoutPageViewProps>[]) {
      const html = render(overrides);
      expect(leftoverText(withoutData(html))).toBe("");
      for (const attribute of textAttributes(html))
        expect(
          leftoverText(attribute.replace(phonePlaceholder(checkoutConfig.phoneDefaultCountry), "")),
        ).toBe("");
      expect(html.match(/<h1/g)).toHaveLength(1);
    }
    const headings = [...render().matchAll(/<h([1-6])/g)].map((match) => Number(match[1]));
    expect(headings[0]).toBe(1);
    for (let index = 1; index < headings.length; index += 1) {
      expect((headings[index] as number) - (headings[index - 1] as number)).toBeLessThanOrEqual(1);
    }
  });

  it("renders in both locales with the real messages", () => {
    for (const [locale, messages] of [
      ["uk", uk],
      ["en", en],
    ] as const) {
      const html = renderToStaticMarkup(
        <CheckoutPageView
          {...props({ t: createTranslator(pickClientMessages(messages), locale), locale })}
        />,
      );
      expect(html).toContain(messages["checkout.submit"]);
      const stock = renderToStaticMarkup(
        <CheckoutPageView
          {...props({
            t: createTranslator(pickClientMessages(messages), locale),
            locale,
            cartState: ready(stockCart),
          })}
        />,
      );
      expect(stock).toContain(messages["checkout.stock.title"]);
      expect(stock).toContain(messages["checkout.stock.description"]);
    }
  });
});

describe("checkout accordion markup", () => {
  it("exposes the automatic opening signal only after the section choice settles", () => {
    expect(render()).not.toContain("data-sections-ready");
    expect(render({ sectionsSettled: false })).not.toContain("data-sections-ready");
    expect(render({ sectionsSettled: true })).toMatch(/<form[^>]*data-sections-ready="true"/);
  });

  it("keeps exactly one panel open, with labelled regions and hidden mounted content", () => {
    const html = render();
    const headers = [
      ...html.matchAll(
        /<button[^>]*id="checkout-section-(contact|delivery|payment)-header"[^>]*>/g,
      ),
    ].map((match) => match[0]);
    expect(headers).toHaveLength(3);
    expect(headers.filter((header) => header.includes('aria-expanded="true"'))).toHaveLength(1);
    for (const id of ["contact", "delivery", "payment"]) {
      const header = headers.find((tag) => tag.includes(`checkout-section-${id}-header`));
      expect(header).toContain(`aria-controls="checkout-section-${id}-content"`);
      expect(html).toMatch(
        new RegExp(
          `<div id="checkout-section-${id}-content" role="region" aria-labelledby="checkout-section-${id}-header"[^>]*${id === "contact" ? ">" : "hidden"}`,
        ),
      );
      expect(header).toContain('aria-disabled="true"'); // open Contact cannot collapse; later sections are locked
      expect(header).toContain("min-h-11");
    }
    expect(tagOf(html, "checkout-shippingAddress-city")).toContain('name="shippingAddress.city"');
    expect(html).toContain('id="checkout-section-delivery-locked" class="sr-only"');
    expect(html).not.toContain('id="checkout-section-delivery-summary"');
    expect(headers[1]).toContain('aria-describedby="checkout-section-delivery-locked"');
  });
  it("includes visible Edit in a reachable closed header's name and describes it with its summary", () => {
    const values = {
      ...initialCheckoutValues(checkoutConfig),
      email: "olena@example.test",
      phone: "(50) 123-45-67",
      firstName: "Olena",
      lastName: "Shevchenko",
      "shippingAddress.city": "Kyiv",
      "shippingAddress.line1": "Street 1",
    };
    const html = render({
      values,
      openSection: "payment",
      t: createTranslator(en, "en"),
      locale: "en",
    });
    expect(html).toMatch(
      /id="checkout-section-contact-header"[^>]*aria-describedby="checkout-section-contact-summary"[^>]*>[\s\S]*?<span[^>]*>Contact details<\/span><span[^>]*>Edit<\/span>/,
    );
    expect(html).toContain("Olena Shevchenko, +380 (50) 123-45-67, olena@example.test");
    expect(html).toContain("Street 1, Kyiv");
    expect(html).toMatch(/id="checkout-section-payment-header" aria-expanded="true"/);
    expect(html).not.toContain('id="checkout-section-payment-locked"');
  });
  it("renders loading and incomplete summaries, with attention only for entered values", () => {
    const blank = render({ openSection: "payment" });
    expect(blank).toContain("§checkout.section.notFilled");
    const attention = render({
      openSection: "payment",
      values: { ...initialCheckoutValues(checkoutConfig), phone: "123" },
    });
    expect(attention).toMatch(/text-warning[^>]*>§checkout.section.attention/);
    const loading = render({ shipping: { ...noMethods, pending: true } });
    expect(loading).toContain("§checkout.shipping.loading");
    expect(loading).not.toMatch(/text-warning[^>]*>§checkout.section.attention/);
  });
  it("numbers shown sections consecutively, checks completed badges and names the actual Continue destination", () => {
    const values = {
      ...initialCheckoutValues(checkoutConfig),
      email: "shopper@example.test",
      phone: "(50) 123-45-67",
      firstName: "Olena",
      lastName: "Shopper",
      "shippingAddress.city": "Kyiv",
      "shippingAddress.line1": "Street 1",
    };
    const real = createTranslator(en, "en");
    const complete = render({ values, t: real, locale: "en" });
    expect(complete).toContain("Continue to payment"); // completed Delivery is skipped
    expect(complete).not.toContain("Continue to delivery");
    const digital = render({
      values,
      t: real,
      locale: "en",
      openSection: "payment",
      cartState: ready(cartOf([cartLine("a")], { requiresShipping: false })),
    });
    expect(digital).toContain(
      '<span class="sr-only">2. </span><span class="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3"><span>Payment</span>',
    );
    expect(digital).not.toContain("checkout-section-delivery-header");
    expect(digital).toContain('<path d="m5 12 4 4 10-10"');
    const prompt = complete.indexOf(real("checkout.signInPrompt"));
    expect(prompt).toBeGreaterThan(complete.indexOf("<form"));
    expect(prompt).toBeLessThan(complete.indexOf('id="checkout-section-contact-header"'));
    expect(complete).toContain("grid gap-4 sm:grid-cols-2");
  });
  it("disables headers and Continue while pending, and describes a loading Delivery Continue", () => {
    const html = render({ pending: true });
    expect(
      [...html.matchAll(/<button[^>]*id="checkout-section-\w+-header"[^>]*>/g)].every((match) =>
        match[0].includes('disabled=""'),
      ),
    ).toBe(true);
    const view = CheckoutPageView(
      props({ openSection: "delivery", shipping: { ...noMethods, pending: true } }),
    );
    const continues = findElements(
      view,
      (node) =>
        node.type === Button &&
        textOf(node.props.children as never).startsWith("§checkout.section.continue."),
      [CheckoutSection],
    );
    const delivery = continues.find(
      (node) => node.props["aria-describedby"] === "checkout-section-delivery-loading",
    );
    expect(delivery?.props.disabled).toBe(true);
    expect(delivery?.props["aria-disabled"]).toBe(true);
  });
});

describe("checkout phone controller", () => {
  afterEach(() => vi.restoreAllMocks());
  it.each([
    ["(50) 123-45-67", "+380501234567"],
    ["+48 512 345 678", "+48512345678"],
    ["+49 151 12345678", "+4915112345678"],
    ["+1 (202) 555-0100", "+12025550100"],
  ])("validates and sends the field entry %s as E.164", async (phone, e164) => {
    const submit = vi.fn<ReturnType<typeof formModule.useForm>["submit"]>();
    const setValue = vi.fn();
    const dismissFieldError = vi.fn();
    const place = vi.fn().mockResolvedValue({ kind: "cartEmpty", href: "/en/cart" });
    const originalForm = formModule.useForm;
    const originalCheckout = checkoutModule.createCheckoutStore;
    vi.spyOn(formModule, "useForm").mockImplementation((options) => ({
      ...originalForm(options),
      failure: phoneFailure("phone", "too_short"),
      submit,
      setValue,
      dismissFieldError,
    }));
    vi.spyOn(checkoutModule, "createCheckoutStore").mockImplementation((options) => ({
      ...originalCheckout(options),
      submit: place,
    }));
    let view = <CheckoutPageView {...props()} />;
    function Probe() {
      view = CheckoutPage({ exponent: 2 });
      return null;
    }
    renderToStaticMarkup(
      <I18nProvider locale="en" messages={pickClientMessages(en)}>
        <SessionProvider locale="en" children={<Probe />} />
      </I18nProvider>,
    );
    const controller = view.props;
    controller.onValueChange("phone", phone);
    expect(dismissFieldError).toHaveBeenCalledWith("phone");
    controller.onSubmit({ preventDefault: vi.fn() } as unknown as FormEvent<HTMLFormElement>);
    const config = submit.mock.calls[0]?.[1];
    if (config === undefined) throw new Error("Missing checkout submit configuration");
    const values = { ...initialCheckoutValues(checkoutConfig), phone };
    expect(config.required).toContain("phone");
    expect(config.check?.({ ...values, phone: "" })).toBeNull();
    expect(config.check?.(values)).toBeNull();
    expect(await config.run(values)).toBeNull();
    expect(place).toHaveBeenCalledWith(expect.objectContaining({ phone: e164 }), {
      signedIn: false,
    });
  });
});
