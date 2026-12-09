import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readNovaPostKyiv } from "./support/checkout-assertions.ts";

const journey = readFileSync(new URL("./tests/admin-cod.prod.ts", import.meta.url), "utf8");

describe("admin COD shopper locale contract", () => {
  it("requests the Ukrainian directory names required by the reused exact Kyiv parser", () => {
    // Nova Post searchCities forwards UI locale as the carrier language. The reused parser
    // deliberately accepts only the unique Ukrainian city-kind/name, not an English response.
    const checkoutLocale = /page\.goto\("\/(uk|en)\/checkout"\)/.exec(journey)?.[1];
    const city = {
      ref: "offline-kyiv",
      name: checkoutLocale === "uk" ? "місто Київ" : "city Kyiv",
      region: null,
    };
    const result = readNovaPostKyiv({
      items: [city],
      total: 1,
      limit: 50,
      offset: 0,
      stale: false,
    });
    expect(result).toEqual({ ref: "offline-kyiv", name: "місто Київ", region: null });
  });

  it("keeps product, offer titles, checkout selectors, expected totals and shopper order Ukrainian", () => {
    expect(journey).toContain('openAvailableProduct(page, smoke.api, { locale: "uk" })');
    expect(journey).toContain('addProductToCart(page, selected, "uk")');
    expect(journey).toContain("/store/shipping/options?country=UA&locale=uk");
    expect(journey).toContain('checkoutExpectation(page, smoke, "uk")');
    expect(journey).toContain("new RegExp(`/uk/order/${order.number}(?:#t=[^#]*)?$`)");
    expect(journey).not.toContain('message("en",');
    // The isolated admin context intentionally retains its English controls.
    expect(journey).toContain('name: "English", exact: true');
  });
});
