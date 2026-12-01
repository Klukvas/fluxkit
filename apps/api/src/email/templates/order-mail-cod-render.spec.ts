import { describe, expect, it } from "vitest";
import { OrderCancelledEmailTemplate } from "./order-cancelled.template.js";
import { OrderCodDispatchedEmailTemplate } from "./order-cod-dispatched.template.js";
import { OrderCodSettledEmailTemplate } from "./order-cod-settled.template.js";
import { OrderExpiredEmailTemplate } from "./order-expired.template.js";
import { OrderPlacedEmailTemplate } from "./order-placed.template.js";
import { ShipmentCreatedEmailTemplate } from "./shipment-created.template.js";
import { renderEmail, type RegisteredEmailTemplate } from "./email-renderer.js";
import { EMAIL_THEME } from "./email-theme.js";
import { ORDER_PLACED_SAMPLE } from "./order-mail-variables.js";

/** Cash-on-delivery wording of the order mails (ADR 0063 step 5; plan "Storefront, admin and email"). */

type Provider = { template: unknown; catalogs: RegisteredEmailTemplate["catalogs"] };
const entryOf = (provider: Provider): RegisteredEmailTemplate => ({
  template: provider.template as RegisteredEmailTemplate["template"],
  catalogs: provider.catalogs,
  source: "spec",
});

const placed = entryOf(new OrderPlacedEmailTemplate());
const cancelled = entryOf(new OrderCancelledEmailTemplate());
const expired = entryOf(new OrderExpiredEmailTemplate());
const shipped = entryOf(new ShipmentCreatedEmailTemplate());
const dispatched = entryOf(new OrderCodDispatchedEmailTemplate());
const settled = entryOf(new OrderCodSettledEmailTemplate());

const LINK = "https://shop.example.com/uk/order/7K3M-9QX2#t=TOKEN";

function render(
  entry: RegisteredEmailTemplate,
  variables: Record<string, unknown>,
  locale: string,
  action: string | null = LINK,
) {
  const mail = renderEmail(entry, variables, {
    locale,
    defaultLocale: "uk",
    theme: EMAIL_THEME,
    links: { storefront: `https://shop.example.com/${locale}`, action },
    shopName: "Shop",
  });
  return { ...mail, all: `${mail.subject}\n${mail.html}\n${mail.text}` };
}

/** No `{name}` placeholder ever reaches a shopper (a missing value throws in `formatMessage`; this proves the texts). */
function expectNoPlaceholder(text: string): void {
  expect(text).not.toMatch(/\{[a-zA-Z]+\}/);
}

const COD_PLACED = { ...ORDER_PLACED_SAMPLE, paymentMethod: "cod" };
const DISPATCHED = {
  orderNumber: "7K3M-9QX2",
  currency: "UAH",
  total: 248_000,
  carrierTitle: "Sample carrier",
  trackingNumber: "20450000000000",
};

describe("order.placed for cash on delivery", () => {
  it("explains pay on delivery with the total and the carrier's fee note, never an online deadline (even with a stored payBefore)", () => {
    const cases = [
      {
        locale: "uk",
        label: "Оплата при отриманні",
        notice: "ви сплачуєте 2480.00 UAH кур’єру або у відділенні перевізника",
        dispatch: "Ми готуємо замовлення до відправлення",
        fee: "Комісія за переказ сплачується окремо за тарифами перевізника.",
        deadline: "Оплатіть до",
      },
      {
        locale: "en",
        label: "Pay on delivery",
        notice: "you pay 2480.00 UAH to the courier or at the carrier&#39;s branch",
        dispatch: "We are preparing the order for dispatch",
        fee: "The money-transfer fee is paid separately at the carrier&#39;s rates.",
        deadline: "Pay before",
      },
    ];
    for (const entry of cases) {
      for (const payBefore of [ORDER_PLACED_SAMPLE.payBefore, null]) {
        const mail = render(placed, { ...COD_PLACED, payBefore }, entry.locale);
        expect(mail.html).toContain(entry.label);
        expect(mail.html).toContain(entry.notice);
        expect(mail.html).toContain(entry.dispatch);
        expect(mail.html).toContain(entry.fee);
        expect(mail.text).toContain(entry.fee.replaceAll("&#39;", "'"));
        expect(mail.all).not.toContain(entry.deadline);
        expect(mail.all).not.toContain("UTC");
        expect(mail.text).toContain(LINK);
        expectNoPlaceholder(mail.all);
      }
    }
  });

  it("an online order keeps its deadline (the COD branch is chosen by the method only)", () => {
    const mail = render(placed, { ...ORDER_PLACED_SAMPLE, paymentMethod: "liqpay" }, "en");
    expect(mail.text).toContain("Pay before 2030-01-01 12:00 UTC");
    expect(mail.text).not.toContain("money-transfer fee");
  });
});

