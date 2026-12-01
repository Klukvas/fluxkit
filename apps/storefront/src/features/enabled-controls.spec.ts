import { describe, expect, it } from "vitest";
import { NO_CONTROLS, enabledControls } from "./enabled-controls";

const features = [
  { name: "blog" },
  { name: "coupons", controls: ["cart.code", "checkout.code"] as const },
  { name: "stamp", controls: ["cart.code"] as const },
];
const messages = {
  "cart.title": "Cart",
  "features.blog.nav": "Blog",
  "features.coupons.label": "Promo code",
  "features.couponsx.label": "Not mine",
  "features.stamp.label": "Stamp",
};

describe("enabled controls of a page (discounts plan 4.1)", () => {
  it("lists only enabled slices with controls, with their mounts and only their own texts", () => {
    expect(enabledControls(features, ["blog", "coupons"], messages)).toEqual({
      features: [{ name: "coupons", mounts: ["cart.code", "checkout.code"] }],
      messages: { "features.coupons.label": "Promo code" },
    });
    expect(
      enabledControls(features, ["stamp", "coupons"], messages).features.map((f) => f.name),
    ).toEqual(["coupons", "stamp"]);
  });

  it("is NO_CONTROLS when no enabled slice has a control (no feature text reaches the page)", () => {
    expect(enabledControls(features, [], messages)).toBe(NO_CONTROLS);
    expect(enabledControls(features, ["blog"], messages)).toBe(NO_CONTROLS);
  });
});
