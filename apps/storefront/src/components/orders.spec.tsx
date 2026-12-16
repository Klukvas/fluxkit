import type { Order, OrderStatus } from "@fluxkit/api-client";
import { Button, createTranslator } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { formatDateTime } from "../lib/date";
import { clientFailure } from "../lib/failure";
import { formatMoney } from "../lib/money";
import { ORDER_STATUSES } from "../lib/order-model";
import { initialOrderState, type CancelState } from "../lib/order-store";
import { messagesByLocale } from "../messages";
import { AccountOrdersView } from "./account-orders";
import {
  OrderLoadingView,
  SignedOutOrder,
  GuestOrderPage,
  OrderStatusView,
  SaveLinkView,
  copyLink,
} from "./guest-order-page";
import { OrderDetailsView, addressLines, headingParts } from "./order-details";
import { SiteShell } from "./site-shell";
import {
  findElements,
  leftoverText,
  sentinelTranslator,
  textAttributes,
  textOf,
} from "./test-helpers";

const { uk, en } = messagesByLocale;

const t = sentinelTranslator();
const shop = { currency: "UAH", exponent: 2 };
const idle: CancelState = initialOrderState.cancel;

function anOrder(overrides: Partial<Order> = {}): Order {
  const money = (amount: number) => ({ amount, currency: "UAH" });
  return {
    number: "7K3M-9QX2",
    status: "awaiting_payment",
    placedAt: "2026-10-19T10:00:00.000Z",
    expiresAt: "2026-10-19T10:30:00.000Z",
    currency: "UAH",
    items: [
      {
        sku: "§sku-1",
        productTitle: "§product-1",
        variantTitle: "§variant-1",
        optionValues: [{ option: "§option", value: "§value" }],
        imageUrl: null,
        unitPrice: money(1000),
        compareAtAmount: null,
        quantity: 2,
        lineTotal: money(2000),
        discountAmount: money(0),
        paidLineTotal: money(2000),
      },
    ],
    // The API's totals; a view that summed the lines would show 2000.
    subtotal: money(5555),
    shippingTotal: money(0),
    discountTotal: money(0),
    taxTotal: money(0),
    total: money(5555),
    adjustments: [],
    discounts: [],
    merchandiseDiscountTotal: money(0),
    shippingDiscountTotal: money(0),
    contact: { email: "§email", phone: "+380501234567", firstName: "§first", lastName: "§last" },
    shippingAddress: { countryCode: "UA", city: "§city", line1: "§line1", postalCode: "§zip" },
    billingAddress: null,
    shipping: null,
    shipments: [],
    history: [{ status: "awaiting_payment", at: "2026-10-19T10:00:00.000Z" }],
    payment: { canPay: false, providers: [], latest: null },
    ...overrides,
  };
}

function details(order: Order, cancel: CancelState = idle, handlers = {}) {
  return OrderDetailsView({
    order,
    t,
    locale: "uk",
    shop,
    cancel,
    onAskCancel: vi.fn(),
    onKeepOrder: vi.fn(),
    onConfirmCancel: vi.fn(),
    ...handlers,
  });
}

function withoutData(html: string): string {
  let rest = html;
  for (const amount of [1000, 2000, 5555])
    rest = rest.split(formatMoney({ amount, currency: "UAH" }, 2, "uk")).join(" ");
  for (const at of ["2026-10-19T10:00:00.000Z", "2026-10-19T10:30:00.000Z"])
    rest = rest.split(formatDateTime(at, "uk")).join(" ");
  // The stored phone as the checkout formats it (data, not wording).
  rest = rest.split("+380 (50) 123-45-67").join(" ");
  return rest.split("Україна").join(" ");
}

