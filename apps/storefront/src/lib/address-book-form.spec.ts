import { describe, expect, it } from "vitest";
import { addressBookBody, addressBookFormFailure } from "./address-book-form";
import { clientFailure } from "./failure";

describe("address book form", () => {
  it("sends place fields only and retains a configured-out optional value on edit", () => {
    expect(
      addressBookBody(
        {
          "shippingAddress.countryCode": "UA",
          "shippingAddress.city": " Kyiv ",
          "shippingAddress.line1": " 2 Example Street ",
          "shippingAddress.line2": "",
          "shippingAddress.recipientPhone": "ignore",
        },
        null,
        { countryCode: "UA", city: "Old", line1: "Old", line2: "Old", postalCode: "01001" },
      ),
    ).toEqual({
      kind: "address",
      address: { countryCode: "UA", city: "Kyiv", line1: "2 Example Street", postalCode: "01001" },
    });
    expect(
      addressBookBody({ "shipping.pickupPointRef": "branch", "shipping.cityRef": "city" }, "fake"),
    ).toEqual({
      kind: "pickup_point",
      providerCode: "fake",
      pickupPointRef: "branch",
    });
  });

  it("maps account validation paths to the reused checkout fields", () => {
    const failure = clientFailure(
      "errors.validation_failed",
      ["address", "address.city", "pickupPointRef", "providerCode"].map((path) => ({
        path,
        code: "invalid_value",
        messageKey: "errors.field.invalid_value",
      })),
    );
    expect(addressBookFormFailure(failure).fieldErrors.map(({ path }) => path)).toEqual([
      "shippingAddress",
      "shippingAddress.city",
      "shipping.pickupPointRef",
      "providerCode",
    ]);
  });
});
