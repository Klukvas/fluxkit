import type { AdminConfig, AdminOrder, AdminOrderDiscount } from "@fluxkit/api-client";
import { createTranslator, type Translator } from "@fluxkit/ui";
import { describe, expect, it } from "vitest";
import { messagesForArea, renderInRouter } from "../../test-helpers";
import { MESSAGE_FILES } from "./index";
import type { DiscountSourceLink } from "../../features/discount-sources";
import { OrderDetailView } from "./order-detail-view";
import { StatusLine } from "./order-parts";
import { orderLineRows, orderTotalRows } from "./order-view";

/*
 * The admin order detail's discount readers (discounts plan 11, PR 2 stage B): gross lines and shipping, a negative
 * merchandise line labelled with the code, a negative shipping line, the payable total; the Discount panel with the
 * snapshot's source, code, type, definition id and revision; a legacy order's "allocation unavailable"; a code-free order
 * exactly as before.
 */

const config: AdminConfig = {
  defaultLocale: "uk",
  locales: ["uk", "en"],
  shopCurrency: "UAH",
  currencyExponent: 2,
  supportedCurrencies: [{ code: "UAH", exponent: 2 }],
  pricesIncludeTax: true,
  lowStockThreshold: 5,
  emailDelivery: false,
  onlinePayment: false,
  search: false,
  features: [],
  media: { uploadsEnabled: true, maxBytes: 10485760, contentTypes: ["image/jpeg"] },
};
const money = { locale: "en", config };
const UAH = (amount: number) => ({ amount, currency: "UAH" });

function order(overrides: Partial<AdminOrder> = {}): AdminOrder {
  return {
    id: "0b5f8a52-7a9e-4c7a-9d0e-1a2b3c4d5e6f",
    number: "7K3M-9QX2",
    status: "paid",
    locale: "uk",
    currency: "UAH",
    customerId: null,
    isGuest: true,
    contact: { email: "a@example.com", phone: "+380501234567", firstName: "A", lastName: "B" },
    contactErasedAt: null,
    shippingAddress: null,
    billingAddress: null,
    shipping: null,
    shipments: [],
    payments: [],
    items: [
      {
        position: 0,
        productId: null,
        variantId: null,
        sku: "SKU-1",
        productTitle: { en: "T-shirt" },
        variantTitle: null,
        optionValues: [],
        imageUrl: null,
        unitPrice: UAH(1000),
        compareAtAmount: null,
        quantity: 2,
        lineTotal: UAH(2000),
        discountAmount: UAH(0),
        paidLineTotal: UAH(2000),
        requiresShipping: true,
        reservations: [],
      },
    ],
    subtotal: UAH(2000),
    shippingTotal: UAH(5000),
    discountTotal: UAH(0),
    taxTotal: UAH(0),
    total: UAH(7000),
    adjustments: [],
    discounts: [],
    merchandiseDiscountTotal: UAH(0),
    shippingDiscountTotal: UAH(0),
    history: [],
    placedAt: "2026-10-20T10:00:00.000Z",
    expiresAt: "2026-10-20T10:30:00.000Z",
    paidAt: null,
    fulfilledAt: null,
    cancelledAt: null,
    expiredAt: null,
    cancellationReason: null,
    paymentReference: null,
    codShipmentId: null,
    codCollection: null,
    codClosureDisposition: null,
    codClosureEvidence: null,
    codPayout: null,
    codAttention: [],
    paymentMethod: null,
    ...overrides,
  };
}

function firstItem(): AdminOrder["items"][number] {
  const item = order().items[0];
  if (item === undefined) throw new Error("The fixture order has a line.");
  return item;
}

function snapshot(overrides: Partial<AdminOrderDiscount>): AdminOrderDiscount {
  return {
    source: "coupons",
    sourceId: "9c1d2e3f-4a5b-4c6d-8e7f-001122334455",
    revision: 3,
    code: "SAVE10",
    type: "percentage",
    merchandiseAmount: UAH(0),
    shippingAmount: UAH(0),
    totalAmount: UAH(0),
    ...overrides,
  };
}

const percentage = order({
  items: [{ ...firstItem(), discountAmount: UAH(201), paidLineTotal: UAH(1799) }],
  discountTotal: UAH(-201),
  total: UAH(6799),
  discounts: [snapshot({ merchandiseAmount: UAH(201), totalAmount: UAH(201) })],
  merchandiseDiscountTotal: UAH(201),
});
const freeShipping = order({
  discountTotal: UAH(-5000),
  total: UAH(2000),
  discounts: [
    snapshot({
      code: "FREESHIP",
      type: "free_shipping",
      shippingAmount: UAH(5000),
      totalAmount: UAH(5000),
    }),
  ],
  shippingDiscountTotal: UAH(5000),
});
const legacy = order({
  items: [{ ...firstItem(), discountAmount: null, paidLineTotal: null }],
  discountTotal: UAH(-300),
  total: UAH(6700),
  merchandiseDiscountTotal: null,
  shippingDiscountTotal: null,
});

function detail(
  t: Translator,
  value: AdminOrder,
  discountLink: DiscountSourceLink | null = null,
): string {
  return plain(
    renderInRouter(
      <OrderDetailView
        discountLink={discountLink}
        t={t}
        uiLocale="en"
        order={value}
        money={money}
        history={[]}
        actions={[]}
        onAction={() => undefined}
        busy={false}
        statusLine={<StatusLine />}
      />,
      `/orders/${value.id}`,
    ),
  );
}