describe("OrderDetailsView", () => {
  it("shows a translated status (text in a badge) for every status", () => {
    for (const status of ORDER_STATUSES) {
      const html = renderToStaticMarkup(details(anOrder({ status })));
      expect(html).toContain(`§order.status.${status}`);
      for (const locale of [uk, en] as Record<string, string>[]) {
        expect(locale[`order.status.${status}`], status).toBeTruthy();
      }
    }
  });

  it("states the neutral payment wording with the formatted expiry only while the order awaits payment", () => {
    const html = renderToStaticMarkup(details(anOrder()));
    expect(html).toContain("§order.payment.awaiting");
    const real = createTranslator(en, "en");
    const text = renderToStaticMarkup(
      OrderDetailsView({
        order: anOrder(),
        t: real,
        locale: "en",
        shop,
        cancel: idle,
        onAskCancel: vi.fn(),
        onKeepOrder: vi.fn(),
        onConfirmCancel: vi.fn(),
      }),
    );
    expect(text).toContain(formatDateTime("2026-10-19T10:30:00.000Z", "en"));
    expect(text).toContain("contact you to arrange payment");
    for (const status of ["paid", "fulfilled", "cancelled", "expired"] as OrderStatus[]) {
      expect(renderToStaticMarkup(details(anOrder({ status })))).not.toContain(
        "§order.payment.awaiting",
      );
    }
  });

  it("says once that the contact data was removed, and shows no empty lines or address, for an erased order (privacy UI review F2)", () => {
    const erased = anOrder({
      contact: { email: null, phone: null, firstName: null, lastName: null },
    });
    const html = renderToStaticMarkup(details(erased));
    expect(html.match(/§order\.contact\.erased/g)).toHaveLength(1);
    expect(html).toContain("§order.contact.title");
    expect(html).not.toContain("§order.address.title");
    expect(html).not.toMatch(/<p[^>]*>\s*<\/p>/);
    expect(html).not.toMatch(/<p[^>]*>\s+<\/p>/);
    // The same view with its contact intact shows the three lines and no such message.
    const intact = renderToStaticMarkup(details(anOrder()));
    expect(intact).not.toContain("§order.contact.erased");
    expect(intact).toContain("§email");
    expect(intact).toContain("§order.address.title");
    // Real messages exist in both languages and read as a sentence.
    for (const [locale, messages] of [
      ["uk", uk],
      ["en", en],
    ] as const) {
      expect((messages as Record<string, string>)["order.contact.erased"], locale).toBeTruthy();
    }
  });

  it("shows the API's totals, never a sum of the lines, and hides zero shipping, discount and tax", () => {
    const html = renderToStaticMarkup(details(anOrder()));
    expect(html).toContain(formatMoney({ amount: 5555, currency: "UAH" }, 2, "uk"));
    expect(html).toContain(formatMoney({ amount: 2000, currency: "UAH" }, 2, "uk"));
    expect(html).not.toContain("§order.totals.shipping");
    const shipped = renderToStaticMarkup(
      details(anOrder({ shippingTotal: { amount: 300, currency: "UAH" } })),
    );
    expect(shipped).toContain("§order.totals.shipping");
  });

  it("offers cancel only while awaiting payment, asks for confirmation, and shows busy, failure and done states", () => {
    const onAskCancel = vi.fn();
    const onConfirmCancel = vi.fn();
    const onKeepOrder = vi.fn();
    const element = details(anOrder(), idle, { onAskCancel });
    const [ask] = findElements(element, (node) => node.type === Button);
    expect(textOf(ask?.props.children as never)).toBe("§order.cancel");
    (ask?.props.onClick as () => void)();
    expect(onAskCancel).toHaveBeenCalledTimes(1);
    expect(renderToStaticMarkup(details(anOrder({ status: "paid" })))).not.toContain(
      "§order.cancel",
    );

    const confirming = details(
      anOrder(),
      { ...idle, confirming: true },
      { onConfirmCancel, onKeepOrder },
    );
    const buttons = findElements(confirming, (node) => node.type === Button);
    expect(buttons.map((button) => textOf(button.props.children as never))).toEqual([
      "§order.cancel.yes",
      "§order.cancel.no",
    ]);
    (buttons[0]?.props.onClick as () => void)();
    (buttons[1]?.props.onClick as () => void)();
    expect(onConfirmCancel).toHaveBeenCalledTimes(1);
    expect(onKeepOrder).toHaveBeenCalledTimes(1);

    const pending = renderToStaticMarkup(
      details(anOrder(), { ...idle, confirming: true, pending: true }),
    );
    expect(pending).toContain("§order.cancel.pending");
    expect(pending).toContain('aria-busy="true"');
    const failed = renderToStaticMarkup(
      details(anOrder({ status: "expired" }), {
        ...idle,
        failure: clientFailure("errors.rule.invalid_transition"),
      }),
    );
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("§errors.rule.invalid_transition");
    const done = renderToStaticMarkup(
      details(anOrder({ status: "cancelled" }), { ...idle, done: true }),
    );
    expect(done).toMatch(/role="status" aria-live="polite"[^>]*>§order\.cancel\.done/);
  });

  it("lists the address with the country named by Intl, and the history", () => {
    expect(
      addressLines(
        { countryCode: "UA", city: "Kyiv", line1: "Street 1", postalCode: "01001" },
        "en",
      ),
    ).toEqual(["Street 1", "01001 Kyiv", "Ukraine"]);
    const html = renderToStaticMarkup(details(anOrder()));
    expect(html).toContain("<address");
    expect(html).toContain("§order.history.entry");
  });

  it("renders API text as text, has no hardcoded text and one h1", () => {
    const hostile = anOrder({
      items: anOrder().items.map((item) => ({
        ...item,
        productTitle: "<img src=x onerror=alert(1)>",
      })),
    });
    expect(renderToStaticMarkup(details(hostile))).not.toContain("<img");
    for (const status of ORDER_STATUSES) {
      const html = renderToStaticMarkup(
        details(anOrder({ status }), { ...idle, confirming: true }),
      );
      expect(leftoverText(withoutData(html))).toBe("");
      for (const attribute of textAttributes(html)) expect(leftoverText(attribute)).toBe("");
      expect(html.match(/<h1/g)).toHaveLength(1);
    }
  });
});