describe("shipment.created for cash on delivery", () => {
  it("says the label is prepared, not that the order is on its way", () => {
    for (const [locale, subject, heading, onItsWay] of [
      [
        "uk",
        "Етикетку для замовлення 7K3M-9QX2 підготовлено",
        "Етикетку для відправлення підготовлено",
        "в дорозі",
      ],
      [
        "en",
        "Shipping label for order 7K3M-9QX2 prepared",
        "Shipping label prepared",
        "on its way",
      ],
    ] as const) {
      for (const carrierTitle of ["Sample carrier", null]) {
        const mail = render(
          shipped,
          {
            orderNumber: "7K3M-9QX2",
            trackingNumber: "20450000000000",
            carrierTitle,
            paymentMethod: "cod",
          },
          locale,
        );
        expect(mail.subject).toBe(subject);
        expect(mail.html).toContain(heading);
        expect(mail.text).toContain("20450000000000");
        expect(mail.all).not.toContain(onItsWay);
        expect(mail.all).not.toMatch(/handed|передав/);
        expectNoPlaceholder(mail.all);
      }
    }
  });

  it("an online method, a null method and no method render the same bytes as before", () => {
    const legacy = {
      orderNumber: "7K3M-9QX2",
      carrierTitle: "Sample carrier",
      trackingNumber: "20450000000000",
    };
    for (const locale of ["uk", "en"]) {
      const before = render(shipped, legacy, locale);
      for (const paymentMethod of ["monobank", null]) {
        expect(render(shipped, { ...legacy, paymentMethod }, locale)).toEqual(before);
      }
    }
  });
});

