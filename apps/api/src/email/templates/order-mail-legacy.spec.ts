import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { OrderCancelledEmailTemplate } from "./order-cancelled.template.js";
import { OrderExpiredEmailTemplate } from "./order-expired.template.js";
import { OrderPaidEmailTemplate } from "./order-paid.template.js";
import { OrderPlacedEmailTemplate } from "./order-placed.template.js";
import { ShipmentCreatedEmailTemplate } from "./shipment-created.template.js";
import type { EmailTheme } from "@fluxkit/core";
import { renderEmail, type RegisteredEmailTemplate } from "./email-renderer.js";
import { ORDER_PLACED_SAMPLE } from "./order-mail-variables.js";

/*
 * Golden bytes of the v1 order mails for variables an earlier build could have queued (the contract: "a queued mail
 * renders only with the version it was enqueued with", so v1 output for stored variables must never change without a
 * version bump). The digests were taken from the templates BEFORE the cash-on-delivery mail step (ADR 0063 step 5) and
 * prove that the COD variants changed nothing for them. A legitimate change of these bytes raises the template version
 * (and then this table).
 * The theme is an input of the shop, not of the template version: a rebrand changes every mail's colours on purpose. So the
 * digests are taken with the design values the template had when they were recorded (the 2026-12-01 `emailTheme`), never
 * with the live `EMAIL_THEME`; `email-render.spec.ts` checks that templates take their styles from the theme.
 */
const GOLDEN_THEME: EmailTheme = {
  color: {
    background: "#fff3e3",
    foreground: "#2b1a12",
    muted: "#fae9d3",
    mutedForeground: "#75543e",
    border: "#d9b997",
    primary: "#db3b18",
    primaryForeground: "#ffffff",
    danger: "#8d1925",
    success: "#326b44",
    warning: "#925d0d",
  },
  font: { sans: "ui-sans-serif, system-ui, sans-serif", mono: "ui-monospace, monospace" },
  radius: { sm: "6px", md: "12px", lg: "24px" },
  space: { xs: "4px", sm: "8px", md: "16px", lg: "24px", xl: "32px" },
  fontSize: { small: "13px", body: "15px", heading: "20px" },
  lineHeight: "1.5",
  contentWidth: 600,
};

type Provider = { template: unknown; catalogs: RegisteredEmailTemplate["catalogs"] };
const entryOf = (provider: Provider): RegisteredEmailTemplate => ({
  template: provider.template as RegisteredEmailTemplate["template"],
  catalogs: provider.catalogs,
  source: "spec",
});

const TEMPLATES = {
  placed: entryOf(new OrderPlacedEmailTemplate()),
  paid: entryOf(new OrderPaidEmailTemplate()),
  cancelled: entryOf(new OrderCancelledEmailTemplate()),
  expired: entryOf(new OrderExpiredEmailTemplate()),
  shipped: entryOf(new ShipmentCreatedEmailTemplate()),
} as const;

/** The sample as a mail queued before discounts stored it (no split). */
const PLACED_BEFORE_DISCOUNTS = Object.fromEntries(
  Object.entries(ORDER_PLACED_SAMPLE).filter(([key]) => key !== "discountLines"),
);

/** Stored variables of every shape the v1 order templates accepted before the COD mail step. */
const LEGACY_PAYLOADS: Record<string, [keyof typeof TEMPLATES, Record<string, unknown>]> = {
  "placed, before discounts, awaiting payment": ["placed", { ...PLACED_BEFORE_DISCOUNTS }],
  "placed, discount split": ["placed", { ...ORDER_PLACED_SAMPLE }],
  "placed, no deadline": ["placed", { ...ORDER_PLACED_SAMPLE, payBefore: null }],
  "placed, online intent": ["placed", { ...ORDER_PLACED_SAMPLE, paymentMethod: "liqpay" }],
  "placed, null intent": ["placed", { ...ORDER_PLACED_SAMPLE, paymentMethod: null }],
  paid: ["paid", { orderNumber: "7K3M-9QX2", currency: "UAH", total: 248_000 }],
  "paid, online intent": [
    "paid",
    { orderNumber: "7K3M-9QX2", currency: "UAH", total: 248_000, paymentMethod: "monobank" },
  ],
  cancelled: ["cancelled", { orderNumber: "7K3M-9QX2" }],
  "cancelled, online intent": [
    "cancelled",
    { orderNumber: "7K3M-9QX2", paymentMethod: "wayforpay" },
  ],
  expired: ["expired", { orderNumber: "7K3M-9QX2" }],
  "expired, online intent": ["expired", { orderNumber: "7K3M-9QX2", paymentMethod: "liqpay" }],
  "shipment, carrier": [
    "shipped",
    { orderNumber: "7K3M-9QX2", carrierTitle: "Sample carrier", trackingNumber: "20450000000000" },
  ],
  "shipment, no carrier": [
    "shipped",
    { orderNumber: "7K3M-9QX2", carrierTitle: null, trackingNumber: "20450000000000" },
  ],
};

function digestOf(templateName: keyof typeof TEMPLATES, variables: Record<string, unknown>) {
  const hash = createHash("sha256");
  for (const locale of ["uk", "en"]) {
    for (const action of ["https://shop.example.com/uk/order/7K3M-9QX2#t=TOKEN", null]) {
      const mail = renderEmail(TEMPLATES[templateName], variables, {
        locale,
        defaultLocale: "uk",
        theme: GOLDEN_THEME,
        links: { storefront: `https://shop.example.com/${locale}`, action },
        shopName: "Shop",
      });
      hash.update(JSON.stringify([mail.subject, mail.html, mail.text]));
    }
  }
  return hash.digest("hex").slice(0, 16);
}

describe("v1 order mails render stored legacy variables byte for byte (ADR 0063 step 5)", () => {
  it("every legacy payload keeps its golden digest in uk and en, with and without a link", () => {
    const digests = Object.fromEntries(
      Object.entries(LEGACY_PAYLOADS).map(([name, [template, variables]]) => [
        name,
        digestOf(template, variables),
      ]),
    );
    expect(digests).toEqual({
      "placed, before discounts, awaiting payment": "1ee1fbc58cbf2c3d",
      "placed, discount split": "b075347f931f243f",
      "placed, no deadline": "37c83ec2a685b05a",
      "placed, online intent": "d419c4702491534b",
      "placed, null intent": "b075347f931f243f",
      paid: "2471868d9436133c",
      "paid, online intent": "80d8967ddfd8add6",
      cancelled: "2af0c925b179243b",
      "cancelled, online intent": "01a4676eeeb9da1c",
      expired: "1325fa17b0ac6ef3",
      "expired, online intent": "3b6dbe58733bdabe",
      "shipment, carrier": "c468bf197a19b688",
      "shipment, no carrier": "fe9b7bfbeae72f2b",
    });
  });

  it("the v1 templates keep version 1", () => {
    for (const entry of Object.values(TEMPLATES)) {
      expect(entry.template.version).toBe(1);
    }
  });
});