describe("OrderDetailsView: a cash-on-delivery order (ADR 0063 step 6)", () => {
  const cod = (overrides: Partial<Order> = {}) =>
    anOrder({
      paymentMethod: "cod",
      // A dispatch deadline for COD: never shown as a payment deadline.
      expiresAt: "2026-10-22T10:00:00.000Z",
      payment: { canPay: false, providers: ["liqpay"], latest: null },
      ...overrides,
    });
  const realDetails = (order: Order, locale: "uk" | "en", cancel: CancelState = idle) =>
    renderToStaticMarkup(
      OrderDetailsView({
        order,
        t: createTranslator(locale === "uk" ? uk : en, locale),
        locale,
        shop,
        cancel,
        onAskCancel: vi.fn(),
        onKeepOrder: vi.fn(),
        onConfirmCancel: vi.fn(),
      }),
    );

  it("asks for the total on delivery with the fee note, and shows no Pay button and no deadline", () => {
    const tree = details(cod());
    const html = renderToStaticMarkup(tree);
    expect(html).toContain("§order.status.cod.awaiting_payment");
    expect(html).toContain("§order.cod.awaiting");
    expect(html).toContain("§payment.cod.feeNote");
    expect(html).toContain("§payment.method.cod");
    expect(html).not.toContain("§order.payment.awaiting");
    expect(html).not.toContain("§payment.pay");
    expect(html).not.toContain(formatDateTime("2026-10-22T10:00:00.000Z", "uk"));
    // The only button is the owner's cancel.
    expect(findElements(tree, (el) => el.type === Button).map((el) => el.props.id)).toEqual([
      "order-cancel-ask",
    ]);
  });

  it.each([
    [
      "uk",
      "Ми готуємо ваше замовлення до відправлення",
      "Готується до відправлення, оплата при отриманні",
    ],
    [
      "en",
      "We are preparing your order for dispatch",
      "Being prepared for dispatch, pay on delivery",
    ],
  ] as const)(
    "words the open COD order in %s with the formatted total",
    (locale, notice, status) => {
      const html = realDetails(cod(), locale);
      expect(html).toContain(notice);
      expect(html).toContain(status);
      expect(html).toContain(formatMoney({ amount: 5555, currency: "UAH" }, 2, locale));
      expect(html).not.toContain(formatDateTime("2026-10-22T10:00:00.000Z", locale));
      expect(html).not.toMatch(/\{total\}|>cod</);
    },
  );

  it("follows the order: on its way (still due), paid on delivery, nothing to pay once closed", () => {
    const shipped = renderToStaticMarkup(details(cod({ status: "fulfilled_unpaid" })));
    expect(shipped).toContain("§order.status.cod.fulfilled_unpaid");
    expect(shipped).toContain("§order.cod.shipped");
    expect(shipped).toContain("§payment.cod.feeNote");
    expect(shipped).not.toContain("§order.cancel<");
    const paid = renderToStaticMarkup(details(cod({ status: "fulfilled" })));
    expect(paid).toContain("§order.status.cod.fulfilled");
    expect(paid).toContain("§order.cod.paid");
    expect(paid).not.toContain("§payment.cod.feeNote");
    for (const status of ["cancelled", "expired"] as OrderStatus[]) {
      const closed = renderToStaticMarkup(details(cod({ status })));
      expect(closed).toContain("§order.cod.closed");
      expect(closed).not.toContain("§payment.cod.feeNote");
    }
    expect(renderToStaticMarkup(details(cod({ status: "expired" })))).toContain(
      "§order.status.cod.expired",
    );
  });

  it("labels the history of a COD order with the COD wording", () => {
    const html = realDetails(
      cod({
        status: "fulfilled_unpaid",
        history: [
          { status: "awaiting_payment", at: "2026-10-19T10:00:00.000Z" },
          { status: "fulfilled_unpaid", at: "2026-10-20T10:00:00.000Z" },
        ],
      }),
      "en",
    );
    expect(html).toContain("Being prepared for dispatch, pay on delivery: ");
    // The badge and the history entry.
    expect(html.match(/On its way, pay on delivery/g)).toHaveLength(2);
    expect(html).not.toContain("Awaiting payment");
  });

  it.each([
    ["uk", "Зверніться до магазину"],
    ["en", "Contact the shop to cancel it"],
  ] as const)("explains a cancel refused for a waybill in progress (%s)", (locale, text) => {
    const refused = {
      ...idle,
      failure: {
        ...clientFailure("errors.rule.cod_waybill_pending"),
        status: 409,
        code: "rule_violation",
      },
    };
    expect(realDetails(cod(), locale, refused)).toContain(text);
  });
});

