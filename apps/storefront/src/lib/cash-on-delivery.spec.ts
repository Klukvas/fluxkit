import type { Order, OrderStatus, PaymentMethods } from "@fluxkit/api-client";
import { describe, expect, it } from "vitest";
import { messagesByLocale } from "../messages";
import {
  codIneligibleHintKey,
  codOrderNotice,
  codPlacementMessageKey,
  isCodOrder,
} from "./cash-on-delivery";
import { ORDER_STATUSES, orderPaymentSection, orderStatusKey } from "./order-model";
import { paymentMethodKey } from "./payment-method-name";
import { problemMessageKey } from "./problem-messages";

type Reason = PaymentMethods["reasons"][number]["reason"];

const answer = (reasons: PaymentMethods["reasons"]): PaymentMethods => ({
  methods: [],
  manualFallback: false,
  reasons,
});

it("uses the existing delivery hint for a missing carrier payout profile", () => {
  expect(
    codIneligibleHintKey({
      methods: [],
      manualFallback: false,
      reasons: [{ code: "cod", reason: "cod_profile_missing" }],
    }),
  ).toBe("payment.cod.unavailable.delivery");
  expect(codPlacementMessageKey("cod_profile_missing")).toBe("payment.cod.unavailable.delivery");
});

describe("cash on delivery in checkout", () => {
  it("names the method in every locale (never the unknown fallback)", () => {
    expect(paymentMethodKey("cod")).toBe("payment.method.cod");
    expect(messagesByLocale.uk["payment.method.cod"]).toBe("Оплата при отриманні");
    expect(messagesByLocale.en["payment.method.cod"]).toBe("Pay on delivery");
  });

  it.each<[Reason, string | null]>([
    ["shipping_not_cod", "payment.cod.unavailable.delivery"],
    ["carrier_no_cod", "payment.cod.unavailable.delivery"],
    ["store_pickup", "payment.cod.unavailable.delivery"],
    ["backorder_lines", "payment.cod.unavailable.backorder"],
    ["cod_amount_limit", "payment.cod.unavailable.amountLimit"],
    // Shop configuration or covered elsewhere: no hint rather than a code.
    ["no_shipping_method", null],
    ["currency_not_supported", null],
    ["zero_total", null],
  ])("hints why COD is not offered for %s: %s", (reason, key) => {
    expect(codIneligibleHintKey(answer([{ code: "cod", reason }]))).toBe(key);
  });

  it("ignores the reasons of other methods, an unknown future reason and a missing answer", () => {
    expect(codIneligibleHintKey(answer([{ code: "liqpay", reason: "provider_unavailable" }]))).toBe(
      null,
    );
    expect(
      codIneligibleHintKey(answer([{ code: "cod", reason: "something_new" as Reason }])),
    ).toBeNull();
    expect(codIneligibleHintKey(null)).toBeNull();
  });

  it("explains the two COD placement refusals with the hint's text; other rules are not COD's", () => {
    expect(codPlacementMessageKey("cod_amount_limit")).toBe("payment.cod.unavailable.amountLimit");
    expect(codPlacementMessageKey("backorder_lines")).toBe("payment.cod.unavailable.backorder");
    expect(codPlacementMessageKey("payment_method_unavailable")).toBeNull();
    expect(codPlacementMessageKey("shipping_not_cod")).toBeNull();
  });
});

describe("cash on delivery on the order page", () => {
  const cod = { paymentMethod: "cod" };

  it("is told by the stored method only (NULL is legacy/manual, never COD)", () => {
    expect(isCodOrder(cod)).toBe(true);
    expect(isCodOrder({ paymentMethod: null })).toBe(false);
    expect(isCodOrder({})).toBe(false);
    expect(isCodOrder({ paymentMethod: "liqpay" })).toBe(false);
  });

  it("words the statuses of a COD order for delivery payment; others keep the generic labels", () => {
    expect(orderStatusKey("awaiting_payment", "cod")).toBe("order.status.cod.awaiting_payment");
    expect(orderStatusKey("fulfilled_unpaid", "cod")).toBe("order.status.cod.fulfilled_unpaid");
    expect(orderStatusKey("fulfilled", "cod")).toBe("order.status.cod.fulfilled");
    expect(orderStatusKey("expired", "cod")).toBe("order.status.cod.expired");
    expect(orderStatusKey("cancelled", "cod")).toBe("order.status.cancelled");
    expect(orderStatusKey("awaiting_payment", "liqpay")).toBe("order.status.awaiting_payment");
    expect(orderStatusKey("awaiting_payment", null)).toBe("order.status.awaiting_payment");
    expect(orderStatusKey("awaiting_payment")).toBe("order.status.awaiting_payment");
    expect(orderStatusKey("something_new" as OrderStatus, "cod")).toBe("order.status.unknown");
  });

  it("gives every COD status label a text in both locales", () => {
    for (const status of ORDER_STATUSES) {
      const key = orderStatusKey(status, "cod");
      expect(messagesByLocale.uk[key], `uk ${key}`).toBeTruthy();
      expect(messagesByLocale.en[key], `en ${key}`).toBeTruthy();
    }
  });

  it("asks for the delivery payment (with the fee note) only while it is due", () => {
    expect(codOrderNotice("awaiting_payment")).toEqual({
      messageKey: "order.cod.awaiting",
      feeNote: true,
    });
    expect(codOrderNotice("fulfilled_unpaid")).toEqual({
      messageKey: "order.cod.shipped",
      feeNote: true,
    });
    expect(codOrderNotice("fulfilled")).toEqual({ messageKey: "order.cod.paid", feeNote: false });
    expect(codOrderNotice("cancelled")).toEqual({ messageKey: "order.cod.closed", feeNote: false });
    expect(codOrderNotice("expired")).toEqual({ messageKey: "order.cod.closed", feeNote: false });
    expect(codOrderNotice("something_new" as OrderStatus)).toBeNull();
  });

  it("explains an owner cancel refused while the waybill is live (`cod_waybill_pending`), not the generic text", () => {
    expect(problemMessageKey({ code: "rule_violation", rule: "cod_waybill_pending" })).toBe(
      "errors.rule.cod_waybill_pending",
    );
  });

  it("never offers the online payment section, even when the order view lists providers", () => {
    for (const status of ORDER_STATUSES) {
      const order: Pick<Order, "status" | "payment" | "paymentMethod"> = {
        status,
        paymentMethod: "cod",
        payment: { canPay: false, providers: ["liqpay"], latest: null },
      };
      expect(orderPaymentSection(order, true), status).toBeNull();
    }
  });
});
