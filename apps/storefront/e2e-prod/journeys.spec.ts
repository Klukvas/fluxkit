import { describe, expect, it } from "vitest";
import { cartDialogName } from "./support/catalog.ts";
import { chooseDelivery, choosePayment } from "./support/journeys.ts";

describe("production shopper expectations", () => {
  it("matches only the localized cart title and expected item count", () => {
    const name = cartDialogName("uk", 1);
    expect("Кошик1 товар").not.toMatch(name);
    expect("Кошик 1 товар").toMatch(name);
    for (const wrong of ["Кошик", "Кошик2 товари", "Кошик1 товар у кошику", "Cart1 item"])
      expect(wrong).not.toMatch(name);
    expect("Cart 1 item").toMatch(cartDialogName("en", 1));
    expect("Кошик 2 товари").toMatch(cartDialogName("uk", 2));
  });

  it("requires an available delivery method for the physical product", () => {
    expect(() => chooseDelivery([])).toThrow("No delivery method is available");
  });

  it("requires a supported payment choice even if the store offers a manual fallback", () => {
    expect(() => choosePayment([])).toThrow("No known safe unpaid placement method");
    expect(() => choosePayment([{ kind: "online", code: "other", labelKey: "other" }])).toThrow(
      "No known safe unpaid placement method",
    );
  });
});