describe("the order heading (review D-10)", () => {
  it("keeps the number in one unbreakable piece, in any word order", () => {
    expect(headingParts("Замовлення GCAD-8X10", "GCAD-8X10")).toEqual([
      "Замовлення ",
      "GCAD-8X10",
      "",
    ]);
    expect(headingParts("GCAD-8X10 order", "GCAD-8X10")).toEqual(["", "GCAD-8X10", " order"]);
    expect(headingParts("Order", "GCAD-8X10")).toEqual(["Order", "", ""]);
    // The test translator leaves the number out: nothing to keep together, no empty span.
    expect(renderToStaticMarkup(details(anOrder()))).not.toContain("whitespace-nowrap");
  });
});

describe("order page states", () => {
  it("shows ONE not-found state, with no hint of why", () => {
    const html = renderToStaticMarkup(
      <OrderStatusView state={{ status: "notFound" }} t={t} locale="uk" onRetry={vi.fn()} />,
    );
    expect(html).toContain("§order.notFound.title");
    expect(html).toContain("§order.notFound.description");
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(leftoverText(html)).toBe("");
  });

  it("offers the order list first and home second on the not-found state", () => {
    const html = renderToStaticMarkup(
      <OrderStatusView state={{ status: "notFound" }} t={t} locale="uk" onRetry={vi.fn()} />,
    );
    const links = [...html.matchAll(/<a ([^>]*)>([^<]*)<\/a>/g)];
    expect(links.map((link) => [link[1]?.match(/href="([^"]*)"/)?.[1], link[2]])).toEqual([
      ["/uk/account/orders", "§account.orders.title"],
      ["/uk", "§nav.home"],
    ]);
  });

  it("offers a retry after an error", () => {
    const onRetry = vi.fn();
    const element = OrderStatusView({
      state: { status: "error", failure: clientFailure("errors.network") },
      t,
      locale: "uk",
      onRetry,
    });
    const [retry] = findElements(element, (node) => node.type === Button);
    (retry?.props.onClick as () => void)();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("waits for the account gate after sign-out and gives guest visitors a way home", () => {
    const account = renderToStaticMarkup(<SignedOutOrder audience="account" t={t} locale="uk" />);
    expect(account).toContain('aria-busy="true"');
    const guest = renderToStaticMarkup(<SignedOutOrder audience="guest" t={t} locale="uk" />);
    expect(guest).toContain("§order.notFound.title");
    expect(guest).toContain('href="/uk"');
  });

  it("loads the guest order in the shape of the page, hidden until the reveal delay", () => {
    const placeholders = (html: string) =>
      [...html.matchAll(/<div aria-hidden="true" class="([^"]*)"/g)].map((match) =>
        (match[1] as string).split(/\s+/).filter((name) => /^[hw]-|^invisible$/.test(name)),
      );
    const early = renderToStaticMarkup(<OrderLoadingView t={t} isRevealed={false} hasSaveLink />);
    expect(early).toMatch(/^<div class="flex flex-col gap-6" aria-busy="true">/);
    expect(early.match(/<h1[ >]/g)).toHaveLength(1);
    expect(early).toContain("§order.title");
    // The loading text is announced at once, out of the flow (no row of its own).
    expect(early).toMatch(/<span class="sr-only" role="status">§order\.loading<\/span>/);
    // Step line, heading, two facts (in an invisible list), the save-link callout and the payment block.
    expect(early).toContain('<div class="flex max-w-md flex-col gap-2 invisible">');
    expect(placeholders(early)).toEqual([
      ["h-6", "w-2/3", "invisible"],
      ["h-6", "w-1/2"],
      ["h-6", "w-2/3"],
      ["h-40", "w-full", "invisible"],
      ["h-48", "w-full", "invisible"],
    ]);
    expect(leftoverText(early)).toBe("");
    const revealed = renderToStaticMarkup(<OrderLoadingView t={t} isRevealed hasSaveLink />);
    expect(revealed).not.toContain("invisible");
    expect(placeholders(revealed)).toHaveLength(5);
    // The account order page has no save-link callout, so no callout placeholder.
    const account = renderToStaticMarkup(
      <OrderLoadingView t={t} isRevealed={false} hasSaveLink={false} />,
    );
    expect(placeholders(account)).toEqual([
      ["h-6", "w-2/3", "invisible"],
      ["h-6", "w-1/2"],
      ["h-6", "w-2/3"],
      ["h-48", "w-full", "invisible"],
    ]);
  });
});

describe("save this link", () => {
  const link = "https://shop.example/uk/order/7K3M-9QX2#t=AbCdEfGhIjKlMnOpQrSt";

  it("shows the link in a labelled read-only field with a copy button and a polite status", () => {
    const html = renderToStaticMarkup(
      <SaveLinkView link={link} t={t} copy="idle" onCopy={vi.fn()} />,
    );
    expect(html).toMatch(/<input[^>]*id="order-link"[^>]*readOnly/);
    expect(html).toContain('for="order-link"');
    expect(html).toContain("§order.saveLink.copy");
    expect(html).toContain('role="status"');
    // The link is a value, never a title or a label.
    for (const attribute of textAttributes(html)) expect(attribute).not.toContain("#t=");
    expect(
      renderToStaticMarkup(<SaveLinkView link={link} t={t} copy="copied" onCopy={vi.fn()} />),
    ).toContain("§order.saveLink.copied");
    expect(
      renderToStaticMarkup(<SaveLinkView link={link} t={t} copy="failed" onCopy={vi.fn()} />),
    ).toContain("§order.saveLink.copyFailed");
  });

  it("copies with the Clipboard API and falls back visibly when it is missing or refused", async () => {
    const writeText = vi.fn(async () => {});
    expect(await copyLink(link, { writeText })).toBe("copied");
    expect(writeText).toHaveBeenCalledWith(link);
    expect(await copyLink(link, undefined)).toBe("failed");
    expect(
      await copyLink(link, { writeText: async () => Promise.reject(new Error("denied")) }),
    ).toBe("failed");
  });
});

describe("the guest order page on the server", () => {
  it("renders the loading shell only: the token is unknown to the server and never in its HTML", () => {
    const messages = Object.fromEntries(Object.keys(uk).map((key) => [key, `§${key}`]));
    const html = renderToStaticMarkup(
      <SiteShell
        locale="uk"
        messages={messages}
        t={t}
        categories={[]}
        searchEnabled={false}
        year={2026}
      >
        <GuestOrderPage number="7K3M-9QX2" shop={shop} />
      </SiteShell>,
    );
    expect(html).toContain("§order.title");
    expect(html).toContain('aria-busy="true"');
    // The shaped placeholders start hidden: a load faster than the reveal delay shows nothing.
    expect(html).toMatch(/<div aria-hidden="true" class="[^"]* h-40 w-full invisible"/);
    expect(html).toMatch(/role="status">§order\.loading</);
    expect(html).not.toContain("#t=");
    expect(html).not.toContain("order-link");
    // The locale switcher has no fragment on the server either.
    expect(html).toContain('href="/en"');
  });
});

describe("AccountOrdersView", () => {
  const summary = {
    number: "AAAA-0001",
    status: "paid" as const,
    placedAt: "2026-10-19T10:00:00.000Z",
    expiresAt: "2026-10-19T10:30:00.000Z",
    total: { amount: 1999, currency: "UAH" },
    itemCount: 3,
    discountTotal: { amount: 0, currency: "UAH" },
    discounts: [],
    merchandiseDiscountTotal: { amount: 0, currency: "UAH" },
    shippingDiscountTotal: { amount: 0, currency: "UAH" },
  };

  it("lists orders with a link, status, date, item count and the API's total, and pages through links", () => {
    const html = renderToStaticMarkup(
      <AccountOrdersView
        state={{
          status: "ready",
          list: { items: [summary], total: 60, limit: 24, offset: 24 },
          pageCount: 3,
        }}
        page={2}
        t={t}
        locale="uk"
        shop={shop}
        onRetry={vi.fn()}
      />,
    );
    expect(html).toContain('href="/uk/account/orders/AAAA-0001"');
    expect(html).toContain('text-success">§order.status.paid</span>');
    expect(html).toContain("§account.orders.items:3");
    expect(html).toContain("§account.orders.total");
    expect(html).toContain('href="/uk/account/orders?page=3"');
    expect(html).toContain('href="/uk/account/orders"');
    expect(html).toContain('aria-current="page"');
    expect(html.match(/<h1/g)).toHaveLength(1);
    // The whole card is the target (UI audit 2026-12-09, Q18): the order link is stretched over the positioned card.
    const link = /<a [^>]*href="\/uk\/account\/orders\/AAAA-0001"[^>]*>/.exec(html)?.[0] ?? "";
    expect(link).toMatch(/after:absolute after:inset-0/);
    expect(html.slice(0, html.indexOf(link))).toMatch(
      /<div class="[^"]*\brelative\b[^"]*has-focus-visible:outline-ring[^"]*"[^>]*>\s*<div[^>]*>\s*<h2[^>]*>\s*$/,
    );
  });

  it("labels a cash-on-delivery order in the list with the COD wording", () => {
    const html = renderToStaticMarkup(
      <AccountOrdersView
        state={{
          status: "ready",
          list: {
            items: [
              { ...summary, status: "awaiting_payment", paymentMethod: "cod" },
              { ...summary, number: "AAAA-0002", status: "awaiting_payment", paymentMethod: null },
              { ...summary, number: "AAAA-0003", status: "fulfilled_unpaid", paymentMethod: "cod" },
            ],
            total: 3,
            limit: 24,
            offset: 0,
          },
          pageCount: 1,
        }}
        page={1}
        t={t}
        locale="uk"
        shop={shop}
        onRetry={vi.fn()}
      />,
    );
    expect(html).toContain('text-warning">§order.status.cod.awaiting_payment</span>');
    expect(html).toContain('text-warning">§order.status.awaiting_payment</span>');
    const unpaidOrder = anOrder({ status: "fulfilled_unpaid", paymentMethod: "cod" });
    const detailHtml = renderToStaticMarkup(details(unpaidOrder));
    const shippedBadge = 'text-warning">§order.status.cod.fulfilled_unpaid</span>';
    expect(html).toContain(shippedBadge);
    expect(detailHtml).toContain(shippedBadge);
  });

  it("has empty, out-of-range, loading and error states", () => {
    const render = (state: Parameters<typeof AccountOrdersView>[0]["state"]) =>
      renderToStaticMarkup(
        <AccountOrdersView
          state={state}
          page={1}
          t={t}
          locale="uk"
          shop={shop}
          onRetry={vi.fn()}
        />,
      );
    expect(
      render({
        status: "ready",
        list: { items: [], total: 0, limit: 24, offset: 0 },
        pageCount: 0,
      }),
    ).toContain("§account.orders.empty.title");
    expect(render({ status: "outOfRange" })).toContain("§account.orders.firstPage");
    expect(render({ status: "loading" })).toContain('aria-busy="true"');
    const error = render({ status: "error", failure: clientFailure("errors.network") });
    expect(error).toContain("§account.orders.error");
    expect(leftoverText(error)).toBe("");
  });
});