/** Money text uses no-break spaces; the expectations are written with plain ones. */
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value).replace(/\u00a0|\u202f/g, " ")) as T;
}

const english = async () => createTranslator(await messagesForArea("en", MESSAGE_FILES), "en");

describe("admin order totals with discounts", () => {
  it("percentage: the merchandise saving with its code, no shipping saving row", () => {
    expect(plain(orderTotalRows(percentage, money)).map(({ id }) => id)).toEqual([
      "subtotal",
      "shipping",
      "merchandiseDiscount",
      "tax",
      "total",
    ]);
    expect(plain(orderTotalRows(percentage, money))[2]).toEqual({
      id: "merchandiseDiscount",
      text: "-UAH 2.01",
      code: "SAVE10",
    });
  });

  it("free shipping: only the shipping saving row", () => {
    const rows = plain(orderTotalRows(freeShipping, money));
    expect(rows.map(({ id }) => id)).toEqual([
      "subtotal",
      "shipping",
      "shippingDiscount",
      "tax",
      "total",
    ]);
    expect(rows[1]?.text).toBe("UAH 50.00");
  });

  it("legacy and code-free orders keep the one signed discount row", () => {
    expect(plain(orderTotalRows(legacy, money))[2]).toEqual({ id: "discount", text: "-UAH 3.00" });
    expect(plain(orderTotalRows(order(), money))[2]).toEqual({ id: "discount", text: "UAH 0.00" });
  });

  it("line detail: the paid line after its share, unavailable on a legacy order, nothing code-free", () => {
    const context = { ...money, orderLocale: "uk" };
    expect(plain(orderLineRows(percentage, context))[0]?.discountDetail).toEqual({
      kind: "paid",
      text: "UAH 17.99",
    });
    expect(orderLineRows(legacy, context)[0]?.discountDetail).toEqual({ kind: "unavailable" });
    expect(orderLineRows(order(), context)[0]?.discountDetail).toBeNull();
  });
});

describe("admin order detail with discounts", () => {
  it("shows the negative lines and the Discount panel with source, code, type, id and revision", async () => {
    const t = await english();
    const html = detail(t, percentage);
    expect(html).toContain("Discount (SAVE10)");
    // The saving is drawn by the money formatter with the signed amounts' own minus (U+002D in en), not by a message.
    expect(html).toContain("\u002dUAH 2.01");
    expect(html).toContain("after discount UAH 17.99");
    expect(html).toContain('id="order-discount"');
    for (const text of [
      "coupons",
      "SAVE10",
      "Percentage",
      "9c1d2e3f-4a5b-4c6d-8e7f-001122334455",
    ]) {
      expect(html).toContain(text);
    }
    expect(html).toMatch(/Revision<\/dt>\s*<dd[^>]*>3<\/dd>/);
  });

  it("links the definition id through the feature registry's link (PR 5), and keeps plain text without one", async () => {
    const t = await english();
    const id = "9c1d2e3f-4a5b-4c6d-8e7f-001122334455";
    // The label is the feature's own message (loaded with the enabled feature); a sentinel text stands in for it here.
    const linked = detail(t, percentage, {
      href: `/features/coupons/${id}`,
      labelKey: "order.discount.sourceId",
    });
    expect(linked).toContain(`href="/admin-ui/features/coupons/${id}"`);
    expect(linked).toMatch(new RegExp(`<a[^>]*>${id}</a>`));
    // The feature off or deleted: the panel is exactly as before, the id as text.
    const plainId = detail(t, percentage);
    expect(plainId).not.toContain("/features/coupons/");
    expect(plainId).toContain(`<span class="break-all">${id}</span>`);
  });

  it("free shipping: the gross shipping, a negative shipping line and the type", async () => {
    const t = await english();
    const html = detail(t, freeShipping);
    expect(html).toContain("UAH 50.00");
    expect(html).toContain("Shipping discount");
    expect(html).toContain("\u002dUAH 50.00");
    expect(html).toContain("Free shipping");
  });

  it("legacy: the signed discount row and allocation unavailable, in the lines and the panel", async () => {
    const t = await english();
    const html = detail(t, legacy);
    expect(html).toContain("-UAH 3.00");
    expect(html.split("Discount allocation unavailable").length - 1).toBe(2);
    expect(html).not.toContain("Revision");
  });

  it("a code-free order has no Discount panel and no line detail", async () => {
    const t = await english();
    const html = detail(t, order());
    expect(html).not.toContain('id="order-discount"');
    expect(html).not.toContain("after discount");
    expect(html).not.toContain("allocation unavailable");
  });

  it("every new key exists in uk and en", async () => {
    for (const locale of ["uk", "en"] as const) {
      const messages = await messagesForArea(locale, MESSAGE_FILES);
      for (const key of [
        "order.totals.merchandiseDiscount",
        "order.totals.shippingDiscount",
        "order.lines.afterDiscount",
        "order.discount.allocationUnavailable",
        "order.detail.discount",
        "order.discount.type.free_shipping",
        "order.discount.revision",
      ]) {
        expect(messages[key], `${locale} ${key}`).toBeTruthy();
      }
    }
  });
});
