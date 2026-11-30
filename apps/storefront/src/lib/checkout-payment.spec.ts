import { describe, expect, it } from "vitest";
import { checkoutConfig } from "../config/checkout";
import { initialCheckoutValues, SHIPPING_METHOD_FIELD } from "./checkout-form";
import { checkoutPaymentContext } from "./checkout-payment";
import { initialShippingState } from "./shipping-model";
import { cartLine, cartOf, shippingOption, shippingOptionsOf } from "./test-fixtures";

const cart = cartOf([cartLine("a")]);
const values = {
  ...initialCheckoutValues(checkoutConfig),
  email: "never-sent@example.test",
  [SHIPPING_METHOD_FIELD]: "courier",
  "shippingAddress.city": "Kyiv",
  "shippingAddress.line1": "Street 1",
};
const option = shippingOption("courier", {
  kind: "address",
  total: { amount: 2222, currency: "UAH" },
});
const shipping = { ...initialShippingState, started: true, answer: shippingOptionsOf([option]) };
describe("payment discovery context", () => {
  it("sends proposed delivery only, without a total, currency or contact", () => {
    expect(checkoutPaymentContext(cart, shipping, values, checkoutConfig)?.body).toEqual({
      shipping: { methodCode: "courier" },
      shippingAddress: { countryCode: "UA", city: "Kyiv", line1: "Street 1" },
    });
  });
  it("changes identity for cart, shipping and authoritative-total changes", () => {
    const before = checkoutPaymentContext(cart, shipping, values, checkoutConfig);
    const dearer = {
      ...shipping,
      answer: shippingOptionsOf([{ ...option, total: { amount: 3333, currency: "UAH" } }]),
    };
    expect(checkoutPaymentContext(cart, dearer, values, checkoutConfig)?.key).not.toBe(before?.key);
    expect(
      checkoutPaymentContext(cartOf([cartLine("b")]), shipping, values, checkoutConfig)?.key,
    ).not.toBe(before?.key);
    expect(
      checkoutPaymentContext(
        cart,
        shipping,
        { ...values, "shippingAddress.city": "Lviv" },
        checkoutConfig,
      )?.key,
    ).not.toBe(before?.key);
  });
  it("waits for shipping and required address context; no shipping method keeps legacy discovery", () => {
    expect(
      checkoutPaymentContext(cart, { ...shipping, pending: true }, values, checkoutConfig),
    ).toBeNull();
    expect(
      checkoutPaymentContext(
        cart,
        shipping,
        { ...values, "shippingAddress.city": "" },
        checkoutConfig,
      ),
    ).toBeNull();
    expect(
      checkoutPaymentContext(
        cart,
        { ...shipping, answer: shippingOptionsOf([]) },
        values,
        checkoutConfig,
      )?.body,
    ).toEqual({});
  });
});
