import { describe, expect, it } from "vitest";
import {
  adminDiscountsView,
  discountTotalsView,
  isDiscountAllocationUnavailable,
  itemDiscountView,
  shippingDiscountView,
  storeDiscountsView,
} from "./order-discount-view.js";
import type { OrderDiscountRow } from "./orders.repository.js";

const uah = (amount: number) => ({ amount, currency: "UAH" });

function snapshot(values: Partial<OrderDiscountRow> = {}): OrderDiscountRow {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    orderId: "00000000-0000-4000-8000-000000000002",
    adjustmentId: "00000000-0000-4000-8000-000000000003",
    source: "promo",
    sourceId: "00000000-0000-4000-8000-000000000004",
    revision: 3,
    code: "TENPCT",
    type: "percentage",
    currency: "UAH",
    basisPoints: 1000,
    configuredAmount: null,
    merchandiseAmount: 500,
    shippingAmount: 0,
    createdAt: new Date("2045-01-01T00:00:00.000Z"),
    ...values,
  };
}

/** Discounts plan 9 and 11 (PR 2, A4): the discount members of the order views, pure. */
describe("order discount view", () => {
  const order = { currency: "UAH", discountTotal: -500 };

  it("is unavailable only for a nonzero discount without a snapshot (legacy)", () => {
    expect(isDiscountAllocationUnavailable({ discountTotal: -1 }, undefined)).toBe(true);
    expect(isDiscountAllocationUnavailable({ discountTotal: 0 }, undefined)).toBe(false);
    expect(isDiscountAllocationUnavailable({ discountTotal: -500 }, snapshot())).toBe(false);
  });

  it("shows stored allocations, or null for a legacy order (never the zero defaults)", () => {
    const line = { lineTotal: 3000, discountAmount: 300, currency: "UAH" };
    expect(itemDiscountView(line, false)).toEqual({
      discountAmount: uah(300),
      paidLineTotal: uah(2700),
    });
    expect(itemDiscountView({ ...line, discountAmount: 0 }, true)).toEqual({
      discountAmount: null,
      paidLineTotal: null,
    });
    const charge = { amount: 70, discountAmount: 70, currency: "UAH" };
    expect(shippingDiscountView(charge, false)).toEqual({
      discountAmount: uah(70),
      shippingPayableTotal: uah(0),
    });
    expect(shippingDiscountView(charge, true)).toEqual({
      discountAmount: null,
      shippingPayableTotal: null,
    });
  });

  it("splits the savings: zero without a discount, from the snapshot with one, null for a legacy order", () => {
    expect(discountTotalsView({ currency: "UAH", discountTotal: 0 }, undefined)).toEqual({
      merchandiseDiscountTotal: uah(0),
      shippingDiscountTotal: uah(0),
    });
    expect(
      discountTotalsView(
        { currency: "UAH", discountTotal: -70 },
        snapshot({ type: "free_shipping", merchandiseAmount: 0, shippingAmount: 70 }),
      ),
    ).toEqual({ merchandiseDiscountTotal: uah(0), shippingDiscountTotal: uah(70) });
    expect(discountTotalsView(order, undefined)).toEqual({
      merchandiseDiscountTotal: null,
      shippingDiscountTotal: null,
    });
  });

  it("lists the snapshot without ids for the shopper and with id and revision for an admin", () => {
    const store = {
      source: "promo",
      code: "TENPCT",
      type: "percentage",
      merchandiseAmount: uah(500),
      shippingAmount: uah(0),
      totalAmount: uah(500),
    };
    expect(storeDiscountsView(order, snapshot())).toStrictEqual([store]);
    expect(adminDiscountsView(order, snapshot())).toStrictEqual([
      { ...store, sourceId: "00000000-0000-4000-8000-000000000004", revision: 3 },
    ]);
    expect(storeDiscountsView(order, undefined)).toEqual([]);
    expect(adminDiscountsView(order, undefined)).toEqual([]);
  });

  it("refuses a damaged snapshot loudly (unknown type, other currency)", () => {
    expect(() => storeDiscountsView(order, snapshot({ type: "bogo" }))).toThrow(RangeError);
    expect(() => adminDiscountsView(order, snapshot({ currency: "EUR" }))).toThrow(RangeError);
  });
});