describe("order.cod_dispatched", () => {
  it("says the order is on its way and what to pay on delivery, with the fee note, the tracking number and the link", () => {
    for (const [locale, subject, payment, fee] of [
      [
        "uk",
        "Замовлення 7K3M-9QX2 відправлено, оплата при отриманні",
        "Під час отримання сплатіть 2480.00 UAH кур’єру або у відділенні перевізника.",
        "Комісія за переказ сплачується окремо за тарифами перевізника.",
      ],
      [
        "en",
        "Order 7K3M-9QX2 dispatched: pay on delivery",
        "When you receive it, pay 2480.00 UAH to the courier or at the carrier's branch.",
        "The money-transfer fee is paid separately at the carrier's rates.",
      ],
    ] as const) {
      const mail = render(dispatched, DISPATCHED, locale);
      expect(mail.subject).toBe(subject);
      expect(mail.text).toContain(payment);
      expect(mail.text).toContain(fee);
      expect(mail.text).toContain("Sample carrier");
      expect(mail.text).toContain("20450000000000");
      expect(mail.text).toContain(LINK);
      expectNoPlaceholder(mail.all);
    }
  });

  it("without a carrier title or a tracking number, and without a link", () => {
    const mail = render(
      dispatched,
      { ...DISPATCHED, carrierTitle: null, trackingNumber: null },
      "en",
      null,
    );
    expect(mail.text).toContain("Shop handed order 7K3M-9QX2 to the carrier.");
    expect(mail.text).not.toContain("Tracking number");
    expect(mail.text).not.toContain("https://shop.example.com/uk/order");
    expectNoPlaceholder(mail.all);
  });

  it("a waybill already delivered when the mail is sent: neutral wording, never 'on its way' or 'when you receive it' (step 5 review)", () => {
    for (const [locale, heading, payment, forbidden] of [
      [
        "uk",
        "Замовлення передано перевізнику",
        "Це замовлення сплачується при отриманні: 2480.00 UAH кур’єру або у відділенні перевізника.",
        /в дорозі|Під час отримання сплатіть/,
      ],
      [
        "en",
        "Your order was handed to the carrier",
        "This order is paid on delivery: 2480.00 UAH to the courier or at the carrier's branch.",
        /on its way|When you receive it/,
      ],
    ] as const) {
      const mail = render(dispatched, { ...DISPATCHED, shipmentStatus: "delivered" }, locale);
      expect(mail.text).toContain(heading);
      expect(mail.text).toContain(payment);
      expect(mail.text).toContain("Sample carrier");
      expect(mail.text).toContain("20450000000000");
      expect(mail.all).not.toMatch(forbidden);
      expectNoPlaceholder(mail.all);
    }
  });

  it("any other shipment status, or none (queued before it), keeps the 'on its way' wording byte for byte", () => {
    const before = render(dispatched, DISPATCHED, "en");
    expect(before.text).toContain("Your order is on its way");
    for (const shipmentStatus of ["created", "in_transit", "arrived"]) {
      expect(render(dispatched, { ...DISPATCHED, shipmentStatus }, "en")).toEqual(before);
    }
  });

  it("refuses variables outside its schema", () => {
    expect(() => render(dispatched, { ...DISPATCHED, shipmentStatus: "lost" }, "uk")).toThrow();
    expect(() => render(dispatched, { ...DISPATCHED, phone: "+380" }, "uk")).toThrow();
    expect(() => render(dispatched, { ...DISPATCHED, total: -1 }, "uk")).toThrow();
  });
});

describe("order.cod_settled", () => {
  it("confirms the collected payment and that nothing more is due, never 'preparing your order'", () => {
    for (const [locale, body, preparing] of [
      [
        "uk",
        "Shop отримав вашу оплату 2480.00 UAH за замовлення 7K3M-9QX2, сплачену при отриманні.",
        "готуємо",
      ],
      [
        "en",
        "Shop received your payment of 2480.00 UAH for order 7K3M-9QX2, paid on delivery.",
        "preparing",
      ],
    ] as const) {
      const mail = render(
        settled,
        { orderNumber: "7K3M-9QX2", currency: "UAH", total: 248_000 },
        locale,
      );
      expect(mail.text).toContain(body);
      expect(mail.all).not.toContain(preparing);
      expect(mail.text).toContain(LINK);
      expectNoPlaceholder(mail.all);
    }
  });
});