// ------------------------------------------------------------------ shipping (plan step 10)

describe("OrderDetailsView: delivery and tracking", () => {
  const money = (amount: number) => ({ amount, currency: "UAH" });
  const courier = {
    methodCode: "courier",
    kind: "address" as const,
    providerCode: null,
    amount: money(5000),
    payer: "shop_charge" as const,
    estimatedCarrierAmount: null,
    destination: null,
    title: "§courier-title",
    discountAmount: money(0),
    shippingPayableTotal: money(5000),
  };
  const point = {
    providerRef: "p1",
    number: "12",
    kind: "locker" as const,
    cityRef: "c1",
    cityName: "§city-name",
    description: "§point-description",
  };

  it("shows nothing about delivery for an order placed without a method (as before shipping existed)", () => {
    const html = renderToStaticMarkup(details(anOrder()));
    expect(html).not.toContain("§order.shipping.title");
    expect(html).not.toContain("§order.shipments.title");
  });

  it("shows the method title, the price the shop charged and the delivery row of the totals", () => {
    const html = renderToStaticMarkup(
      details(anOrder({ shipping: courier, shippingTotal: money(5000) })),
    );
    expect(html).toContain("§courier-title");
    expect(html).toContain("§order.shipping.price");
    expect(html).toContain(formatMoney(money(5000), 2, "uk"));
    expect(html).toContain("§order.totals.shipping");
    expect(html).toContain("<address");
  });

  it("says Free for a free method and keeps its row in the totals, and says who pays on delivery", () => {
    const free = renderToStaticMarkup(
      details(anOrder({ shipping: { ...courier, amount: money(0) } })),
    );
    expect(free).toContain("§order.shipping.free");
    expect(free).toContain("§order.totals.shipping");
    const onDelivery = renderToStaticMarkup(
      details(
        anOrder({
          shipping: {
            ...courier,
            amount: money(0),
            payer: "recipient_on_delivery",
            estimatedCarrierAmount: money(8800),
          },
        }),
      ),
    );
    expect(onDelivery).toContain("§order.shipping.onDeliveryEstimate");
    expect(onDelivery).not.toContain("§order.shipping.free");
  });

  it("shows the pickup point with its kind, number, city and the carrier's text as sent, once (no duplicate address)", () => {
    const html = renderToStaticMarkup(
      details(
        anOrder({
          shipping: { ...courier, kind: "pickup_point", providerCode: "fake", destination: point },
          shippingAddress: { countryCode: "UA", city: "§city-name", line1: "§point-description" },
        }),
      ),
    );
    expect(html).toContain("§order.shipping.point");
    expect(html).toContain("§order.shipping.pointValue");
    expect(html).not.toContain("<address");
    expect(html).not.toContain("§order.address.title");
    const real = renderToStaticMarkup(
      OrderDetailsView({
        order: anOrder({
          shipping: { ...courier, kind: "pickup_point", providerCode: "fake", destination: point },
        }),
        t: createTranslator(en, "en"),
        locale: "en",
        shop,
        cancel: idle,
        onAskCancel: vi.fn(),
        onKeepOrder: vi.fn(),
        onConfirmCancel: vi.fn(),
      }),
    );
    expect(real).toContain("Parcel locker 12, §city-name: §point-description");
  });

  it("lists the tracking number and a translated status for every status of a shipment", () => {
    const statuses = [
      "pending",
      "unknown",
      "created",
      "in_transit",
      "arrived",
      "delivered",
      "returning",
      "returned",
      "cancelled",
      "failed",
    ] as const;
    for (const status of statuses) {
      const html = renderToStaticMarkup(
        details(
          anOrder({
            shipping: courier,
            shipments: [
              {
                providerCode: "fake",
                trackingNumber: "FAKE000001",
                status,
                createdAt: "2026-10-19T11:00:00.000Z",
                updatedAt: "2026-10-19T12:00:00.000Z",
                deliveredAt: null,
                cancelledAt: null,
              },
            ],
          }),
        ),
      );
      expect(html, status).toContain("FAKE000001");
      expect(html, status).toContain(`§order.shipment.status.${status}`);
      for (const messages of [uk, en] as Record<string, string>[]) {
        expect(messages[`order.shipment.status.${status}`], status).toBeTruthy();
      }
    }
  });

  it("shows no tracking section until the shop created a waybill, and survives a status it does not know", () => {
    expect(renderToStaticMarkup(details(anOrder({ shipping: courier })))).not.toContain(
      "§order.shipments.title",
    );
    const html = renderToStaticMarkup(
      details(
        anOrder({
          shipping: courier,
          shipments: [
            {
              providerCode: "fake",
              trackingNumber: "FAKE000002",
              status: "teleported" as never,
              createdAt: "2026-10-19T11:00:00.000Z",
              updatedAt: "2026-10-19T12:00:00.000Z",
              deliveredAt: null,
              cancelledAt: null,
            },
          ],
        }),
      ),
    );
    expect(html).toContain("§order.shipment.status.fallback");
  });

  it("renders carrier text as text, never as markup", () => {
    const html = renderToStaticMarkup(
      OrderDetailsView({
        order: anOrder({
          shipping: {
            ...courier,
            title: "<b>x</b>",
            kind: "pickup_point",
            providerCode: "fake",
            destination: { ...point, description: "<script>alert(1)</script>" },
          },
        }),
        t: createTranslator(en, "en"),
        locale: "en",
        shop,
        cancel: idle,
        onAskCancel: vi.fn(),
        onKeepOrder: vi.fn(),
        onConfirmCancel: vi.fn(),
      }),
    );
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<b>x</b>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("has no hardcoded words around the delivery data", () => {
    const html = renderToStaticMarkup(
      details(
        anOrder({
          shipping: {
            ...courier,
            kind: "pickup_point",
            providerCode: "fake",
            destination: point,
          },
          shipments: [
            {
              providerCode: "fake",
              trackingNumber: "000003",
              status: "in_transit",
              createdAt: "2026-10-19T11:00:00.000Z",
              updatedAt: "2026-10-19T12:00:00.000Z",
              deliveredAt: null,
              cancelledAt: null,
            },
          ],
        }),
      ),
    );
    const rest = withoutData(html)
      .split(formatMoney(money(5000), 2, "uk"))
      .join(" ");
    expect(leftoverText(rest)).toBe("");
    for (const attribute of textAttributes(html)) expect(leftoverText(attribute)).toBe("");
  });
});

describe("OrderDetailsView, the order facts (storefront UX plan 2026-12-09, lane C1)", () => {
  it("lists the payment method among the order facts, after the heading, not above the steps", () => {
    const markup = renderToStaticMarkup(details(anOrder({ paymentMethod: "fake" })));
    const facts = /<dl[^>]*>(.*?)<\/dl>/s.exec(markup)?.[1] ?? "";
    expect(facts).toContain("§payment.method.label");
    expect(facts).toContain("§payment.method.fake");
    expect(markup.indexOf("<h1")).toBeLessThan(markup.indexOf("§payment.method.label"));
    expect(markup.indexOf("§checkout.steps")).toBeLessThan(markup.indexOf("<h1"));
  });

  it("confirms the cancel with the danger button, keeps the order with the secondary one", () => {
    const confirming = details(anOrder(), { ...idle, confirming: true });
    const [yes, no] = findElements(confirming, (node) => node.type === Button);
    expect(yes?.props.variant).toBe("danger");
    expect(no?.props.variant).toBe("secondary");
  });

  it("shows the stored contact phone in the checkout's format", () => {
    const markup = renderToStaticMarkup(details(anOrder()));
    expect(markup).toContain("+380 (50) 123-45-67");
    expect(markup).not.toContain("+380501234567");
  });
});
