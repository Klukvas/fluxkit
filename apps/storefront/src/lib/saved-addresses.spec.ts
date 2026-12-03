import type { SavedAddress } from "@fluxkit/api-client";
import { createTranslator } from "@fluxkit/ui";
import { describe, expect, it } from "vitest";
import { checkoutConfig } from "../config/checkout";
import { messagesByLocale } from "../messages";
import { COUNTRY_FIELD, initialCheckoutValues } from "./checkout-form";
import {
  applySavedAddress,
  deliveryUntouched,
  entryFitsMethod,
  isCurrentAddressRead,
  isAddressBookFull,
  preferredAddress,
} from "./saved-addresses";

const initial = initialCheckoutValues(checkoutConfig);
const t = createTranslator(messagesByLocale.en, "en");
const meta = { id: "courier", isDefault: false, lastUsedAt: "2026-12-03", createdAt: "2026-12-03" };
const courier: SavedAddress = {
  ...meta,
  kind: "address",
  address: { countryCode: "UA", city: "Kyiv", line1: "2 Example Street" },
  pickupPoint: null,
};
const pickup: SavedAddress = {
  ...meta,
  id: "pickup",
  isDefault: true,
  kind: "pickup_point",
  address: null,
  pickupPoint: {
    providerCode: "fake",
    providerRef: "branch-2",
    number: "2",
    kind: "locker",
    cityRef: "kyiv",
    cityName: "Kyiv",
    description: "Example point",
    countryCode: "UA",
  },
};

describe("saved delivery addresses at checkout", () => {
  it("uses the supplied book capacity", () => {
    expect(isAddressBookFull({ items: [courier], limit: 2 })).toBe(false);
    expect(isAddressBookFull({ items: [courier, pickup], limit: 2 })).toBe(true);
  });
  it("counts the preset country and automatically corrected preset as untouched, not a shopper edit", () => {
    expect(deliveryUntouched(initial, null, "UA")).toBe(true);
    expect(deliveryUntouched({ ...initial, [COUNTRY_FIELD]: "PL" }, null, "UA", "PL")).toBe(true);
    expect(deliveryUntouched({ ...initial, [COUNTRY_FIELD]: "PL" }, null, "UA")).toBe(false);
    expect(deliveryUntouched({ ...initial, "shippingAddress.line2": "Apt 5" }, null, "UA")).toBe(
      false,
    );
    expect(deliveryUntouched({ ...initial, "shipping.cityRef": "kyiv" }, null, "UA")).toBe(false);
    expect(deliveryUntouched({ ...initial, email: "demo@example.com" }, null, "UA")).toBe(true);
  });

  it("lets a draft win even when it restored a blank or the preset country, not when it only restored contact or the checkbox", () => {
    expect(deliveryUntouched(initial, { [COUNTRY_FIELD]: "UA" }, "UA")).toBe(false);
    expect(deliveryUntouched(initial, { "shippingAddress.line1": "" }, "UA")).toBe(false);
    expect(deliveryUntouched(initial, { "shipping.pickupPointRef": "" }, "UA")).toBe(false);
    expect(deliveryUntouched(initial, { phone: "123", saveAddress: "false" }, "UA")).toBe(true);
  });

  it("checks kind, carrier and country, and picks the fitting default or the first in book order", () => {
    const addressMethod = { kind: "address", countryCodes: ["UA"] } as const;
    const pickupMethod = {
      kind: "pickup_point",
      providerCode: "fake",
      countryCodes: ["UA"],
    } as const;
    expect(entryFitsMethod(courier, addressMethod)).toBe(true);
    expect(entryFitsMethod(courier, { ...addressMethod, countryCodes: ["PL"] })).toBe(false);
    expect(entryFitsMethod(pickup, pickupMethod)).toBe(true);
    expect(entryFitsMethod(pickup, { ...pickupMethod, providerCode: "other" })).toBe(false);
    expect(entryFitsMethod(pickup, { ...pickupMethod, countryCodes: ["PL"] })).toBe(false);
    expect(entryFitsMethod(pickup, { kind: "store_pickup", countryCodes: ["UA"] })).toBe(false);
    expect(preferredAddress([courier, pickup])).toBe(pickup);
    expect(
      preferredAddress([pickup, courier].filter((entry) => entryFitsMethod(entry, addressMethod))),
    ).toBe(courier);
    expect(preferredAddress([])).toBeUndefined();
  });

  it("replaces configured fields together, including clearing optional values, without filling recipient data", () => {
    const first = applySavedAddress(
      { ...initial, firstName: "Olena", saveAddress: "true" },
      {
        ...courier,
        address: { ...courier.address, line2: "Apt 5", region: "Oblast", postalCode: "01001" },
      },
      checkoutConfig,
      t,
    );
    const second = applySavedAddress(first, courier, checkoutConfig, t);
    expect(first["shippingAddress.line2"]).toBe("Apt 5");
    expect(second).toMatchObject({
      "shippingAddress.countryCode": "UA",
      "shippingAddress.city": "Kyiv",
      "shippingAddress.line1": "2 Example Street",
      "shippingAddress.line2": "",
      "shippingAddress.region": "",
      "shippingAddress.postalCode": "",
      firstName: "Olena",
      saveAddress: "true",
    });
    expect(Object.keys(second).some((path) => path.includes("recipient"))).toBe(false);
    const limited = applySavedAddress(
      {},
      courier,
      { ...checkoutConfig, addressFields: [{ name: "city", required: true }] },
      t,
    );
    expect(limited).toEqual({
      "shippingAddress.countryCode": "UA",
      "shippingAddress.city": "Kyiv",
    });
  });

  it("sets all four pickup values without changing courier or contact values", () => {
    expect(
      applySavedAddress({ "shippingAddress.line1": "Example Street" }, pickup, checkoutConfig, t),
    ).toEqual({
      "shippingAddress.line1": "Example Street",
      "shipping.cityRef": "kyiv",
      "shipping.cityName": "Kyiv",
      "shipping.pickupPointRef": "branch-2",
      "shipping.pointText": "Parcel locker 2: Example point",
    });
  });

  it.each(["field edited", "New address selected", "method or provider changed"])(
    "rejects a late response after %s",
    () => {
      const start = { accountId: "customer", revision: 1 };
      expect(isCurrentAddressRead(start, { accountId: "customer", revision: 2 })).toBe(false);
    },
  );

  it("only accepts the current signed-in account and revision", () => {
    const start = { accountId: "customer", revision: 1 };
    expect(isCurrentAddressRead(start, start)).toBe(true);
    expect(isCurrentAddressRead(start, { ...start, accountId: null })).toBe(false);
    expect(isCurrentAddressRead(start, { ...start, accountId: "another" })).toBe(false);
  });
});