describe("order.cancelled and order.expired for cash on delivery", () => {
  it("before dispatch: reserved items released and nothing to pay", () => {
    for (const [locale, released, nothingDue] of [
      [
        "uk",
        "скасовано до відправлення, зарезервовані товари звільнено",
        "Сплачувати нічого не потрібно.",
      ],
      [
        "en",
        "cancelled before dispatch and its reserved items were released",
        "You do not need to pay anything.",
      ],
    ] as const) {
      for (const codDispatched of [false, undefined]) {
        const mail = render(
          cancelled,
          {
            orderNumber: "7K3M-9QX2",
            paymentMethod: "cod",
            ...(codDispatched === undefined ? {} : { codDispatched }),
          },
          locale,
        );
        expect(mail.text).toContain(released);
        expect(mail.text).toContain(nothingDue);
        expectNoPlaceholder(mail.all);
      }
    }
  });

  it("after dispatch (refused, returned or lost): nothing to pay, and neither released stock nor a refund is promised", () => {
    for (const [locale, closed, forbidden] of [
      [
        "uk",
        "посилку було відправлено, але Shop не отримав оплату при отриманні за неї. Сплачувати за це замовлення нічого не потрібно.",
        /звільнено|поверн|не стягнуто/,
      ],
      [
        "en",
        "the parcel was dispatched, but Shop received no payment on delivery for it. You do not need to pay anything for this order.",
        /released|refund|restock|collected|no money was taken/,
      ],
    ] as const) {
      const mail = render(
        cancelled,
        { orderNumber: "7K3M-9QX2", paymentMethod: "cod", codDispatched: true },
        locale,
      );
      expect(mail.text).toContain(closed);
      expect(mail.all).not.toMatch(forbidden);
      expectNoPlaceholder(mail.all);
    }
  });

  it("after the waybill came back before dispatch: 'the parcel came back', never 'cancelled before dispatch', 'did not dispatch' or 'before it was dispatched to you' (PR3a review)", () => {
    for (const [entry, locale, came, forbidden] of [
      [
        cancelled,
        "uk",
        "Посилка повернулася до Shop, тому замовлення 7K3M-9QX2 скасовано. Сплачувати нічого не потрібно.",
        "скасовано до відправлення",
      ],
      [
        cancelled,
        "en",
        "The parcel came back to Shop, so order 7K3M-9QX2 was cancelled. You do not need to pay anything.",
        "cancelled before dispatch",
      ],
      [
        expired,
        "uk",
        "Посилка повернулася до Shop, тому замовлення 7K3M-9QX2 втратило чинність. Сплачувати нічого не потрібно.",
        "не відправив",
      ],
      [
        expired,
        "en",
        "The parcel came back to Shop, so order 7K3M-9QX2 expired. You do not need to pay anything.",
        "did not dispatch",
      ],
    ] as const) {
      const mail = render(
        entry,
        {
          orderNumber: "7K3M-9QX2",
          paymentMethod: "cod",
          codDispatched: false,
          codParcelReturned: true,
        },
        locale,
      );
      expect(mail.text).toContain(came);
      expect(mail.all).not.toContain(forbidden);
      // The parcel may have reached the customer who did not collect it, so the mail never claims it was not sent to them.
      expect(mail.all).not.toMatch(/dispatched to you|відправлено вам/);
      expectNoPlaceholder(mail.all);
    }
  });

  it("expiry names the dispatch deadline, not a missing payment", () => {
    for (const [locale, deadline, payment] of [
      ["uk", "не відправив замовлення 7K3M-9QX2 до встановленого терміну", "не отримав оплату"],
      [
        "en",
        "did not dispatch order 7K3M-9QX2 before its dispatch deadline",
        "did not receive the payment",
      ],
    ] as const) {
      const mail = render(
        expired,
        { orderNumber: "7K3M-9QX2", paymentMethod: "cod", codDispatched: false },
        locale,
      );
      expect(mail.text).toContain(deadline);
      expect(mail.all).not.toContain(payment);
      expectNoPlaceholder(mail.all);
    }
  });

  it("codDispatched and codParcelReturned change nothing for an online order", () => {
    for (const entry of [cancelled, expired]) {
      const before = render(entry, { orderNumber: "7K3M-9QX2", paymentMethod: "liqpay" }, "en");
      expect(
        render(
          entry,
          { orderNumber: "7K3M-9QX2", paymentMethod: "liqpay", codDispatched: true },
          "en",
        ),
      ).toEqual(before);
      expect(
        render(
          entry,
          { orderNumber: "7K3M-9QX2", paymentMethod: "liqpay", codParcelReturned: true },
          "en",
        ),
      ).toEqual(before);
    }
  });
});
