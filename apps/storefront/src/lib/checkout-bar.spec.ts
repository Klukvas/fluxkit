import { describe, expect, it } from "vitest";
import { checkoutBarReason } from "./checkout-bar";

describe("checkoutBarReason (UX plan 2026-12-09, lane A4)", () => {
  it("names a cart line problem before the later steps, and says nothing without a reason", () => {
    expect(checkoutBarReason(null, false, false)).toBeNull();
    expect(checkoutBarReason("empty", true, false)).toBeNull();
    for (const block of [null, "paymentMethod", "shippingMethod"] as const) {
      expect(checkoutBarReason(block, true, true)).toEqual({ kind: "quantity" });
    }
  });

  it("keeps the words of the blocks that come first, even with a line problem", () => {
    for (const block of ["loading", "cartUpdating", "notPurchasable", "pricesChanged"] as const) {
      expect(checkoutBarReason(block, true, false)).toMatchObject({ kind: "block", block });
    }
  });

  it("hides 'choose a payment method' while another section leads (review finding 2)", () => {
    expect(checkoutBarReason("paymentMethod", false, true)).toEqual({ kind: "steps" });
    expect(checkoutBarReason("paymentMethod", false, false)).toEqual({
      kind: "block",
      block: "paymentMethod",
      tone: "foreground",
      review: false,
    });
  });

  it("offers Review for the confirmations at the top of the page (review finding 3)", () => {
    for (const block of ["pricesChanged", "confirmTotal", "confirmShipping"] as const) {
      expect(checkoutBarReason(block, false, true)).toMatchObject({
        review: true,
        tone: "foreground",
      });
    }
    expect(checkoutBarReason("shippingMethod", false, true)).toMatchObject({ review: false });
  });

  it("colours a fault red and a step still to take in ink (colour review C2)", () => {
    expect(checkoutBarReason("notPurchasable", false, false)).toMatchObject({ tone: "danger" });
    expect(checkoutBarReason("shippingError", false, false)).toMatchObject({ tone: "danger" });
    expect(checkoutBarReason("shippingLoading", false, false)).toMatchObject({
      tone: "foreground",
    });
  });
});
